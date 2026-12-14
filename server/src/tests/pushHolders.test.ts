/**
 * TW1: a browser push for a position goes only to browsers saved by someone who still holds
 * it, and a former holder's browsers are removed. Real controllers and PostgreSQL, each in
 * its own throwaway local database. The push service, SysWise and the staging gate are
 * mocked; nothing leaves this machine. Every send case runs with PICKITI_ENV unset and as
 * staging (the gate mock answers "send" for everyone, so the same browsers must get it).
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import jwt from 'jsonwebtoken'
import webpush from 'web-push'

const SERVER = path.resolve(__dirname, '../..')
const original = new URL(process.env.DATABASE_URL!)
if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('Push holder tests require local PostgreSQL')
const dbUrl = (name: string) => Object.assign(new URL(original), { pathname: `/${name}` }).toString()
const MAIN_DB = 'taskwise_push_holders_test'
const MIGRATION_DB = 'taskwise_push_owner_migration_test'
process.env.DATABASE_URL = dbUrl(MAIN_DB)
process.env.JWT_SECRET = 'isolated-push-holder-tests-only'
const keys = webpush.generateVAPIDKeys()  // throwaway keys made for this run
process.env.VAPID_PUBLIC_KEY = keys.publicKey
process.env.VAPID_PRIVATE_KEY = keys.privateKey
process.env.VAPID_EMAIL = 'mailto:dev@example.test'
process.env.SYSWISE_BASE_URL = 'http://syswise.example.test'
process.env.SYSWISE_TASKWISE_SERVICE_KEY = 'fixture-service-key-not-real'
delete process.env.PICKITI_ENV
const BODY = 'Fixture push text 4821'

// ── People: SysWise accounts and their (made-up) phones ─────────────────────
const OLD = 801, NEW = 802, EXTRA1 = 803, EXTRA2 = 804, CHAIR = 805, LEFT = 807, LEFT_NEW = 808
const phoneOf: Record<number, string> = { [OLD]: '+94799000201', [NEW]: '+94799000202', [EXTRA1]: '+94799000203',
  [EXTRA2]: '+94799000204', [CHAIR]: '+94799000205', [LEFT]: '+94799000207', [LEFT_NEW]: '+94799000208' }
const userOfPhone = Object.fromEntries(Object.entries(phoneOf).map(([id, phone]) => [phone, Number(id)]))
// +94799… is a made-up range, not a real Sri Lankan one, so the role screens' phone check is
// told to accept exactly that range as Sri Lankan mobiles. Every other number is checked as usual.
const phones = require('libphonenumber-js/max')
const realParse = phones.parsePhoneNumberFromString
phones.parsePhoneNumberFromString = (raw: string, country?: string) => /^\+94799\d{6}$/.test(raw)
  ? { isValid: () => true, country: 'LK', getType: () => 'MOBILE', number: raw } : realParse(raw, country)

// ── Mocks: SysWise / the gate (fetch) and the push service (web-push) ────────
let calls: Array<{ url: string; body: any }> = []
let gateId = 0
globalThis.fetch = (async (url: string, init: any = {}) => {
  const body = init.body ? JSON.parse(init.body) : null
  calls.push({ url: String(url), body })
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })
  // SysWise links a role contact to the account that owns the phone.
  if (String(url).includes('/taskwise-role-contact/')) return json({ saved: true, syswiseUserId: userOfPhone[body.phone] ?? null })
  if (String(url).includes('/api/staging/outbound/') && !String(url).includes('/result/')) return json({ id: ++gateId, decision: 'send', reason: 'allowed' })
  return json({})
}) as any
let pushes: string[] = []
;(webpush as any).sendNotification = async (sub: { endpoint: string }) => { pushes.push(sub.endpoint); return { statusCode: 201 } }
const gateAsked = () => calls.filter(c => c.url.includes('/api/staging/outbound/') && !c.url.includes('/result/')).map(c => c.body.user_id).sort()
const appCalls = () => calls.filter(c => c.url.includes('/api/notifications/taskwise/'))
const settle = () => new Promise(resolve => setTimeout(resolve, 30))
const logged: string[] = []
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const keep = console[level].bind(console)
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); keep(...args) }
}
const res = () => { const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r }; r.json = (b: any) => { r.body = b; return r }; r.setHeader = () => r; return r }
const req = (body: any = {}, user?: any, params: any = {}) => ({ body, user, params, headers: {}, ip: '127.0.0.1', method: 'POST', originalUrl: '/api/test' } as any)
const url = (label: string) => `https://push.example.test/${label}`

async function createDatabase(name: string) {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: dbUrl('postgres') } } })
  try { await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`) } catch (e: any) { if (!String(e.message).includes('already exists')) throw e }
  await admin.$disconnect()
  execSync('npx prisma migrate deploy', { cwd: SERVER, env: { ...process.env, DATABASE_URL: dbUrl(name) }, stdio: 'ignore' })
}

async function main() {
  await createDatabase(MAIN_DB)
  const db = (await import('../prisma')).default
  const push = await import('../helpers/push')
  const contacts = await import('../controllers/migrationContactController')
  const notifications = await import('../controllers/notificationController')
  const tasks = await import('../controllers/taskController')
  const { handleDeletion } = await import('../helpers/accountDeletion')
  const { authenticateToken } = await import('../middleware/authMiddleware')
  const { TEST_WORKSPACE } = await import('../helpers/testSandbox')
  let queries: string[] = []
  db.$use(async (params, next) => { queries.push(`${params.model}.${params.action}`); return next(params) })

  let passed = 0
  const test = async (name: string, run: () => Promise<void>) => { calls = []; pushes = []; await run(); console.log('PASS ' + name); passed++ }

  for (const env of [undefined, 'staging'] as const) {
    if (env) process.env.PICKITI_ENV = env; else delete process.env.PICKITI_ENV
    const tag = `[PICKITI_ENV=${env ?? '(unset)'}]`
    const sent = async (actorId: string, actorType = 'personnel') => {
      pushes = []; calls = []
      await push.sendPushToActor(actorId, actorType, 'Task Assigned', BODY); await settle()
      assert.equal(appCalls().length, ['director', 'personnel'].includes(actorType) ? 1 : 0, 'the Pickiti app notice still goes')
      if (env === 'staging') {
        // Filtered first, then the gate is asked only about the people left.
        const owners = await db.pushSubscription.findMany({ where: { endpoint: { in: pushes } }, select: { syswiseUserId: true } })
        assert.deepEqual(gateAsked(), [...new Set(owners.map(o => o.syswiseUserId))].sort())
      } else assert.equal(gateAsked().length, 0)
      return [...pushes].sort()
    }

    // ── Fixtures (fresh for each environment) ───────────────────────────────
    await db.$executeRawUnsafe('TRUNCATE TABLE "PushSubscription","MigrationRoleContact","AuditLog","LoginLog","Notification","TaskAssignment","Task","Project","WorkspaceRole","Personnel","Department","Layer","Director","Company","Workspace" RESTART IDENTITY CASCADE')
    const company = async (prefix: string, roleBasedIdentity: boolean) => {
      const c = await db.company.create({ data: { legalName: `Push Fixture ${prefix}`, registrationNumber: `push-${prefix}`, prefix, subscribed: true } })
      const w = await db.workspace.create({ data: { name: `Push Fixture ${prefix}`, companyId: c.id, roleBasedIdentity } })
      await db.company.update({ where: { id: c.id }, data: { workspaceId: w.id } })
      const layer = await db.layer.create({ data: { workspaceId: w.id, number: 3, name: 'Staff' } })
      const department = await db.department.create({ data: { workspaceId: w.id, layerId: layer.id, name: 'Office' } })
      return { c, w, department }
    }
    const A = await company('PHA', false), B = await company('PHB', true)
    const director = await db.director.create({ data: { name: 'Director', phone: '0799000300', password: 'x', workspaceId: A.w.id, companyId: A.c.id } })
    const position = (name: string, f = A) => db.personnel.create({ data: { name, phone: '0799000301', password: 'x', workspaceId: f.w.id, companyId: f.c.id, departmentId: f.department.id } })
    const p1 = await position('Accountant'), p2 = await position('Clerk'), p3 = await position('Storekeeper')
    const chair = await db.director.create({ data: { name: 'Chairman', phone: '0799000302', password: 'x', workspaceId: B.w.id, companyId: B.c.id, isChairman: true } })
    const chairPosition = await position('Chairman', B)
    await db.workspaceRole.create({ data: { workspaceId: B.w.id, personnelId: chairPosition.id, directorId: chair.id } })
    const managerA = { actorType: 'director', actorId: director.id, workspaceId: A.w.id }
    const managerB = { actorType: 'director', actorId: chair.id, workspaceId: B.w.id }
    const assign = async (manager: any, target: { id: string }, who: number, actorType = 'personnel', holderKey = '') => {
      const r = res(); await contacts.assignMigrationContact(req({ country: 'LK', phone: phoneOf[who], holderKey }, manager, { actorType, actorId: target.id }), r)
      assert.equal(r.statusCode, 200, JSON.stringify(r.body)); return r
    }
    const subscribe = async (who: number, actorId: string, label: string, actorType = 'personnel', workspaceId = A.w.id) => {
      const r = res(); await notifications.savePushSubscription(req({ endpoint: url(label), keys: { p256dh: 'p256dh-fixture', auth: 'auth-fixture' } },
        { actorType, actorId, workspaceId, syswiseUserId: who, authenticationMethod: 'syswise' }), r)
      assert.equal(r.statusCode, 200)
    }
    const exists = async (label: string) => !!await db.pushSubscription.findUnique({ where: { endpoint: url(label) } })
    const leaveRow = (label: string, actorId: string, syswiseUserId: number | null, actorType = 'personnel', workspaceId = A.w.id) =>
      db.pushSubscription.create({ data: { actorId, actorType, workspaceId, endpoint: url(label), p256dh: 'p256dh-fixture', auth: 'auth-fixture', syswiseUserId } })

    // OLD holds the Accountant and the Clerk; LEFT holds the Storekeeper.
    await assign(managerA, p1, OLD); await assign(managerA, p2, OLD); await assign(managerA, p3, LEFT)
    await subscribe(OLD, p1.id, 'old-on-accountant'); await subscribe(OLD, p2.id, 'old-on-clerk'); await subscribe(LEFT, p3.id, 'left-on-storekeeper')
    const oldToken = jwt.sign({ actorId: p1.id, actorType: 'personnel', workspaceId: A.w.id, authenticationMethod: 'syswise',
      syswiseUserId: OLD, assignmentVersion: 1, holderKey: '' }, process.env.JWT_SECRET!)

    await test(`${tag} the current holder gets the push, with one holder query (not one per subscription)`, async () => {
      await leaveRow('old-second-browser', p1.id, OLD)
      queries = []
      assert.deepEqual(await sent(p1.id), [url('old-on-accountant'), url('old-second-browser')])
      if (!env) assert.deepEqual(queries, ['undefined.queryRaw', 'PushSubscription.findMany'])
    })

    await test(`${tag} after reassignment the former holder gets nothing; the new holder does once subscribed`, async () => {
      await assign(managerA, p1, NEW)
      const contact = await db.migrationRoleContact.findUniqueOrThrow({ where: { actorType_actorId_holderKey: { actorType: 'personnel', actorId: p1.id, holderKey: '' } } })
      assert.equal(contact.assignmentVersion, 2); assert.equal(contact.syswiseUserId, NEW)
      assert.equal(await exists('old-on-accountant'), false, "the former holder's browsers for this role are removed")
      assert.equal(await exists('old-second-browser'), false)
      assert.deepEqual(await sent(p1.id), [])
      await subscribe(NEW, p1.id, 'new-on-accountant')
      assert.deepEqual(await sent(p1.id), [url('new-on-accountant')])
    })

    await test(`${tag} a former holder's row left in place (clean-up skipped) still gets nothing`, async () => {
      await leaveRow('old-left-in-place', p1.id, OLD)
      assert.deepEqual(await sent(p1.id), [url('new-on-accountant')])
    })

    await test(`${tag} a clean-up failure does not block the reassignment, and the row it left gets nothing`, async () => {
      const deleteMany = db.pushSubscription.deleteMany
      ;(db.pushSubscription as any).deleteMany = async () => { throw new Error('fixture clean-up failure') }
      try { await assign(managerA, p3, LEFT_NEW) } finally { (db.pushSubscription as any).deleteMany = deleteMany }
      const contact = await db.migrationRoleContact.findUniqueOrThrow({ where: { actorType_actorId_holderKey: { actorType: 'personnel', actorId: p3.id, holderKey: '' } } })
      assert.equal(contact.syswiseUserId, LEFT_NEW); assert.equal(contact.assignmentVersion, 2)
      assert.equal(await exists('left-on-storekeeper'), true, 'the clean-up failed, so the row is still there')
      assert.deepEqual(await sent(p3.id), [])
      await subscribe(LEFT_NEW, p3.id, 'left-new-on-storekeeper')
      assert.deepEqual(await sent(p3.id), [url('left-new-on-storekeeper')])
    })

    await test(`${tag} someone who lost one position still gets the other one's pushes`, async () => {
      assert.equal(await exists('old-on-clerk'), true, 'the clean-up touched only the reassigned role')
      assert.deepEqual(await sent(p2.id), [url('old-on-clerk')])
    })

    await test(`${tag} a former holder with an old session cannot save a subscription for the old position`, async () => {
      const r = res(); let reached = false
      await authenticateToken({ headers: { authorization: 'Bearer ' + oldToken }, method: 'POST', originalUrl: '/api/notifications/push-subscribe' } as any, r,
        async () => { reached = true; await notifications.savePushSubscription(req({ endpoint: url('old-session-retry'), keys: { p256dh: 'p', auth: 'a' } }), res()) })
      assert.equal(r.statusCode, 401); assert.equal(reached, false)
      assert.equal(await exists('old-session-retry'), false)
      // Control: the same check lets the new holder's session through.
      const newToken = jwt.sign({ actorId: p1.id, actorType: 'personnel', workspaceId: A.w.id, authenticationMethod: 'syswise',
        syswiseUserId: NEW, assignmentVersion: 2, holderKey: '' }, process.env.JWT_SECRET!)
      let allowed = false; await authenticateToken({ headers: { authorization: 'Bearer ' + newToken }, method: 'POST', originalUrl: '/api/notifications/push-subscribe' } as any, res(), () => { allowed = true })
      assert.equal(allowed, true)
    })

    await test(`${tag} support access can neither save a subscription nor receive the role's pushes`, async () => {
      const r = res(); await notifications.savePushSubscription(req({ endpoint: url('support-browser'), keys: { p256dh: 'p', auth: 'a' } },
        { actorType: 'personnel', actorId: p2.id, workspaceId: A.w.id, impersonationSessionId: 'support-session', adminId: director.id, syswiseUserId: 999 }), r)
      assert.equal(r.statusCode, 403); assert.equal(await exists('support-browser'), false)
      assert.deepEqual(await sent(p2.id), [url('old-on-clerk')])
    })

    await test(`${tag} several holders: all current ones get it; a removed one doesn't; the others are unaffected`, async () => {
      await assign(managerB, chair, CHAIR, 'director')
      for (const [who, name] of [[EXTRA1, 'First Extra'], [EXTRA2, 'Second Extra']] as const) {
        const r = res(); await contacts.addRoleHolder(req({ country: 'LK', phone: phoneOf[who], holderName: name }, managerB, { actorType: 'director', actorId: chair.id }), r)
        assert.equal(r.statusCode, 201)
      }
      await subscribe(CHAIR, chair.id, 'chair-main', 'director', B.w.id)
      await subscribe(EXTRA1, chair.id, 'chair-extra1', 'director', B.w.id); await subscribe(EXTRA2, chair.id, 'chair-extra2', 'director', B.w.id)
      queries = []
      assert.deepEqual(await sent(chair.id, 'director'), [url('chair-extra1'), url('chair-extra2'), url('chair-main')])
      if (!env) assert.deepEqual(queries, ['undefined.queryRaw', 'PushSubscription.findMany'], 'one holder query for three holders')
      const extra1 = await db.migrationRoleContact.findFirstOrThrow({ where: { actorId: chair.id, syswiseUserId: EXTRA1 } })
      const r = res(); await contacts.removeRoleHolder(req({}, managerB, { actorType: 'director', actorId: chair.id, holderKey: extra1.holderKey }), r)
      assert.equal(r.statusCode, 200)
      assert.equal(await exists('chair-extra1'), false, "the removed holder's browser is removed")
      assert.equal(await exists('chair-main'), true); assert.equal(await exists('chair-extra2'), true)
      await leaveRow('chair-extra1-left', chair.id, EXTRA1, 'director', B.w.id)
      assert.deepEqual(await sent(chair.id, 'director'), [url('chair-extra2'), url('chair-main')])
    })

    await test(`${tag} the merged Chairman position's pushes go to the management role's current holders`, async () => {
      await leaveRow('chair-position-before-merge', chairPosition.id, null, 'personnel', B.w.id)
      await leaveRow('chair-position-former', chairPosition.id, OLD, 'personnel', B.w.id)
      assert.deepEqual(await sent(chairPosition.id), [url('chair-extra2'), url('chair-main')])
    })

    await test(`${tag} unknown owner: not sent; in the test company it is served as before`, async () => {
      await leaveRow('clerk-unknown-owner', p2.id, null)
      assert.deepEqual(await sent(p2.id), [url('old-on-clerk')])
      await leaveRow('test-company-password-session', 'test-company-role', null, 'personnel', TEST_WORKSPACE)
      await leaveRow('test-company-not-a-holder', 'test-company-role', OLD, 'personnel', TEST_WORKSPACE)
      logged.length = 0
      if (!env) assert.deepEqual(await sent('test-company-role'), [url('test-company-password-session')])
      else {
        // On staging the gate still holds a browser whose owner it can't check (unchanged).
        assert.deepEqual(await sent('test-company-role'), [])
        assert.ok(logged.some(l => l.includes('held push to 1 subscription(s) with no known SysWise owner')))
      }
    })

    await test(`${tag} holder lookup fails: nothing is sent and the task action still succeeds`, async () => {
      const project = await db.project.create({ data: { workspaceId: A.w.id, directorId: director.id, name: 'Fixture project' } })
      const task = await db.task.create({ data: { workspaceId: A.w.id, projectId: project.id, title: 'Fixture task' } })
      const queryRaw = db.$queryRaw
      ;(db as any).$queryRaw = async () => { throw new Error('fixture holder lookup failure') }
      calls = []; pushes = []
      const r = res()
      try {
        await tasks.assignTask(req({ personnelId: p2.id }, { ...managerA, authenticationMethod: 'syswise' }, { id: task.id }), r); await settle()
      } finally { (db as any).$queryRaw = queryRaw }
      assert.equal(r.statusCode, 200); assert.deepEqual(r.body, { success: true })
      assert.equal(pushes.length, 0); assert.equal(gateAsked().length, 0)
      assert.equal(await db.notification.count({ where: { taskId: task.id, recipientPersonnelId: p2.id } }), 1, 'the in-app notification is saved')
      assert.equal(appCalls().length, 1, 'the Pickiti app notice still goes')
      assert.equal((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'ASSIGNED')
    })

    await test(`${tag} account closed: nothing is sent to that person and their rows are gone`, async () => {
      await leaveRow('old-elsewhere', chair.id, OLD, 'director', B.w.id)
      await handleDeletion(OLD, 'account.closed')
      assert.equal(await db.pushSubscription.count({ where: { syswiseUserId: OLD } }), 0)
      assert.equal(await exists('old-on-clerk'), false)
      assert.equal(await db.migrationRoleContact.count({ where: { syswiseUserId: OLD } }), 0)
      assert.deepEqual(await sent(p2.id), [])
      assert.deepEqual(await sent(p1.id), [url('new-on-accountant')], 'other people keep theirs')
      assert.deepEqual(await sent(chair.id, 'director'), [url('chair-extra2'), url('chair-main')])
    })
  }

  await test('the message text is never written to the log', async () => {
    assert.ok(logged.every(l => !l.includes(BODY)))
  })
  delete process.env.PICKITI_ENV
  await db.$disconnect()

  // ── The owner backfill migration, against its own throwaway database ───────
  await createDatabase(MIGRATION_DB)
  const { PrismaClient } = await import('@prisma/client')
  const m = new PrismaClient({ datasources: { db: { url: dbUrl(MIGRATION_DB) } } })
  const sql = fs.readFileSync(path.join(SERVER, 'prisma/migrations/20261214130000_push_subscription_owner_backfill/migration.sql'), 'utf8')
  await test('backfill migration: only the certain subscriptions get an owner; nothing else changes', async () => {
    await m.$executeRawUnsafe('TRUNCATE TABLE "PushSubscription","MigrationRoleContact","AuditLog","LoginLog","Company","Workspace" RESTART IDENTITY CASCADE')
    assert.equal(await m.$executeRawUnsafe(sql), 0, 'an empty database is left alone')
    const T = (s: string) => new Date(s)
    const HOLDER_AT = T('2026-10-20T00:00:00Z'), SUB_AT = T('2026-11-01T00:00:00Z')
    const cases: Array<{ name: string; owner: number | null; holder?: Partial<Record<string, any>> | null; sub?: Partial<Record<string, any>>; extra?: (actorId: string) => Promise<unknown> }> = [
      { name: 'certain', owner: 901 },
      { name: 'certain-second-browser', owner: 901, holder: null },  // same position as 'certain'
      { name: 'two-holder-rows', owner: null, extra: id => contact(id, { holderKey: 'extra-holder', syswiseUserId: 950, phoneE164: '+94799000250' }) },
      { name: 'holder-without-account', owner: null, holder: { syswiseUserId: null } },
      { name: 'reassigned-version-2', owner: null, holder: { assignmentVersion: 2 } },
      { name: 'legacy-access-revoked', owner: null, holder: { legacyAccessRevokedAt: T('2026-10-25T00:00:00Z') } },
      { name: 'subscribed-before-holder-row', owner: null, sub: { createdAt: T('2026-10-19T23:59:59Z') } },
      { name: 'subscribed-before-pickiti-only', owner: null, holder: { createdAt: T('2026-09-01T00:00:00Z') }, sub: { createdAt: T('2026-10-05T18:29:59Z') } },
      { name: 'holder-removed-audit', owner: null, extra: id => m.auditLog.create({ data: { workspaceId: 'ws-m', event: 'ROLE_HOLDER_REMOVED', actorType: 'director', payload: { targetType: 'director', targetId: id, holderKey: 'gone' } } }) },
      { name: 'extra-holder-signed-in', owner: null, extra: id => m.loginLog.create({ data: { workspaceId: 'ws-m', actorId: id, actorType: 'director', actorName: 'Chairman — Tester' } }) },
      { name: 'only-row-is-extra-holder', owner: null, holder: { holderKey: 'extra-only' } },
      { name: 'other-company', owner: null, sub: { workspaceId: 'ws-other' } },
      { name: 'test-company', owner: null, holder: { workspaceId: 'taskwise-company-testing-v1' }, sub: { workspaceId: 'taskwise-company-testing-v1' } },
      { name: 'closed-test-company', owner: null, holder: { workspaceId: 'ws-pktest' }, sub: { workspaceId: 'ws-pktest' } },
      { name: 'no-holder-row', owner: null, holder: null },
      { name: 'already-owned', owner: 777, sub: { syswiseUserId: 777 } },
    ]
    let n = 0
    function contact(actorId: string, data: Record<string, any> = {}) {
      return m.migrationRoleContact.create({ data: { actorType: 'director', actorId, workspaceId: 'ws-m', country: 'LK',
        phoneE164: `+947990004${String(++n).padStart(2, '0')}`, syswiseUserId: 901, createdAt: HOLDER_AT, ...data } })
    }
    await m.workspace.create({ data: { id: 'ws-pktest', name: 'Closed test' } })
    await m.company.create({ data: { legalName: 'Closed test', registrationNumber: 'pktest-fixture', prefix: 'PKTEST', workspaceId: 'ws-pktest' } })
    await m.loginLog.create({ data: { workspaceId: 'ws-m', actorId: 'role-certain', actorType: 'director', actorName: 'Director' } })  // a plain sign-in is fine
    for (const c of cases) {
      const actorId = c.name === 'certain-second-browser' ? 'role-certain' : `role-${c.name}`
      if (c.holder !== null) await contact(actorId, c.holder)
      if (c.extra) await c.extra(actorId)
      await m.pushSubscription.create({ data: { actorType: 'director', actorId, workspaceId: 'ws-m', endpoint: url(`m-${c.name}`),
        p256dh: 'p', auth: 'a', createdAt: SUB_AT, syswiseUserId: null, ...c.sub } })
    }
    const fingerprint = async () => Object.fromEntries(await Promise.all(['MigrationRoleContact', 'AuditLog', 'LoginLog', 'Company', 'Workspace'].map(async t =>
      [t, (await m.$queryRawUnsafe<Array<{ h: string | null }>>(`SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) AS h FROM "${t}" x`))[0].h])))
    const before = await fingerprint()
    assert.equal(await m.$executeRawUnsafe(sql), 2)
    for (const c of cases) {
      const row = await m.pushSubscription.findUniqueOrThrow({ where: { endpoint: url(`m-${c.name}`) } })
      assert.equal(row.syswiseUserId, c.owner, c.name)
    }
    assert.deepEqual(await fingerprint(), before, 'no other table changes')
    assert.equal(await m.$executeRawUnsafe(sql), 0, 'running it again changes nothing')
  })
  await m.$disconnect()
  console.log(`\n${passed} push holder tests passed`)
}

main().then(() => process.exit(0), err => { console.error(err); process.exit(1) })
