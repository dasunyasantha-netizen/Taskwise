/**
 * Staging gate (docs/STAGING_GATE.md): PICKITI_ENV start-up checks, the gate client, and
 * web push on production (unchanged, gate never called) and on staging (asked first,
 * fail closed). Every provider and the gate are mocked; nothing leaves this machine.
 * Uses its own throwaway local database.
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import webpush from 'web-push'

const SERVER = path.resolve(__dirname, '../..')
const TSX = path.join(SERVER, 'node_modules/tsx/dist/cli.mjs')
const CHILD = process.env.STAGING_GATE_TEST_CHILD
const GATE = 'http://gate.example.test'
const KEY = 'fixture-service-key-not-real'
const TITLE = 'Task Assigned'
const BODY = 'Fixture message text 7319'

if (!CHILD) {
  const original = new URL(process.env.DATABASE_URL!)
  if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('Staging gate tests require local PostgreSQL')
  const testUrl = new URL(original); testUrl.pathname = '/taskwise_staging_gate_test'
  process.env.TEST_ADMIN_DATABASE_URL = Object.assign(new URL(original), { pathname: '/postgres' }).toString()
  process.env.DATABASE_URL = testUrl.toString()
  const keys = webpush.generateVAPIDKeys()  // throwaway keys made for this run
  process.env.VAPID_PUBLIC_KEY = keys.publicKey
  process.env.VAPID_PRIVATE_KEY = keys.privateKey
  process.env.VAPID_EMAIL = 'mailto:dev@example.test'
  process.env.SYSWISE_BASE_URL = GATE
  process.env.SYSWISE_TASKWISE_SERVICE_KEY = KEY
  delete process.env.PICKITI_ENV
}

// ── Mocks: the gate / SysWise (fetch) and the push service (web-push) ────────
type Call = { url: string; key?: string; body: any }
let calls: Call[] = []
let gateReply: (url: string, init: any) => Promise<Response> = async () => new Response('{}', { status: 500 })
globalThis.fetch = (async (url: string, init: any = {}) => {
  calls.push({ url: String(url), key: init.headers?.['X-Service-Key'], body: init.body ? JSON.parse(init.body) : null })
  if (String(url).includes('/api/staging/')) return gateReply(String(url), init)
  return new Response('{}', { status: 200 })
}) as any
let pushes: Array<{ endpoint: string; payload: string }> = []
let pushFails: Record<string, number> = {}
;(webpush as any).sendNotification = async (sub: { endpoint: string }, payload: string) => {
  pushes.push({ endpoint: sub.endpoint, payload })
  if (pushFails[sub.endpoint]) throw Object.assign(new Error('push failed'), { statusCode: pushFails[sub.endpoint] })
  return { statusCode: 201 }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const gateCalls = () => calls.filter(c => c.url.includes('/api/staging/outbound/') && !c.url.includes('/result/'))
const reports = () => calls.filter(c => c.url.includes('/result/'))
const appCalls = () => calls.filter(c => c.url.includes('/api/notifications/taskwise/'))
const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const reset = () => { calls = []; pushes = []; pushFails = {} }

// Everything this module writes to the console while sending on staging.
const logged: string[] = []
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[level].bind(console)
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); original(...args) }
}

async function child(): Promise<void> {
  if (CHILD === 'production-no-vapid') {
    try { await import('../helpers/push'); console.log('RESULT:loaded') } catch (e: any) { console.log('RESULT:threw ' + e.message) }
    return
  }
  if (CHILD === 'staging-no-vapid') {
    const { sendPushToActor } = await import('../helpers/push')
    gateReply = async () => json({ id: 9, decision: 'send', reason: 'allowed' })
    await sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
    const solo = { gate: gateCalls().map(c => c.body.user_id), pushes: pushes.length, reports: reports().map(r => ({ url: r.url, body: r.body })), app: appCalls().length }
    calls = []; pushes = []
    await sendPushToActor('actor-nosubs', 'personnel', TITLE, BODY); await settle()
    const noSubs = { gate: gateCalls().map(c => c.body.user_id).sort(), pushes: pushes.length, reports: reports().length }
    console.log('RESULT:' + JSON.stringify({ solo, noSubs }))
  }
}

async function main() {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: process.env.TEST_ADMIN_DATABASE_URL } } })
  try { await admin.$executeRawUnsafe('CREATE DATABASE "taskwise_staging_gate_test"') } catch (e: any) { if (!String(e.message).includes('already exists')) throw e }
  await admin.$disconnect()
  execSync('npx prisma migrate deploy', { cwd: SERVER, env: process.env, stdio: 'ignore' })
  const db = (await import('../prisma')).default
  let queries: string[] = []
  db.$use(async (params, next) => { queries.push(`${params.model}.${params.action}`); return next(params) })
  await db.$executeRawUnsafe('TRUNCATE TABLE "PushSubscription"')
  const sub = (actorId: string, n: number, syswiseUserId: number | null) => db.pushSubscription.create({ data: {
    actorId, actorType: 'personnel', workspaceId: 'ws-fixture', endpoint: `https://push.example.test/${actorId}/${n}`, p256dh: 'p256dh-fixture', auth: 'auth-fixture', syswiseUserId } })
  await sub('actor-solo', 1, 501)
  await sub('actor-shared', 1, 501); await sub('actor-shared', 2, 501); await sub('actor-shared', 3, 502); await sub('actor-shared', 4, null)
  await sub('actor-legacy', 1, null)
  await db.$executeRawUnsafe('TRUNCATE TABLE "MigrationRoleContact"')
  const holder = (actorId: string, holderKey: string, phone: string, syswiseUserId: number | null) => db.migrationRoleContact.create({ data: {
    actorType: 'personnel', actorId, holderKey, workspaceId: 'ws-fixture', country: 'LK', phoneE164: phone, syswiseUserId, syncStatus: 'LOCAL' } })
  await holder('actor-solo', '', '+94799000101', 501)
  await holder('actor-nosubs', '', '+94799000102', 701); await holder('actor-nosubs', 'tester-702', '+94799000103', 702)
  await holder('actor-nosubs', 'tester-x', '+94799000104', null)
  // TW1: a push goes only to browsers saved by a current holder, so these people hold their positions.
  await holder('actor-shared', '', '+94799000105', 501); await holder('actor-shared', 'holder-502', '+94799000106', 502)
  await holder('actor-expiring', '', '+94799000107', 501)

  const env = await import('../helpers/pickitiEnv')
  const gate = await import('../helpers/stagingGate')
  const push = await import('../helpers/push')

  let passed = 0
  const test = async (name: string, run: () => Promise<void> | void) => { reset(); await run(); console.log('PASS ' + name); passed++ }
  const setEnv = (value?: string) => { if (value === undefined) delete process.env.PICKITI_ENV; else process.env.PICKITI_ENV = value }

  // ── PICKITI_ENV and start-up refusals ──────────────────────────────────────
  await test('PICKITI_ENV: unset or empty means production; only the three names are accepted', () => {
    for (const raw of [undefined, '', '  ']) assert.equal(env.resolveEnv(raw), 'production')
    assert.equal(env.resolveEnv('production'), 'production'); assert.equal(env.resolveEnv(' Staging '), 'staging'); assert.equal(env.resolveEnv('local'), 'local')
    for (const raw of ['prod', 'stage', 'staging1', 'dev', 'true']) assert.throws(() => env.resolveEnv(raw), env.EnvironmentRefusal, raw)
    assert.equal(env.isStaging({ PICKITI_ENV: 'staging' } as any), true)
    for (const raw of [undefined, 'production', 'local']) assert.equal(env.isStaging({ PICKITI_ENV: raw } as any), false)
  })
  await test('a staging label in a host, origin or URL is recognised', () => {
    for (const entry of ['staging.syswise.lk', 'https://staging.syswise.lk/taskwise-api/api/letters/drive/callback', 'api.staging.example.test',
      'staging-api.example.test', 'api-staging.example.test', 'staging2.example.test', 'http://STAGING.example.test:4300', '*.staging.example.test',
      'https://user@staging.example.test/x']) assert.equal(env.isStagingHost(entry), true, entry)
  })
  await test("production's hosts, localhost and IP addresses never count as staging", () => {
    for (const entry of ['syswise.lk', 'www.syswise.lk', 'https://syswise.lk', 'https://syswise.lk/taskwise/', 'https://syswise.lk/taskwise-api/api/letters/drive/callback',
      'localhost', 'http://localhost:3500', 'http://localhost:8100', '127.0.0.1', '127.0.0.1:4300', 'http://10.0.0.5:8100', '[::1]', 'http://[::1]:3500',
      'mystaging.example.test', 'stagingarea.example.test', 'example.test/staging', '']) assert.equal(env.isStagingHost(entry), false, entry)
  })
  await test('start-up: a staging host outside staging refuses; staging accepts it', () => {
    for (const name of env.PUBLIC_URL_ENV_VARS) {
      for (const pickiti of [undefined, 'production', 'local']) {
        assert.throws(() => env.assertSafeEnvironment({ PICKITI_ENV: pickiti, [name]: 'https://staging.example.test' } as any), env.EnvironmentRefusal, `${name} ${pickiti}`)
      }
      assert.equal(env.assertSafeEnvironment({ PICKITI_ENV: 'staging', [name]: 'https://staging.example.test' } as any), 'staging')
    }
    assert.throws(() => env.assertSafeEnvironment({} as any, { CORS_ORIGINS: ['http://localhost:3500', 'https://staging.example.test'] }), /CORS_ORIGINS=https:\/\/staging\.example\.test/)
    assert.throws(() => env.assertSafeEnvironment({ PICKITI_ENV: 'preprod' } as any), /PICKITI_ENV/)
  })
  await test("start-up: production's own settings never refuse", () => {
    const production = { SYSWISE_BASE_URL: 'https://syswise.lk', WEBAUTHN_ORIGIN: 'https://syswise.lk', WEBAUTHN_RP_ID: 'syswise.lk',
      LETTER_OAUTH_CALLBACK: 'https://syswise.lk/taskwise-api/api/letters/drive/callback', LETTER_FRONTEND_URL: 'https://syswise.lk/taskwise/' }
    const cors = { CORS_ORIGINS: ['http://localhost:3500', 'http://localhost:3100', 'https://syswise.lk'] }
    assert.equal(env.assertSafeEnvironment(production as any, cors), 'production')
    assert.equal(env.assertSafeEnvironment({ ...production, PICKITI_ENV: 'production' } as any, cors), 'production')
    assert.equal(env.assertSafeEnvironment({ SYSWISE_BASE_URL: 'http://localhost:8100', WEBAUTHN_ORIGIN: 'http://localhost:3500', WEBAUTHN_RP_ID: 'localhost', PICKITI_ENV: 'local' } as any, cors), 'local')
  })
  const startServer = (extra: Record<string, string | undefined>) => {
    const childEnv: Record<string, string | undefined> = { ...process.env, PORT: '0', ...extra }
    for (const [k, v] of Object.entries(childEnv)) if (v === undefined) delete childEnv[k]
    return spawnSync(process.execPath, [TSX, 'src/index.ts'], { cwd: SERVER, env: childEnv as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 20000 })
  }
  await test('the real server refuses to start with an unknown PICKITI_ENV', () => {
    const r = startServer({ PICKITI_ENV: 'prodution' })
    assert.notEqual(r.status, 0); assert.match(r.stderr, /PICKITI_ENV="prodution" is not a known environment/)
    assert.doesNotMatch(r.stdout, /TaskWise backend running/)
  })
  await test('the real server refuses to start with a staging host while PICKITI_ENV is unset', () => {
    const r = startServer({ PICKITI_ENV: undefined, WEBAUTHN_ORIGIN: 'https://staging.example.test' })
    assert.notEqual(r.status, 0); assert.match(r.stderr, /configured with a staging host \(WEBAUTHN_ORIGIN=https:\/\/staging\.example\.test\)/)
    assert.doesNotMatch(r.stdout, /TaskWise backend running/)
  })
  await test("the real server starts with production's hosts (stopped after it says it is running)", () => {
    const r = startServer({ PICKITI_ENV: undefined, WEBAUTHN_ORIGIN: 'https://syswise.lk', WEBAUTHN_RP_ID: 'syswise.lk', SYSWISE_BASE_URL: 'https://syswise.lk', SYSWISE_TASKWISE_SERVICE_KEY: undefined })
    assert.match(r.stdout, /TaskWise backend running/, r.stderr)
  })

  // ── Production and local: exactly as before ────────────────────────────────
  for (const value of [undefined, 'production', 'local']) {
    await test(`PICKITI_ENV=${value ?? '(unset)'}: every current holder's subscription gets the push, the gate is never asked, two database reads`, async () => {
      setEnv(value); queries = []
      await push.sendPushToActor('actor-shared', 'personnel', TITLE, BODY); await settle()
      assert.equal(gateCalls().length + reports().length, 0)
      assert.deepEqual(pushes.map(p => p.endpoint).sort(), [1, 2, 3].map(n => `https://push.example.test/actor-shared/${n}`))
      assert.deepEqual(JSON.parse(pushes[0].payload), { title: TITLE, body: BODY, icon: '/taskwise/icon-192.png' })
      assert.deepEqual(queries, ['undefined.queryRaw', 'PushSubscription.findMany'])
      assert.equal(appCalls().length, 1, 'the Pickiti app notice still goes to SysWise')
      // TW1: subscriptions with no known owner (old password sessions) are no longer served.
      reset(); await push.sendPushToActor('actor-legacy', 'personnel', TITLE, BODY); await settle()
      assert.equal(pushes.length, 0); assert.equal(gateCalls().length, 0)
    })
  }
  await test('production: an expired subscription is removed as before, still without asking the gate', async () => {
    setEnv(undefined)
    const s = await sub('actor-expiring', 1, 501); pushFails[s.endpoint] = 410
    await push.sendPushToActor('actor-expiring', 'personnel', TITLE, BODY); await settle()
    assert.equal(pushes.length, 1); assert.equal(gateCalls().length, 0)
    assert.equal(await db.pushSubscription.count({ where: { actorId: 'actor-expiring' } }), 0)
  })
  await test('production: a push service failure is swallowed as before', async () => {
    setEnv('production'); pushFails['https://push.example.test/actor-solo/1'] = 500
    await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY)
    assert.equal(pushes.length, 1); assert.equal(gateCalls().length, 0)
    assert.equal(await db.pushSubscription.count({ where: { actorId: 'actor-solo' } }), 1)
  })
  await test('production without VAPID keys still refuses to load web push, exactly as before', () => {
    const r = spawnSync(process.execPath, [TSX, __filename], { cwd: SERVER, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, STAGING_GATE_TEST_CHILD: 'production-no-vapid', PICKITI_ENV: 'production', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' } })
    assert.match(r.stdout, /RESULT:threw .*publicKey/, r.stderr)
  })

  // ── Staging: the gate decides ──────────────────────────────────────────────
  await test('staging, gate says send: the push goes out once and the result is reported', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 41, decision: 'send', reason: 'allowed' })
    await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
    assert.equal(gateCalls().length, 1)
    assert.equal(gateCalls()[0].url, `${GATE}/api/staging/outbound/`); assert.equal(gateCalls()[0].key, KEY)
    assert.deepEqual(gateCalls()[0].body, { channel: 'push', subject: TITLE, body: BODY, user_id: 501 })
    assert.equal(pushes.length, 1); assert.equal(pushes[0].endpoint, 'https://push.example.test/actor-solo/1')
    assert.deepEqual(reports().map(r => [r.url, r.body, r.key]), [[`${GATE}/api/staging/outbound/41/result/`, { ok: true }, KEY]])
    assert.equal(appCalls().length, 1, 'the Pickiti app notice still goes to SysWise (gated there)')
  })
  await test('staging, gate says send but the push service fails: reported as not ok', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 42, decision: 'send', reason: 'allowed' })
    pushFails['https://push.example.test/actor-solo/1'] = 500
    await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
    assert.equal(pushes.length, 1)
    assert.deepEqual(reports().map(r => r.body), [{ ok: false, error: 'push service answered 500' }])
  })
  await test('staging, gate says hold: nothing is sent and the feature carries on', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 43, decision: 'hold', reason: 'switch_off', reason_text: 'Held.' })
    await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
    assert.equal(gateCalls().length, 1); assert.equal(pushes.length, 0); assert.equal(reports().length, 0)
    assert.equal(appCalls().length, 1)
  })
  await test('staging: the gate is asked once per person; unknown owners are held without asking', async () => {
    setEnv('staging')
    gateReply = async (_url, init) => JSON.parse(init.body).user_id === 501 ? json({ id: 50, decision: 'send', reason: 'allowed' }) : json({ id: 51, decision: 'hold', reason: 'push_owner_not_allowed' })
    const subs = await db.pushSubscription.findMany({ where: { actorId: 'actor-shared' } })
    const outcomes = await push.sendThroughStagingGate(subs, '{}', TITLE, BODY)
    assert.deepEqual(gateCalls().map(c => c.body.user_id).sort(), [501, 502])
    assert.deepEqual(pushes.map(p => p.endpoint).sort(), ['https://push.example.test/actor-shared/1', 'https://push.example.test/actor-shared/2'])
    assert.deepEqual(reports().map(r => [r.url, r.body]), [[`${GATE}/api/staging/outbound/50/result/`, { ok: true }]])
    assert.deepEqual([...outcomes].sort(), ['held_on_staging', 'held_on_staging', 'sent'])
  })
  await test('staging with VAPID keys: a holder without a subscription is not asked (nothing to send, as on production)', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 53, decision: 'send', reason: 'allowed' }); queries = []
    await push.sendPushToActor('actor-nosubs', 'personnel', TITLE, BODY); await settle()
    assert.equal(gateCalls().length, 0); assert.equal(pushes.length, 0); assert.deepEqual(queries, ['undefined.queryRaw', 'PushSubscription.findMany'])
  })
  await test('staging: a subscription saved without a SysWise account (old password session) is held', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 52, decision: 'send', reason: 'allowed' })
    await push.sendPushToActor('actor-legacy', 'personnel', TITLE, BODY); await settle()
    assert.equal(gateCalls().length, 0); assert.equal(pushes.length, 0)
  })

  await test('subscribing records which SysWise account saved the subscription', async () => {
    const notifications = await import('../controllers/notificationController')
    const res = () => { const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r }; r.json = (b: any) => { r.body = b; return r }; return r }
    const save = async (user: object) => { const r = res(); await notifications.savePushSubscription({ user,
      body: { endpoint: 'https://push.example.test/subscribe/1', keys: { p256dh: 'p', auth: 'a' } } } as any, r); assert.equal(r.statusCode, 200, JSON.stringify(r.body)) }
    const owner = async () => (await db.pushSubscription.findUniqueOrThrow({ where: { endpoint: 'https://push.example.test/subscribe/1' } })).syswiseUserId
    await save({ actorId: 'actor-sub', actorType: 'director', workspaceId: 'ws-fixture', authenticationMethod: 'syswise', syswiseUserId: 601 })
    assert.equal(await owner(), 601)
    await save({ actorId: 'actor-sub', actorType: 'director', workspaceId: 'ws-fixture', authenticationMethod: 'syswise', syswiseUserId: 602 })
    assert.equal(await owner(), 602, 'the same browser saved again by another holder belongs to that holder')
    await save({ actorId: 'actor-sub', actorType: 'director', workspaceId: 'ws-fixture', authenticationMethod: 'password' })
    assert.equal(await owner(), null, 'an old password session has no known owner')
  })

  // ── Staging: fail closed ───────────────────────────────────────────────────
  const failures: Array<[string, () => void]> = [
    ['connection error', () => { gateReply = async () => { throw new TypeError('fetch failed') } }],
    ['401', () => { gateReply = async () => json({ detail: 'bad key' }, 401) }],
    ['400', () => { gateReply = async () => json({ error: 'to is required' }, 400) }],
    ['404 (gate off on that SysWise)', () => { gateReply = async () => json({ detail: 'Not found' }, 404) }],
    ['500', () => { gateReply = async () => json({ id: 60, decision: 'send', reason: 'allowed' }, 500) }],
    ['503', () => { gateReply = async () => new Response('Service Unavailable', { status: 503 }) }],
    ['a reply that is not JSON', () => { gateReply = async () => new Response('<html>ok</html>', { status: 200 }) }],
    ['a send with no id', () => { gateReply = async () => json({ decision: 'send', reason: 'allowed' }) }],
    ['an unknown decision', () => { gateReply = async () => json({ id: 61, decision: 'yes', reason: 'allowed' }) }],
    ['a reply that is not an object', () => { gateReply = async () => json(['send']) }],
    ['a reply body that fails while reading', () => { gateReply = async () => new Response(new ReadableStream({ start(c) { c.error(new Error('reset')) } }), { status: 200 }) }],
    ['missing SysWise address', () => { process.env.SYSWISE_BASE_URL = ''; gateReply = async () => json({ id: 62, decision: 'send', reason: 'allowed' }) }],
    ['missing service key', () => { delete process.env.SYSWISE_TASKWISE_SERVICE_KEY; gateReply = async () => json({ id: 63, decision: 'send', reason: 'allowed' }) }],
  ]
  for (const [name, arrange] of failures) {
    await test(`staging, ${name}: nothing is sent and the feature carries on`, async () => {
      setEnv('staging'); arrange()
      try {
        const answer = await gate.askStagingGate({ channel: 'push', user_id: 501, subject: TITLE, body: BODY })
        assert.equal(answer.decision, 'hold')
        calls = []
        await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
        assert.equal(pushes.length, 0); assert.equal(reports().length, 0)
        if (name.startsWith('missing')) assert.equal(gateCalls().length, 0)
      } finally { process.env.SYSWISE_BASE_URL = GATE; process.env.SYSWISE_TASKWISE_SERVICE_KEY = KEY }
    })
  }
  await test('staging, no answer within 3 seconds: held after about 3 seconds, nothing sent', async () => {
    setEnv('staging')
    gateReply = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    let started = Date.now()
    assert.equal((await gate.askStagingGate({ channel: 'push', user_id: 501, body: BODY })).decision, 'hold')
    const waited = Date.now() - started
    assert.ok(waited >= 2900 && waited < 4500, `waited ${waited} ms`)
    // A gate that ignores the abort signal entirely is still cut off.
    gateReply = () => new Promise(() => {})
    started = Date.now()
    await push.sendPushToActor('actor-solo', 'personnel', TITLE, BODY); await settle()
    assert.ok(Date.now() - started < 4500); assert.equal(pushes.length, 0); assert.equal(reports().length, 0)
  })
  await test('staging: the gate never answers send unless the decision is send', async () => {
    setEnv('staging')
    for (const decision of ['hold', 'HOLD', 'Send', null, undefined, 1, true]) {
      gateReply = async () => json({ id: 70, decision, reason: 'allowed' })
      assert.equal((await gate.askStagingGate({ channel: 'push', user_id: 501, body: BODY })).decision, 'hold', String(decision))
    }
  })
  await test('staging: long text is cut to the gate limits instead of being refused', async () => {
    setEnv('staging'); gateReply = async () => json({ id: 71, decision: 'hold', reason: 'switch_off' })
    await gate.askStagingGate({ channel: 'push', user_id: 501, subject: 's'.repeat(400), body: 'b'.repeat(25000) })
    assert.equal(gateCalls()[0].body.subject.length, 300); assert.equal(gateCalls()[0].body.body.length, 20000)
  })
  await test('staging without VAPID keys: the server module loads, the gate is asked, the push service is never called', () => {
    const r = spawnSync(process.execPath, [TSX, __filename], { cwd: SERVER, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, STAGING_GATE_TEST_CHILD: 'staging-no-vapid', PICKITI_ENV: 'staging', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' } })
    const line = r.stdout.split('\n').find(l => l.startsWith('RESULT:'))
    assert.ok(line, r.stderr)
    const { solo, noSubs } = JSON.parse(line!.slice('RESULT:'.length))
    assert.deepEqual(solo.gate, [501], 'once per person: the subscription owner is also the holder')
    assert.equal(solo.pushes, 0); assert.equal(solo.app, 1)
    assert.deepEqual(solo.reports, [{ url: `${GATE}/api/staging/outbound/9/result/`,
      body: { ok: false, error: 'provider_not_configured: web push (VAPID keys) is not set up on staging' } }])
    // No browser can subscribe without keys: the position's SysWise holders are asked so the outbox shows it.
    assert.deepEqual(noSubs.gate, [701, 702]); assert.equal(noSubs.pushes, 0); assert.equal(noSubs.reports, 2)
  })
  await test('the message text and the service key are never written to the log', () => {
    assert.ok(logged.length > 0)
    for (const line of logged) { assert.ok(!line.includes(BODY), line); assert.ok(!line.includes(KEY), line) }
  })

  setEnv(undefined)
  await db.$disconnect()
  console.log(`\n${passed} staging gate tests passed`)
}

;(CHILD ? child() : main()).then(() => process.exit(0), err => { console.error(err); process.exit(1) })
