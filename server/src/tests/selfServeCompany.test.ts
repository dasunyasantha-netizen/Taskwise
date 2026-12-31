/** Self-serve companies: start one per phone with no approval, 3 free months, then the Free plan. */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import path from 'node:path'
const original = new URL(process.env.DATABASE_URL!)
if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('Self-serve tests require local PostgreSQL')
const adminUrl = new URL(original); adminUrl.pathname = '/postgres'
const testUrl = new URL(original); testUrl.pathname = '/taskwise_selfserve_test'
process.env.DATABASE_URL = testUrl.toString()
process.env.JWT_SECRET = 'isolated-self-serve-tests-only'
process.env.SYSWISE_BASE_URL = 'http://127.0.0.1:8019'
process.env.SYSWISE_TASKWISE_SERVICE_KEY = 'local-self-serve-fixture-key'
const res = () => { const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r }; r.json = (b: any) => { r.body = b; return r }; r.setHeader = () => r; return r }
const req = (body: any = {}, user?: any, params: any = {}) => ({ body, user, params, headers: {}, ip: '127.0.0.1' } as any)
const PHONE = '+94771239999'

async function main() {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } })
  try { await admin.$executeRawUnsafe('CREATE DATABASE "taskwise_selfserve_test"') } catch (e: any) { if (!String(e.message).includes('already exists')) throw e }
  await admin.$disconnect()
  execSync('npx prisma migrate deploy', { cwd: path.resolve(__dirname, '../..'), env: process.env, stdio: 'ignore' })
  const db = (await import('../prisma')).default
  const sso = await import('../controllers/syswiseController')
  const ws = await import('../controllers/workspaceController')
  const { authenticateToken } = await import('../middleware/authMiddleware')
  await db.$executeRawUnsafe('TRUNCATE TABLE "MigrationRoleContact","LoginLog","AuditLog","Personnel","Department","Layer","Director","Company","Workspace" RESTART IDENTITY CASCADE')

  globalThis.fetch = (async (url: string) => String(url).includes('taskwise-role-contact')
    ? new Response(JSON.stringify({ syswiseUserId: 77 }), { status: 200 })
    : new Response(JSON.stringify({ user: { id: 77, phone: PHONE, name: 'Asha Perera' }, roles: [] }), { status: 200 })) as any

  let passed = 0
  const test = async (name: string, run: () => Promise<void>) => { await run(); console.log('PASS ' + name); passed++ }
  const exchange = async () => { const r = res(); await sso.exchangeSyswiseCode(req({ code: 'a'.repeat(43) }), r); return r }
  const authorize = async (token: string, method = 'GET', originalUrl = '/api/tasks') => {
    const r = res(); let allowed = false
    await authenticateToken({ headers: { authorization: 'Bearer ' + token }, method, originalUrl } as any, r, () => { allowed = true })
    return { allowed, r }
  }
  let choice: any, token = '', user: any

  await test('a person with no role can still open TaskWise and start a company', async () => {
    const r = await exchange()
    assert.equal(r.statusCode, 200); assert.deepEqual(r.body.roles, [])
    assert.equal(r.body.canStartCompany, true); assert.equal(r.body.trialMonths, 3); assert.equal(r.body.freeSeats, 3)
    choice = r.body
  })
  await test('starting a company needs the trial to be acknowledged', async () => {
    const r = res(); await sso.createSyswiseCompany(req({ selectionToken: choice.selectionToken, name: 'Asha Builders' }), r)
    assert.equal(r.statusCode, 400); assert.equal(await db.company.count(), 0)
  })
  await test('the creator becomes Director of a company with 3 free months and is signed in', async () => {
    const r = res(); await sso.createSyswiseCompany(req({ selectionToken: choice.selectionToken, name: 'Asha Builders', understood: true }), r)
    assert.equal(r.statusCode, 200, JSON.stringify(r.body))
    user = r.body.user; token = r.body.token
    assert.equal(user.actorType, 'director'); assert.equal(user.companyName, 'Asha Builders'); assert.equal(user.companyPlan.plan, 'trial')
    const company = await db.company.findFirstOrThrow()
    assert.equal(company.subscribed, false); assert.equal(company.createdByPhone, PHONE); assert.equal(company.prefix, 'AB')
    const days = (company.trialEndsAt!.getTime() - Date.now()) / 86_400_000
    assert.ok(days > 88.9 && days <= 92, String(days))
    assert.equal((await authorize(token)).allowed, true)
  })
  await test('one free company per phone', async () => {
    const r = res(); await sso.createSyswiseCompany(req({ selectionToken: choice.selectionToken, name: 'Second Co', understood: true }), r)
    assert.equal(r.statusCode, 409); assert.equal(r.body.code, 'trial_used')
    assert.equal((await exchange()).body.canStartCompany, false)
  })
  await test('after the trial the Free plan caps the team at 3 and over the cap is view-only', async () => {
    const company = await db.company.findFirstOrThrow()
    const layer = await db.layer.findFirstOrThrow({ where: { workspaceId: user.workspaceId, number: 1 } })
    const dept = await db.department.create({ data: { workspaceId: user.workspaceId, layerId: layer.id, name: 'Operations' } })
    const add = async (phone: string) => { const r = res(); await ws.createPersonnel(req({ name: 'Staff ' + phone, phone, departmentId: dept.id }, { actorId: user.actorId, actorType: 'director', workspaceId: user.workspaceId }), r); return r }
    assert.equal((await add('0771110001')).statusCode, 201) // trial: no cap yet
    await db.company.update({ where: { id: company.id }, data: { trialEndsAt: new Date(Date.now() - 60_000) } })
    assert.equal((await add('0771110002')).statusCode, 201) // director + 2 staff = 3 seats
    const refused = await add('0771110003')
    assert.equal(refused.statusCode, 403); assert.equal(refused.body.code, 'seat_limit')
    assert.equal((await authorize(token, 'POST', '/api/tasks')).allowed, true) // at the cap, work goes on
    const extra = await db.personnel.findFirstOrThrow({ where: { phone: '0771110002' } })
    await db.personnel.create({ data: { name: 'Over', phone: '0771110004', password: 'x', workspaceId: user.workspaceId, companyId: company.id, departmentId: dept.id } })
    const blocked = await authorize(token, 'POST', '/api/tasks')
    assert.equal(blocked.allowed, false); assert.equal(blocked.r.body.code, 'company_read_only')
    assert.equal((await authorize(token, 'DELETE', `/api/workspace/personnel/${extra.id}`)).allowed, true)
    assert.equal((await authorize(token, 'GET', '/api/tasks')).allowed, true)
    await db.company.update({ where: { id: company.id }, data: { subscribed: true } })
    assert.equal((await authorize(token, 'POST', '/api/tasks')).allowed, true)
  })
  await test('Accountants reads the owner, and only the owner gets the Accounts button', async () => {
    const { accountsKeyMatches, accountsCompanyId, feedCompanies } = await import('../helpers/accountsFeed')
    const company = await db.company.findFirstOrThrow(); const chair = await db.director.findFirstOrThrow({ where: { companyId: company.id } })
    delete process.env.ACCOUNTS_FEED_KEY
    assert.equal(accountsKeyMatches(''), false); assert.equal(await accountsCompanyId(chair), undefined)
    process.env.ACCOUNTS_FEED_KEY = 'feed-key-only-for-tests'
    assert.equal(accountsKeyMatches('wrong'), false); assert.equal(accountsKeyMatches('feed-key-only-for-tests'), true)
    const listed = (await feedCompanies()).find(c => c.id === company.id)!
    assert.deepEqual(listed.owners, [{ phone: PHONE, userId: 77 }]); assert.equal(listed.name, 'Asha Builders')
    assert.equal(await accountsCompanyId(chair), company.id)
    assert.equal(await accountsCompanyId(chair, 'secretary-1'), undefined)
    assert.equal(await accountsCompanyId({ ...chair, isChairman: false, isCompanyAdmin: false }), undefined)
    process.env.TASKWISE_CLOSED_TEST_PREFIX = company.prefix
    assert.equal((await feedCompanies()).length, 0); assert.equal(await accountsCompanyId(chair), undefined)
    delete process.env.TASKWISE_CLOSED_TEST_PREFIX; delete process.env.ACCOUNTS_FEED_KEY
  })
  await test('a Play closed-test tester gets every role in the test company, and loses them off the list', async () => {
    process.env.TASKWISE_CLOSED_TEST_PREFIX = 'AB'
    let tester = true
    globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: 88, phone: '+94771238888', name: 'Tess Tester', pickiti_tester: tester }, roles: [] }), { status: 200 })) as any
    const actors = await db.personnel.count({ where: { companyId: (await db.company.findFirstOrThrow()).id, isActive: true, deletedAt: null } }) + 1
    let r = await exchange()
    assert.equal(r.statusCode, 200); assert.equal(r.body.roles.length, actors)
    assert.ok(r.body.roles.every((role: any) => role.roleName.startsWith('Tess Tester')))
    const s = res(); await sso.selectSyswiseRole(req({ selectionToken: r.body.selectionToken, contactId: r.body.roles[0].contactId }), s)
    assert.equal(s.statusCode, 200, JSON.stringify(s.body)); assert.equal(s.body.user.syswiseUserId, 88)
    assert.equal(await db.migrationRoleContact.count({ where: { holderKey: 'tester-88', syncStatus: 'LOCAL' } }), actors)
    tester = false
    r = await exchange()
    assert.deepEqual(r.body.roles, []); assert.equal(await db.migrationRoleContact.count({ where: { holderKey: 'tester-88' } }), 0)
  })
  await test('the test company banner names who else is testing now', async () => {
    process.env.TASKWISE_CLOSED_TEST_PREFIX = 'AB'
    globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: 89, phone: '+94771238889', name: 'Nimal Now', pickiti_tester: true }, roles: [] }), { status: 200 })) as any
    const r = await exchange()
    const s = res(); await sso.selectSyswiseRole(req({ selectionToken: r.body.selectionToken, contactId: r.body.roles[0].contactId }), s)
    const now = async (tok: string) => {
      const reqq: any = { headers: { authorization: 'Bearer ' + tok }, method: 'GET', originalUrl: '/api/auth/testing-now', body: {} }
      const out = res(); await authenticateToken(reqq, out, () => {}); await sso.testingNow(reqq, out); return out.body
    }
    assert.deepEqual(await now(s.body.token), { closedTest: true, others: [] })
    assert.deepEqual(await now(token), { closedTest: true, others: ['Nimal Now'] })
    assert.deepEqual(await now(s.body.token), { closedTest: true, others: ['Asha Perera'] })
    process.env.TASKWISE_CLOSED_TEST_PREFIX = 'NONE'
    assert.deepEqual(await now(token), { closedTest: false, others: [] })
  })
  console.log(`${passed} self-serve company tests passed`)
  await db.$disconnect()
}
main().catch(e => { console.error(e); process.exit(1) })
