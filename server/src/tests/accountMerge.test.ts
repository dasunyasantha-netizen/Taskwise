/**
 * SysWise account merge receiver (STD-31). STD-29: runs only in its own throwaway local
 * database `taskwise_merge_test`, created and migrated here and dropped at the end.
 * Real route, middleware and PostgreSQL; nothing leaves this machine.
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import { execSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'

const SERVER = path.resolve(__dirname, '../..')
const TEST_DB = 'taskwise_merge_test'
const original = new URL(process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/taskwise_db?schema=public')
if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('Merge tests require local PostgreSQL')
const dbUrl = (name: string) => Object.assign(new URL(original), { pathname: `/${name}` }).toString()
const TEST_URL = dbUrl(TEST_DB)
if (new URL(TEST_URL).pathname !== `/${TEST_DB}`) throw new Error('Refusing to run outside the test database')
process.env.DATABASE_URL = TEST_URL
process.env.JWT_SECRET = 'isolated-merge-tests-only'
process.env.SYSWISE_DELETION_KEY = 'merge-test-key'

const A = 990901 // into
const B = 990902 // from
const OTHER = 990903

const sign = (ts: number, mergeId: number, from: number, into: number, key = 'merge-test-key') =>
  crypto.createHmac('sha256', key).update(`${ts}.merge.${mergeId}.${from}.${into}`).digest('hex')

async function main() {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: dbUrl('postgres') } } })
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEST_DB}" WITH (FORCE)`)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${TEST_DB}"`)
  execSync('npx prisma migrate deploy', { cwd: SERVER, env: { ...process.env, DATABASE_URL: TEST_URL }, stdio: 'ignore' })

  const prisma = (await import('../prisma')).default
  const { default: express } = await import('express')
  const { default: syswiseRoutes } = await import('../routes/syswiseRoutes')
  const { authenticateToken } = await import('../middleware/authMiddleware')
  const { currentHolders } = await import('../helpers/pushOwners')
  const app = express()
  app.use(express.json())
  app.use('/api/syswise', syswiseRoutes)
  const server = app.listen(0)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/syswise/account-merged`
  const body = { event: 'account.merged', mergeId: 21, fromUserId: B, intoUserId: A, phones: ['+94799000301', '+94799000302'], fromPhones: ['+94799000302'] }
  const call = (headers: Record<string, string>, payload: object = body) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) })
  const now = () => Math.floor(Date.now() / 1000)
  const signed = (ts = now()) => ({ 'X-Merge-Timestamp': String(ts), 'X-Merge-Signature': sign(ts, 21, B, A) })

  try {
    // Two positions (directors of two made-up workspaces): A holds one, B the other.
    const position = async (name: string, holder: number) => {
      const workspace = await prisma.workspace.create({ data: { name } })
      const director = await prisma.director.create({ data: { name, phone: '0799000300', password: 'x', workspaceId: workspace.id } })
      await prisma.migrationRoleContact.create({ data: { actorType: 'director', actorId: director.id, workspaceId: workspace.id,
        country: 'LK', phoneE164: '+94799000300', syswiseUserId: holder, syncStatus: 'SYNCED' } })
      return { workspaceId: workspace.id, actorId: director.id }
    }
    const aRole = await position('A role', A)
    const bRole = await position('B role', B)
    // Closed-test tester rows: both are testers on T1 (clash), only B on T2.
    const tester = (actorId: string, who: number) => prisma.migrationRoleContact.create({ data: { actorType: 'personnel', actorId,
      workspaceId: 'test-ws', country: 'LK', phoneE164: '+94799000300', syswiseUserId: who, holderKey: `tester-${who}`, syncStatus: 'LOCAL' } })
    await tester('tester-actor-1', A)
    await tester('tester-actor-1', B)
    await tester('tester-actor-2', B)
    const sub = (endpoint: string, actorId: string, workspaceId: string, syswiseUserId: number) => prisma.pushSubscription.create({ data: {
      endpoint, actorId, actorType: 'director', workspaceId, p256dh: 'k', auth: 'a', syswiseUserId } })
    await sub('https://push.example.test/b', bRole.actorId, bRole.workspaceId, B)
    await sub('https://push.example.test/other', bRole.actorId, bRole.workspaceId, OTHER)

    // Sessions: run the real middleware on a session token.
    const session = (who: number, role: { workspaceId: string; actorId: string }) => jwt.sign({ actorType: 'director', actorId: role.actorId,
      workspaceId: role.workspaceId, authenticationMethod: 'syswise', syswiseUserId: who, assignmentVersion: 1, holderKey: '' }, process.env.JWT_SECRET!)
    const sessionWorks = (token: string) => new Promise<boolean>((resolve) => {
      const req = { headers: { authorization: `Bearer ${token}` }, method: 'GET', originalUrl: '/api/tasks' } as never
      const res = { status: () => ({ json: () => resolve(false) }) } as never
      void authenticateToken(req, res, () => resolve(true))
    })
    const bSession = session(B, bRole)
    const aSession = session(A, aRole)
    assert.equal(await sessionWorks(bSession), true, "B's session works before the merge")
    assert.equal(await sessionWorks(aSession), true)

    // Bad, missing and stale signatures: 401, nothing moves.
    assert.equal((await call({})).status, 401, 'missing signature')
    assert.equal((await call({ 'X-Deletion-Key': 'merge-test-key' })).status, 401, 'no bare-key fallback')
    assert.equal((await call({ 'X-Merge-Timestamp': String(now()), 'X-Merge-Signature': sign(now(), 21, B, A, 'wrong-key') })).status, 401, 'wrong key')
    assert.equal((await call({ 'X-Merge-Timestamp': String(now()), 'X-Merge-Signature': sign(now(), 21, A, B) })).status, 401, 'signature for other ids')
    assert.equal((await call(signed(now() - 301))).status, 401, 'stale timestamp')
    assert.equal((await call(signed(now() + 301))).status, 401, 'future timestamp')
    assert.equal((await call(signed(), { ...body, fromUserId: A })).status, 400, 'merge into itself')
    assert.equal((await call(signed(), { ...body, mergeId: 'x' })).status, 400, 'bad merge id')
    assert.equal(await prisma.migrationRoleContact.count({ where: { syswiseUserId: B } }), 3, 'nothing moved on refused calls')

    // Valid merge.
    const first = await call(signed())
    assert.equal(first.status, 200)
    const result = await first.json() as { ok: boolean; moved: Record<string, number> }
    assert.deepEqual(result, { ok: true, moved: { roles: 1, testerRolesMoved: 1, testerRolesDropped: 1, pushSubscriptions: 1 } })

    assert.equal(await prisma.migrationRoleContact.count({ where: { syswiseUserId: B } }), 0)
    assert.equal(await prisma.migrationRoleContact.count({ where: { holderKey: `tester-${B}` } }), 0)
    const t1 = await prisma.migrationRoleContact.findMany({ where: { actorId: 'tester-actor-1' } })
    assert.deepEqual(t1.map(r => [r.holderKey, r.syswiseUserId]), [[`tester-${A}`, A]], 'tester clash: A keeps its row, B\'s is dropped')
    const t2 = await prisma.migrationRoleContact.findMany({ where: { actorId: 'tester-actor-2' } })
    assert.deepEqual(t2.map(r => [r.holderKey, r.syswiseUserId]), [[`tester-${A}`, A]], "B's tester row becomes A's")
    const bPosition = await prisma.migrationRoleContact.findFirstOrThrow({ where: { actorId: bRole.actorId } })
    assert.deepEqual([bPosition.syswiseUserId, bPosition.phoneE164, bPosition.assignmentVersion], [A, '+94799000300', 1], 'the position stays on its number, now linked to A')
    assert.equal((await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: 'https://push.example.test/b' } })).syswiseUserId, A)
    assert.equal((await prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: 'https://push.example.test/other' } })).syswiseUserId, OTHER)
    assert.deepEqual((await currentHolders(bRole.actorId, 'director')).holders, [A], 'STD-27: the position\'s holder is A now')

    assert.equal(await sessionWorks(bSession), false, "B's sessions end")
    assert.equal(await sessionWorks(aSession), true, "A's sessions keep working")
    assert.equal(await sessionWorks(session(A, bRole)), true, "A can open B's former position")

    // Replay of the same call: 200, nothing to move.
    const again = await call(signed())
    assert.equal(again.status, 200)
    assert.deepEqual((await again.json() as { moved: object }).moved, { roles: 0, testerRolesMoved: 0, testerRolesDropped: 0, pushSubscriptions: 0 })
    assert.equal(await prisma.migrationRoleContact.count(), 4, 'replay changes nothing')
    console.log('accountMerge: all checks passed')
  } finally {
    server.close()
    await prisma.$disconnect()
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEST_DB}" WITH (FORCE)`).catch(() => undefined)
    await admin.$disconnect()
  }
}

main().catch((error) => { console.error(error); process.exit(1) })
