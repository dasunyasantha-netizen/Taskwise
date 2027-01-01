/**
 * Integration test suite for multi-company onboarding (spec §17).
 *
 * Runs against a dedicated `taskwise_test` database (never the dev DB). The
 * suite creates the database if needed, applies all migrations, truncates, then
 * exercises the real controllers via mock req/res objects so transactions, DB
 * constraints and audit writes are all covered.
 *
 * Run with:  npm run test:integration
 */
import 'dotenv/config'
import assert from 'assert'
import { execSync } from 'child_process'
import path from 'path'
import jwt from 'jsonwebtoken'

// ---- Point every app module at the test database BEFORE they are imported ----
const DEV_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/taskwise_db?schema=public'
const TEST_URL = DEV_URL.replace(/\/[^/?]+(\?|$)/, '/taskwise_test$1')
const ADMIN_URL = DEV_URL.replace(/\/[^/?]+(\?|$)/, '/postgres$1')
process.env.DATABASE_URL = TEST_URL
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret'
process.env.NODE_ENV = 'test'

// __dirname is server/src/tests -> server root is two levels up.
const SERVER_ROOT = path.resolve(__dirname, '../..')

// ---- Tiny test harness -------------------------------------------------------
let passed = 0
let failed = 0
const failures: string[] = []
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); passed++; console.log('  ✓ ' + name) }
  catch (e) { failed++; failures.push(name); console.log('  ✗ ' + name + '\n       ' + (e as Error).message) }
}
function section(name: string) { console.log('\n' + name) }

// ---- Express mock helpers ----------------------------------------------------
function mockRes(): any {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => { r.statusCode = c; return r }
  r.json = (b: any) => { r.body = b; return r }
  return r
}
function mockReq(opts: any = {}): any {
  const ip = opts.ip || '127.0.0.1'
  return {
    body: opts.body || {},
    params: opts.params || {},
    query: opts.query || {},
    user: opts.user,
    headers: opts.headers || {},
    method: opts.method || 'GET',
    originalUrl: opts.originalUrl || '/test',
    ip,
    socket: { remoteAddress: ip },
  }
}

async function main() {
  // Ensure database exists, then migrate.
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL } } })
  try { await admin.$executeRawUnsafe('CREATE DATABASE "taskwise_test"') } catch { /* exists */ }
  finally { await admin.$disconnect() }
  execSync('npx prisma migrate deploy', { cwd: SERVER_ROOT, env: { ...process.env, DATABASE_URL: TEST_URL }, stdio: 'ignore' })

  const prisma = (await import('../prisma')).default
  const bcrypt = (await import('bcryptjs')).default
  const companyCtrl = await import('../controllers/companyRequestController')
  const authCtrl = await import('../controllers/authController')
  const { SUPPORT_PROOF_PREFIX, SUPPORT_PURPOSE } = await import('../controllers/supportVerificationController')
  const wsCtrl = await import('../controllers/workspaceController')
  const taskCtrl = await import('../controllers/taskController')
  const auditCtrl = await import('../controllers/auditController')
  const { computeWorkspaceScores } = await import('../helpers/scoring')
  const insuranceCtrl = await import('../controllers/insuranceController')
  const { FEATURES, requireFeature } = await import('../helpers/features')
  const { authenticateToken, requireChairman, requireSyswiseAdmin } = await import('../middleware/authMiddleware')

  // Fresh slate.
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "CompanyRequestAction","CompanyRequest","Notification","AuditLog","LoginLog","Personnel","Department","Layer","Director","Company","Workspace" RESTART IDENTITY CASCADE'
  )

  const hash = (pw: string) => bcrypt.hash(pw, 4)

  // ---- Seed the legacy Youth Council org ------------------------------------
  const ycWs = await prisma.workspace.create({ data: { name: 'Youth Council', companyName: 'Youth Council' } })
  const ycCompany = await prisma.company.create({
    data: { legalName: 'National Youth Services Council', displayName: 'Youth Council', registrationNumber: 'LEGACY-YC', prefix: 'YC', status: 'ACTIVE', allowUnprefixedLogin: true, workspaceId: ycWs.id },
  })
  await prisma.workspace.update({ where: { id: ycWs.id }, data: { companyId: ycCompany.id } })
  const ycLayers = []
  for (const n of [1, 2, 3]) ycLayers.push(await prisma.layer.create({ data: { workspaceId: ycWs.id, number: n, name: `Layer ${n}` } }))
  const ycDept = await prisma.department.create({ data: { name: 'Operations', layerId: ycLayers[0].id, workspaceId: ycWs.id } })
  // Syswise admin account on 0706786776 — seeded WITHOUT the flag; assigned below.
  const adminDir = await prisma.director.create({
    data: { name: 'Root Admin', phone: '0706786776', normalizedPhone: '94706786776', loginId: '0706786776', password: await hash('Admin@123'), workspaceId: ycWs.id, companyId: ycCompany.id, isActive: true },
  })
  // Regular Youth Council user on 0712345678 (unprefixed legacy login).
  const ycUser = await prisma.personnel.create({
    data: { name: 'YC User', phone: '0712345678', normalizedPhone: '94712345678', loginId: '0712345678', password: await hash('User@123'), departmentId: ycDept.id, workspaceId: ycWs.id, companyId: ycCompany.id, isActive: true },
  })
  // Existing NYSC user with a legacy short internal login code (not a real mobile number).
  const ycLegacyCode = await prisma.personnel.create({
    data: { name: 'Legacy Code User', phone: '07208', normalizedPhone: '947208', loginId: '07208', password: await hash('Legacy@123'), departmentId: ycDept.id, workspaceId: ycWs.id, companyId: ycCompany.id, isActive: true },
  })

  // =========================================================================
  section('Approval permissions')
  await test('The 0706786776 account can be assigned the Syswise administrator role', async () => {
    // Mirrors the migration's role assignment — by normalized phone, not a literal comparison at runtime.
    await prisma.director.updateMany({ where: { normalizedPhone: '94706786776' }, data: { isSyswiseAdmin: true } })
    const d = await prisma.director.findUnique({ where: { id: adminDir.id } })
    assert.equal(d?.isSyswiseAdmin, true)
  })

  const runMiddleware = async (user: any) => {
    const res = mockRes(); let nexted = false
    await requireSyswiseAdmin(mockReq({ user }), res, () => { nexted = true })
    return { res, nexted }
  }

  await test('Normal users cannot access the approval queue', async () => {
    const { res, nexted } = await runMiddleware({ actorId: ycUser.id, actorType: 'personnel', workspaceId: ycWs.id })
    assert.equal(nexted, false); assert.equal(res.statusCode, 403)
  })

  await test('Only a Syswise administrator passes the queue guard', async () => {
    const { res, nexted } = await runMiddleware({ actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id })
    assert.equal(nexted, true); assert.equal(res.statusCode, 200)
  })

  // =========================================================================
  section('Company request')
  const validBody = {
    company: { legalName: 'Valid Co', registrationNumber: 'REG-VALID-1', address: '1 Main St', industry: 'Retail', reason: 'We need task management.' },
    applicant: { firstName: 'Vin', lastName: 'Cent', email: 'valid@x.lk', phone: '0723334444', password: 'ValidPass1', confirmPassword: 'ValidPass1' },
  }

  await test('A valid request creates a pending request', async () => {
    const res = mockRes()
    await companyCtrl.createCompanyRequest(mockReq({ body: validBody, ip: '10.0.0.1' }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.status, 'PENDING')
    assert.ok(res.body.reference)
    assert.ok(res.body.statusToken)
    const row = await prisma.companyRequest.findFirst({ where: { registrationNumber: 'REG-VALID-1' } })
    assert.equal(row?.status, 'PENDING')
  })

  await test('It does not create an active company or login', async () => {
    assert.equal(await prisma.company.count({ where: { registrationNumber: 'REG-VALID-1' } }), 0)
    assert.equal(await prisma.director.count({ where: { email: 'valid@x.lk' } }), 0)
    assert.equal(await prisma.personnel.count({ where: { normalizedPhone: '94723334444' } }), 0)
    const res = mockRes()
    await authCtrl.unifiedLogin(mockReq({ body: { phone: '0723334444', password: 'ValidPass1' } }), res)
    assert.equal(res.statusCode, 401)
  })

  await test('Passwords are never stored in plain text', async () => {
    const row = await prisma.companyRequest.findFirst({ where: { registrationNumber: 'REG-VALID-1' } })
    assert.ok(row!.applicantPasswordHash.startsWith('$2'))
    assert.notEqual(row!.applicantPasswordHash, 'ValidPass1')
  })

  await test('Duplicate requests are rejected while one is pending', async () => {
    const res = mockRes()
    await companyCtrl.createCompanyRequest(mockReq({ body: validBody, ip: '10.0.0.2' }), res)
    assert.equal(res.statusCode, 409)
  })

  await test('Invalid uploads are rejected', async () => {
    const res = mockRes()
    const body = { company: { ...validBody.company, registrationNumber: 'REG-BAD-DOC', supportingDocument: { name: 'x.exe', mimeType: 'application/x-msdownload', data: 'data:xxx' } }, applicant: { ...validBody.applicant, email: 'baddoc@x.lk', phone: '0723335555' } }
    await companyCtrl.createCompanyRequest(mockReq({ body, ip: '10.0.0.3' }), res)
    assert.equal(res.statusCode, 400)
  })

  await test('Public throttling works (6th call from one IP is blocked)', async () => {
    let last = mockRes()
    for (let i = 0; i < 6; i++) {
      last = mockRes()
      await companyCtrl.createCompanyRequest(mockReq({ body: validBody, ip: '10.9.9.9' }), last)
    }
    assert.equal(last.statusCode, 429)
  })

  await test('Applicants cannot view internal notes via the status endpoint', async () => {
    // Submit a fresh request and read its status token back.
    const sub = mockRes()
    await companyCtrl.createCompanyRequest(mockReq({ body: { company: { ...validBody.company, registrationNumber: 'REG-STATUS' }, applicant: { ...validBody.applicant, email: 'status@x.lk', phone: '0723336666' } }, ip: '10.0.0.4' }), sub)
    const ref = sub.body.reference
    const token = sub.body.statusToken
    const row = await prisma.companyRequest.findUnique({ where: { reference: ref } })
    await prisma.companyRequest.update({ where: { id: row!.id }, data: { internalNote: 'SECRET NOTE' } })
    const res = mockRes()
    await companyCtrl.getCompanyRequestStatus(mockReq({ body: { reference: ref, statusToken: token } }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.stringify(res.body).includes('SECRET NOTE'), false)
  })

  // =========================================================================
  section('Prefix generation')
  const { generatePrefixCandidates, suggestAvailablePrefix } = await import('../helpers/prefix')
  await test('Fair First generates FF', () => assert.equal(generatePrefixCandidates('Fair First')[0], 'FF'))
  await test('Youth Council generates YC', () => assert.equal(generatePrefixCandidates('Youth Council')[0], 'YC'))
  await test('ABC Logistics generates AL', () => assert.equal(generatePrefixCandidates('ABC Logistics')[0], 'AL'))
  await test('One-word names generate a valid prefix (Dialog -> DI)', () => assert.equal(generatePrefixCandidates('Dialog')[0], 'DI'))
  await test('Legal suffixes are ignored (Fair First Pvt Ltd -> FF)', () => assert.equal(generatePrefixCandidates('Fair First Private Limited')[0], 'FF'))
  await test('Prefix uniqueness is checked case-insensitively', async () => {
    // "ff" already taken should be treated same as "FF".
    const chosen = await suggestAvailablePrefix('Fair First', async p => p.toUpperCase() === 'FF')
    assert.notEqual(chosen, 'FF')
    assert.match(chosen, /^[A-Z]{3,6}$/)
  })
  await test('Conflicts produce a meaningful letter-only alternative (ABC Logistics -> ABL)', async () => {
    const chosen = await suggestAvailablePrefix('ABC Logistics', async p => p === 'AL')
    assert.equal(chosen, 'ABL')
  })

  // =========================================================================
  section('Approval transaction')
  // Create the Fair First request through the real public endpoint. Applicant
  // phone deliberately equals the Youth Council user's phone (cross-company).
  const ffSub = mockRes()
  await companyCtrl.createCompanyRequest(mockReq({
    body: {
      company: { legalName: 'Fair First', registrationNumber: 'REG-FF', address: '9 Ocean Rd', industry: 'Insurance', reason: 'Adopting Syswise for our teams.' },
      applicant: { firstName: 'Fay', lastName: 'First', email: 'ff-admin@fairfirst.lk', phone: '0712345678', password: 'FairPass123', confirmPassword: 'FairPass123' },
    }, ip: '10.1.0.1',
  }), ffSub)
  const ffRequest = await prisma.companyRequest.findUnique({ where: { reference: ffSub.body.reference } })

  await test('Suggested prefix for Fair First is FF', () => assert.equal(ffRequest!.suggestedPrefix, 'FF'))

  const approveAs = (id: string, body: any) => {
    const res = mockRes()
    return companyCtrl.updateCompanyRequestStatus(mockReq({ params: { id }, body, user: { actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id } }), res).then(() => res)
  }

  let ffCompanyId = ''
  let ffAdminId = ''
  await test('Approval creates exactly one company and one administrator with the correct login ID', async () => {
    const res = await approveAs(ffRequest!.id, { action: 'approve' })
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.loginId, 'FF0712345678')
    ffCompanyId = res.body.companyId
    ffAdminId = res.body.administratorDirectorId
    assert.equal(await prisma.company.count({ where: { prefix: 'FF' } }), 1)
    const dir = await prisma.director.findUnique({ where: { id: ffAdminId } })
    assert.equal(dir?.loginId, 'FF0712345678')
    assert.equal(dir?.isCompanyAdmin, true)
    assert.equal(dir?.isSyswiseAdmin, false)
  })

  await prisma.companyFeature.create({
    data: { companyId: ffCompanyId, featureKey: FEATURES.INSURANCE_MANAGEMENT, enabled: true },
  })

  await test('The approving administrator and time are recorded', async () => {
    const r = await prisma.companyRequest.findUnique({ where: { id: ffRequest!.id } })
    assert.equal(r?.status, 'APPROVED')
    assert.equal(r?.approvedByDirectorId, adminDir.id)
    assert.ok(r?.approvedAt)
    assert.equal(r?.companyId, ffCompanyId)
  })

  await test('Repeated approval does not create duplicate records (idempotent)', async () => {
    const res = await approveAs(ffRequest!.id, { action: 'approve' })
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.alreadyApproved, true)
    assert.equal(await prisma.company.count({ where: { prefix: 'FF' } }), 1)
    assert.equal(await prisma.director.count({ where: { loginId: 'FF0712345678' } }), 1)
  })

  await test('An unavailable prefix cannot be approved and rolls back (no partial records)', async () => {
    // New request; pre-occupy the desired prefix, then try to approve with it.
    const sub = mockRes()
    await companyCtrl.createCompanyRequest(mockReq({ body: { company: { legalName: 'Zenith Zone', registrationNumber: 'REG-ZZ', address: 'z', industry: 'z', reason: 'zzzzz' }, applicant: { firstName: 'Zoe', lastName: 'Zed', email: 'zz@x.lk', phone: '0788887777', password: 'ZedPass123', confirmPassword: 'ZedPass123' } }, ip: '10.2.0.1' }), sub)
    const zzReq = await prisma.companyRequest.findUnique({ where: { reference: sub.body.reference } })
    await prisma.company.create({ data: { legalName: 'Taken', registrationNumber: 'REG-TAKEN', prefix: 'ZZ', status: 'ACTIVE' } })
    const companiesBefore = await prisma.company.count()
    const directorsBefore = await prisma.director.count()
    const res = await approveAs(zzReq!.id, { action: 'approve', prefix: 'ZZ' })
    assert.equal(res.statusCode, 400)
    assert.match(res.body.error, /no longer available/i)
    assert.equal(await prisma.company.count(), companiesBefore)
    assert.equal(await prisma.director.count(), directorsBefore)
    const after = await prisma.companyRequest.findUnique({ where: { id: zzReq!.id } })
    assert.notEqual(after?.status, 'APPROVED')
  })

  await test('Syswise admin can list requests across all companies', async () => {
    const res = mockRes()
    await companyCtrl.listCompanyRequests(mockReq({ query: {}, user: { actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id } }), res)
    const refs = res.body.requests.map((r: any) => r.reference)
    assert.ok(refs.includes(ffSub.body.reference))
  })

  // =========================================================================
  section('Login behaviour')
  const login = (phone: string, password: string) => {
    const res = mockRes()
    return authCtrl.unifiedLogin(mockReq({ body: { phone, password } }), res).then(() => res)
  }

  await test('Correct old TaskWise passwords no longer open any company; everyone is sent to Pickiti', async () => {
    // Unprefixed, short-code, prefixed and lowercase-prefixed login IDs with their right passwords.
    for (const [id, password] of [['0712345678', 'User@123'], ['07208', 'Legacy@123'], ['FF0712345678', 'FairPass123'], ['ff0712345678', 'FairPass123']]) {
      const res = await login(id, password)
      assert.equal(res.statusCode, 401, id)
      assert.equal(res.body.code, 'syswise_signin_required', id)
      assert.equal(res.body.token, undefined, id)
    }
  })

  await test('Fair First users cannot log in using only 0712345678', async () => {
    // Unprefixed resolves to the Youth Council user; the FF password must not authenticate anyone.
    const res = await login('0712345678', 'FairPass123')
    assert.equal(res.statusCode, 401)
  })

  await test('Invalid / unknown prefixes are rejected', async () => {
    const res = await login('ZZ0712345678', 'FairPass123')
    assert.equal(res.statusCode, 401)
  })

  await test('Suspended-company users cannot log in', async () => {
    await prisma.company.update({ where: { id: ffCompanyId }, data: { status: 'SUSPENDED' } })
    const res = await login('FF0712345678', 'FairPass123')
    assert.equal(res.statusCode, 401)
    await prisma.company.update({ where: { id: ffCompanyId }, data: { status: 'ACTIVE' } })
  })

  await test('Inactive users cannot log in', async () => {
    await prisma.director.update({ where: { id: ffAdminId }, data: { isActive: false } })
    const res = await login('FF0712345678', 'FairPass123')
    assert.equal(res.statusCode, 401)
    await prisma.director.update({ where: { id: ffAdminId }, data: { isActive: true } })
  })

  await test('Login errors do not reveal account existence', async () => {
    const unknown = await login('YY0700000000', 'whatever1')
    const wrongPw = await login('FF0712345678', 'wrongpass1')
    assert.equal(unknown.body.error, 'Invalid login ID or password.')
    assert.equal(wrongPw.body.error, 'Invalid login ID or password.')
  })

  // =========================================================================
  section('Company user management')
  const ffWorkspace = await prisma.workspace.findFirst({ where: { companyId: ffCompanyId } })
  const ffLayer1 = await prisma.layer.findFirst({ where: { workspaceId: ffWorkspace!.id, number: 1 } })
  const ffDept = await prisma.department.create({ data: { name: 'Claims', layerId: ffLayer1!.id, workspaceId: ffWorkspace!.id } })
  const ffAdminUser = { actorId: ffAdminId, actorType: 'director', workspaceId: ffWorkspace!.id }
  const ycAdminUser = { actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id }

  await test('A Fair First administrator can create a Fair First user with an auto-generated login ID', async () => {
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'FF Staff', phone: '0759999999', departmentId: ffDept.id, password: 'Staff@123' }, user: ffAdminUser }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.loginId, 'FF0759999999')
    assert.equal(res.body.companyId, ffCompanyId)
    assert.equal(res.body.temporaryPassword, 'Staff@123')
  })

  await test('A blank password generates a unique shareable temporary password that is never stored in plain text', async () => {
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'Generated Password User', phone: '0758888888', departmentId: ffDept.id }, user: ffAdminUser }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.loginId, 'FF0758888888')
    assert.match(res.body.temporaryPassword, /^Tw!7[A-Za-z0-9_-]{8}$/)
    const stored = await prisma.personnel.findUniqueOrThrow({ where: { id: res.body.id } })
    assert.notEqual(stored.password, res.body.temporaryPassword)
    assert.equal(await bcrypt.compare(res.body.temporaryPassword, stored.password), true)
    assert.equal(stored.mustChangePassword, true)
  })

  await test('Duplicate normalized phone within Fair First is rejected', async () => {
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'Dup', phone: '759999999', departmentId: ffDept.id, password: 'Staff@123' }, user: ffAdminUser }), res)
    assert.equal(res.statusCode, 409)
  })

  await test('The same phone can exist in another company', async () => {
    // 0759999999 already exists in Fair First; creating it under Youth Council must succeed.
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'YC Staff', phone: '0759999999', departmentId: ycDept.id, password: 'Staff@123' }, user: ycAdminUser }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.companyId, ycCompany.id)
    assert.equal(res.body.normalizedPhone, '94759999999')
    // Youth Council allows unprefixed login, so new users get the bare phone as login ID
    // (no YC prefix) — same convention as existing Youth Council users.
    assert.equal(res.body.loginId, '0759999999')
  })

  await test('A company administrator cannot create a user for another company', async () => {
    // FF admin passes a Youth Council department id — must be rejected (derived from token workspace).
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'Cross', phone: '0761112222', departmentId: ycDept.id, password: 'Staff@123' }, user: ffAdminUser }), res)
    assert.equal(res.statusCode, 404)
  })

  await test('A company administrator cannot assign the Syswise administrator role', async () => {
    const before = await prisma.director.count({ where: { isSyswiseAdmin: true } })
    const res = mockRes()
    await wsCtrl.createPersonnel(mockReq({ body: { name: 'Sneaky', phone: '0762223333', departmentId: ffDept.id, password: 'Staff@123', isSyswiseAdmin: true }, user: ffAdminUser }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.isSyswiseAdmin, undefined) // Personnel have no such field; flag is ignored.
    assert.equal(await prisma.director.count({ where: { isSyswiseAdmin: true } }), before)
  })

  // =========================================================================
  section('Chairman user management')
  const runChairmanGuard = async (user: any) => {
    const res = mockRes(); let nexted = false
    await requireChairman(mockReq({ user }), res, () => { nexted = true })
    return { res, nexted }
  }

  await test('A normal company director cannot access chairman user management', async () => {
    const { res, nexted } = await runChairmanGuard(ffAdminUser)
    assert.equal(nexted, false)
    assert.equal(res.statusCode, 403)
  })

  await prisma.director.update({ where: { id: adminDir.id }, data: { isChairman: true } })

  await test('The chairman can list only personnel in their own workspace', async () => {
    const { res: guardRes, nexted } = await runChairmanGuard(ycAdminUser)
    assert.equal(guardRes.statusCode, 200)
    assert.equal(nexted, true)

    const res = mockRes()
    await wsCtrl.getManagedUsers(mockReq({ user: ycAdminUser }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.some((person: any) => person.id === ycUser.id), true)
    assert.equal(res.body.some((person: any) => person.loginId === 'FF0759999999'), false)
    assert.equal(JSON.stringify(res.body).includes('password'), false)
  })

  await test('The chairman cannot reset a user from another company', async () => {
    const ffStaff = await prisma.personnel.findFirstOrThrow({ where: { loginId: 'FF0759999999' } })
    const res = mockRes()
    await wsCtrl.resetManagedUserPassword(mockReq({ user: ycAdminUser, params: { id: ffStaff.id } }), res)
    assert.equal(res.statusCode, 404)
  })

  await test('Chairman reset uses Youth@123 and forces a one-time password change', async () => {
    const resetRes = mockRes()
    await wsCtrl.resetManagedUserPassword(mockReq({ user: ycAdminUser, params: { id: ycUser.id } }), resetRes)
    assert.equal(resetRes.statusCode, 200)
    assert.equal(resetRes.body.temporaryPassword, 'Youth@123')
    assert.equal(resetRes.body.user.loginId, '0712345678')

    const stored = await prisma.personnel.findUniqueOrThrow({ where: { id: ycUser.id } })
    assert.equal(stored.mustChangePassword, true)
    assert.equal(await bcrypt.compare('Youth@123', stored.password), true)

    const loginRes = await login('0712345678', 'Youth@123')
    assert.equal(loginRes.statusCode, 401)
    assert.equal(loginRes.body.code, 'syswise_signin_required')

    const reuseRes = mockRes()
    await authCtrl.completeForcedPasswordChange(mockReq({
      user: { actorId: ycUser.id, actorType: 'personnel', workspaceId: ycWs.id },
      body: { newPassword: 'Youth@123' },
    }), reuseRes)
    assert.equal(reuseRes.statusCode, 400)

    const changeRes = mockRes()
    await authCtrl.completeForcedPasswordChange(mockReq({
      user: { actorId: ycUser.id, actorType: 'personnel', workspaceId: ycWs.id },
      body: { newPassword: 'YouthPrivate@456' },
    }), changeRes)
    assert.equal(changeRes.statusCode, 200)
    const changed = await prisma.personnel.findUniqueOrThrow({ where: { id: ycUser.id } })
    assert.equal(changed.mustChangePassword, false)
    assert.equal(await bcrypt.compare('YouthPrivate@456', changed.password), true)

    const repeatRes = mockRes()
    await authCtrl.completeForcedPasswordChange(mockReq({
      user: { actorId: ycUser.id, actorType: 'personnel', workspaceId: ycWs.id },
      body: { newPassword: 'AnotherPrivate@789' },
    }), repeatRes)
    assert.equal(repeatRes.statusCode, 409)

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { event: 'PERSONNEL_PASSWORD_RESET', actorDirectorId: adminDir.id } })
    assert.equal(JSON.stringify(audit).includes('Youth@123'), false)
  })

  // =========================================================================
  section('Fairfirst insurance management')
  const ffInsuranceStaff = await prisma.personnel.findFirstOrThrow({ where: { loginId: 'FF0759999999' } })
  const ffInsuranceUser = { actorId: ffInsuranceStaff.id, actorType: 'personnel', workspaceId: ffWorkspace!.id }

  await test('Insurance feature access is enabled only for Fairfirst', async () => {
    const guard = requireFeature(FEATURES.INSURANCE_MANAGEMENT)
    const ffRes = mockRes(); let ffNext = false
    await guard(mockReq({ user: ffInsuranceUser }), ffRes, () => { ffNext = true })
    assert.equal(ffNext, true)

    const ycRes = mockRes(); let ycNext = false
    await guard(mockReq({ user: ycAdminUser }), ycRes, () => { ycNext = true })
    assert.equal(ycNext, false)
    assert.equal(ycRes.statusCode, 403)
  })

  let motorQuotationId = ''
  await test('Any Fairfirst user can create a motor quotation valid for 30 days', async () => {
    const res = mockRes()
    await insuranceCtrl.createQuotation(mockReq({
      user: ffInsuranceUser,
      body: {
        quotationNumber: 'FF-Q-001', insuranceType: 'MOTOR', customerName: 'Test Customer', contactNumber: '0771234567',
        introducer: 'Nimal Perera', partner: 'Fairfirst Colombo Partner',
        vehicleNumber: 'WP CAB-1234', vehicleMakeModel: 'Toyota Aqua', fuelType: 'Hybrid', vehicleUsage: 'Private',
        sumInsured: 8500000, premium: 125000,
      },
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.createdByName, ffInsuranceStaff.name)
    assert.equal(res.body.status, 'ACTIVE')
    assert.equal(res.body.vehicleNumber, 'WP CAB-1234')
    assert.equal(res.body.introducer, 'Nimal Perera')
    assert.equal(res.body.partner, 'Fairfirst Colombo Partner')
    assert.match(res.body.quotationNumber, /^Q-\d{6,}$/)
    motorQuotationId = res.body.id
    const issue = new Date(res.body.issueDate)
    const expiry = new Date(res.body.expiresAt)
    assert.equal(expiry.getTime() - issue.getTime(), 30 * 24 * 60 * 60 * 1000)
  })

  await test('A different Fairfirst user can edit the quotation', async () => {
    const res = mockRes()
    await insuranceCtrl.updateQuotation(mockReq({
      user: ffAdminUser,
      params: { id: motorQuotationId },
      body: {
        quotationNumber: 'FF-Q-001', insuranceType: 'MOTOR', customerName: 'Test Customer', contactNumber: '0771234567',
        introducer: 'Nimal Perera', partner: 'Fairfirst Colombo Partner',
        vehicleNumber: 'WP CAB-1234', vehicleMakeModel: 'Toyota Aqua', fuelType: 'Hybrid', vehicleUsage: 'Private',
        sumInsured: 8500000, premium: 130000,
      },
    }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.premium, 130000)
  })

  await test('Non-motor quotations store only suitable type-specific details', async () => {
    const res = mockRes()
    await insuranceCtrl.createQuotation(mockReq({
      user: ffInsuranceUser,
      body: {
        quotationNumber: 'FF-FIRE-001', insuranceType: 'FIRE', customerName: 'Property Owner', contactNumber: '0770001111',
        propertyAddress: '10 Main Street', propertyType: 'Building and contents', propertyUsage: 'Commercial',
        vehicleNumber: 'SHOULD-NOT-BE-STORED', sumInsured: 25000000, premium: 220000,
      },
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.propertyAddress, '10 Main Street')
    assert.equal(res.body.vehicleNumber, null)
  })

  // Dates count from today, so these tests don't run out. Days and months are Sri Lanka's, like the app's.
  const isoDay = (date: Date) => date.toISOString().slice(0, 10)
  const sriLankaNow = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000)
  const inDays = (days: number) => isoDay(new Date(sriLankaNow().getTime() + days * 24 * 60 * 60 * 1000))

  let motorPolicyId = ''
  await test('An active quotation converts to a policy with a partial-payment balance', async () => {
    const res = mockRes()
    await insuranceCtrl.convertQuotation(mockReq({
      user: ffInsuranceUser,
      params: { id: motorQuotationId },
      body: { premium: 130000, gwp: 125000, companyPolicyNumber: 'FF/MOT/100', salesCode: 'SC-100', businessType: 'NEW', issueDate: inDays(0), expiryDate: inDays(364), paid: false, paymentAmount: 30000 },
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.paymentAmount, 30000)
    assert.equal(res.body.remainingAmount, 100000)
    assert.equal(res.body.paid, false)
    assert.equal(res.body.gwp, 125000)
    assert.match(res.body.policyNumber, /^P-\d{6,}$/)
    assert.equal(res.body.introducer, 'Nimal Perera')
    const quote = await prisma.insuranceQuotation.findUniqueOrThrow({ where: { id: motorQuotationId } })
    assert.equal(quote.status, 'CONVERTED')
    motorPolicyId = res.body.id
  })

  let directPolicyId = ''
  await test('A policy can be created directly with mandatory business data and marked paid in full', async () => {
    const res = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: {
        policyNumber: 'FF-DIRECT-001', insuranceType: 'TRAVEL', customerName: 'Traveller', contactNumber: '+94770002222',
        introducer: 'Travel Desk',
        companyPolicyNumber: 'FF/TRV/200', salesCode: 'SC-200', businessType: 'RENEWAL', gwp: 14000,
        passportNumber: 'N1234567', destination: 'Singapore', travelStartDate: '2026-09-01', travelEndDate: '2026-09-10',
        sumInsured: 5000000, premium: 15000, issueDate: '2026-08-05', expiryDate: '2026-09-10', paid: true, paymentAmount: 0,
      },
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.paid, true)
    assert.equal(res.body.paymentAmount, 15000)
    assert.equal(res.body.remainingAmount, 0)
    assert.equal(res.body.introducer, 'Travel Desk')
    assert.equal(res.body.businessType, 'RENEWAL')
    assert.equal(res.body.gwp, 14000)
    assert.equal(res.body.companyPolicyNumber, 'FF/TRV/200')
    assert.match(res.body.policyNumber, /^P-\d{6,}$/)
    directPolicyId = res.body.id
  })

  await test('A policy cannot be created without the company policy number', async () => {
    const res = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: {
        insuranceType: 'TRAVEL', customerName: 'No Number', contactNumber: '+94770003333',
        salesCode: 'SC-300', businessType: 'NEW', gwp: 9000,
        passportNumber: 'N7654321', destination: 'Dubai', travelStartDate: '2026-09-01', travelEndDate: '2026-09-10',
        sumInsured: 1000000, premium: 10000, issueDate: '2026-08-05', expiryDate: '2026-09-10',
      },
    }), res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.error, 'Company policy number is required')
  })

  await test('An expired quotation can be renewed under a new automatic number', async () => {
    const createRes = mockRes()
    await insuranceCtrl.createQuotation(mockReq({
      user: ffInsuranceUser,
      body: {
        quotationNumber: 'FF-OLD-001', insuranceType: 'CASUALTY', customerName: 'Renewal Customer', contactNumber: '0761234567',
        introducer: 'Branch Manager', partner: 'Regional Partner',
        businessActivity: 'Retail', riskDescription: 'Public liability', sumInsured: 10000000, premium: 45000,
      },
    }), createRes)
    await prisma.insuranceQuotation.update({ where: { id: createRes.body.id }, data: { expiresAt: new Date('2026-01-01') } })
    const renewRes = mockRes()
    await insuranceCtrl.renewQuotation(mockReq({ user: ffAdminUser, params: { id: createRes.body.id }, body: { premium: 47500 } }), renewRes)
    assert.equal(renewRes.statusCode, 201)
    assert.match(renewRes.body.quotationNumber, /^Q-\d{6,}$/)
    assert.notEqual(renewRes.body.quotationNumber, createRes.body.quotationNumber)
    assert.equal(renewRes.body.premium, 47500)
    assert.equal(renewRes.body.introducer, 'Branch Manager')
    assert.equal(renewRes.body.partner, 'Regional Partner')
    const original = await prisma.insuranceQuotation.findUniqueOrThrow({ where: { id: createRes.body.id } })
    assert.equal(original.status, 'RENEWED')
    assert.equal(renewRes.body.renewedFromId, original.id)
  })

  const marinePolicyBody = (extra: Record<string, unknown>) => ({
    insuranceType: 'MARINE', customerName: 'Month Test', contactNumber: '0770000000',
    companyPolicyNumber: `FF/MAR/${Math.floor(Math.random() * 1e6)}`, salesCode: 'SC-MONTH', businessType: 'NEW',
    cargoDescription: 'Tea chests', transitFrom: 'Colombo', transitTo: 'Dubai', conveyance: 'Vessel',
    sumInsured: 1000000, premium: 10000, paid: true,
    ...extra,
  })

  await test('The summary counts only the current month and nets cancellations off written GWP', async () => {
    const now = sriLankaNow()
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
    const nextYear = new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), 1))

    const before = mockRes()
    await insuranceCtrl.getInsuranceSummary(mockReq({ user: ffInsuranceUser }), before)
    assert.equal(before.statusCode, 200)
    assert.equal(before.body.quotationTotals.ACTIVE.value, 267500)
    const baseWritten = before.body.policyTotals.written.value

    const thisMonth = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: marinePolicyBody({ gwp: 1000, issueDate: isoDay(monthStart), expiryDate: isoDay(nextYear) }),
    }), thisMonth)
    assert.equal(thisMonth.statusCode, 201)

    // Issued last month, so it must not move this month's figures at all.
    const priorMonth = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: marinePolicyBody({ gwp: 5000, issueDate: isoDay(lastMonth), expiryDate: isoDay(nextYear) }),
    }), priorMonth)
    assert.equal(priorMonth.statusCode, 201)

    const after = mockRes()
    await insuranceCtrl.getInsuranceSummary(mockReq({ user: ffInsuranceUser }), after)
    assert.equal(after.body.month, `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`)
    assert.equal(after.body.policyTotals.written.value, Math.round((baseWritten + 1000) * 100) / 100)
    assert.equal(
      after.body.finalPolicyGwp,
      Math.round((after.body.policyTotals.written.value - after.body.policyTotals.cancelled.value) * 100) / 100,
    )
  })

  await test('An active policy can be renewed into a new record, leaving the old month untouched', async () => {
    const now = sriLankaNow()
    const nextYear = new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), 1))
    const seed = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: marinePolicyBody({ gwp: 2000, issueDate: isoDay(now), expiryDate: isoDay(nextYear) }),
    }), seed)
    assert.equal(seed.statusCode, 201)
    assert.equal(seed.body.status, 'ACTIVE')
    const originalId = seed.body.id

    const res = mockRes()
    await insuranceCtrl.renewPolicy(mockReq({
      user: ffInsuranceUser,
      params: { id: originalId },
      body: {
        companyPolicyNumber: 'FF/MAR/RENEW1', salesCode: 'SC-RENEW', businessType: 'RENEWAL',
        premium: 12000, gwp: 2500, issueDate: isoDay(now), expiryDate: isoDay(nextYear), paid: true,
      },
    }), res)
    assert.equal(res.statusCode, 201)
    assert.notEqual(res.body.id, originalId)
    assert.equal(res.body.renewedFromId, originalId)
    assert.equal(res.body.gwp, 2500)
    assert.equal(res.body.customerName, 'Month Test')
    assert.match(res.body.policyNumber, /^P-\d{6,}$/)

    const previous = await prisma.insurancePolicy.findUniqueOrThrow({ where: { id: originalId } })
    assert.equal(previous.status, 'RENEWED')
    assert.equal(Number(previous.gwp), 2000)

    // RENEWED is terminal: the status refresh must never move it back.
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    assert.equal(listRes.body.find((row: any) => row.id === originalId).status, 'RENEWED')

    const again = mockRes()
    await insuranceCtrl.renewPolicy(mockReq({
      user: ffInsuranceUser,
      params: { id: originalId },
      body: {
        companyPolicyNumber: 'FF/MAR/RENEW2', salesCode: 'SC-RENEW', businessType: 'RENEWAL',
        premium: 12000, gwp: 2500, issueDate: isoDay(now), expiryDate: isoDay(nextYear), paid: true,
      },
    }), again)
    assert.equal(again.statusCode, 409)
  })

  await test('Converted quotations are hidden from quotation listings', async () => {
    const res = mockRes()
    await insuranceCtrl.listQuotations(mockReq({ user: ffInsuranceUser, query: {} }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.some((quotation: any) => quotation.id === motorQuotationId), false)
    assert.equal(res.body.some((quotation: any) => quotation.status === 'CONVERTED'), false)
  })

  await test('Motor policies with no payment after 30 days are cancelled and can be reactivated with payment', async () => {
    const policy = await prisma.insurancePolicy.update({
      where: { id: motorPolicyId },
      data: { issueDate: new Date('2026-01-01'), expiryDate: new Date(inDays(250)), paid: false, paymentAmount: 0, status: 'ACTIVE' },
    })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    assert.equal(listRes.body.find((row: any) => row.id === policy.id).status, 'CANCELLED')

    const reactivateRes = mockRes()
    await insuranceCtrl.reactivatePolicy(mockReq({
      user: ffInsuranceUser,
      params: { id: policy.id },
      body: { companyPolicyNumber: 'FF/MOT/201', salesCode: 'SC-201', businessType: 'RENEWAL', premium: 18000, gwp: 17000, issueDate: inDays(0), expiryDate: inDays(364), paymentAmount: 5000 },
    }), reactivateRes)
    assert.equal(reactivateRes.statusCode, 200)
    assert.equal(reactivateRes.body.status, 'ACTIVE')
    assert.equal(reactivateRes.body.paymentAmount, 5000)
    assert.equal(reactivateRes.body.gwp, 17000)
  })

  await test('Non-motor policies stay active when no payment is made, until their expiry date', async () => {
    // Same unpaid, long-overdue shape as the motor case above — but travel, so it must not lapse.
    await prisma.insurancePolicy.update({
      where: { id: directPolicyId },
      data: { issueDate: new Date('2026-01-01'), expiryDate: new Date(inDays(250)), paid: false, paymentAmount: 0, status: 'ACTIVE' },
    })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    assert.equal(listRes.body.find((row: any) => row.id === directPolicyId).status, 'ACTIVE')
  })

  await test('A part-paid motor policy is cancelled when the balance is still outstanding at 30 days', async () => {
    await prisma.insurancePolicy.update({
      where: { id: motorPolicyId },
      data: { issueDate: new Date('2026-01-01'), expiryDate: new Date(inDays(250)), paid: false, paymentAmount: 30000, premium: 130000, status: 'ACTIVE', cancelledAt: null },
    })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    const row = listRes.body.find((item: any) => item.id === motorPolicyId)
    assert.equal(row.status, 'CANCELLED')
    // Cancelled 30 days after issue, which is not the expiry date.
    assert.equal(new Date(row.cancelledAt).toISOString().slice(0, 10), '2026-01-31')
  })

  await test('Paying the motor premium in full clears the cancellation', async () => {
    await prisma.insurancePolicy.update({ where: { id: motorPolicyId }, data: { paymentAmount: 130000, paid: true } })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    const row = listRes.body.find((item: any) => item.id === motorPolicyId)
    assert.equal(row.status, 'ACTIVE')
    assert.equal(row.cancelledAt, null)
  })

  await test('Cancellation wins over expiry when a motor policy is both unpaid and past its expiry date', async () => {
    await prisma.insurancePolicy.update({
      where: { id: motorPolicyId },
      data: { issueDate: new Date('2026-01-01'), expiryDate: new Date('2026-06-01'), paid: false, paymentAmount: 0, status: 'ACTIVE', cancelledAt: null },
    })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    const row = listRes.body.find((item: any) => item.id === motorPolicyId)
    assert.equal(row.status, 'CANCELLED')
    assert.equal(new Date(row.cancelledAt).toISOString().slice(0, 10), '2026-01-31')
  })

  await test('A part-paid non-motor policy is never cancelled for the outstanding balance', async () => {
    await prisma.insurancePolicy.update({
      where: { id: directPolicyId },
      data: { issueDate: new Date('2026-01-01'), expiryDate: new Date(inDays(250)), paid: false, paymentAmount: 1, status: 'ACTIVE', cancelledAt: null },
    })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    const row = listRes.body.find((item: any) => item.id === directPolicyId)
    assert.equal(row.status, 'ACTIVE')
    assert.equal(row.cancelledAt, null)
  })

  await test('A non-motor policy already marked cancelled is restored to active', async () => {
    await prisma.insurancePolicy.update({ where: { id: directPolicyId }, data: { status: 'CANCELLED' } })
    const listRes = mockRes()
    await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    assert.equal(listRes.body.find((row: any) => row.id === directPolicyId).status, 'ACTIVE')
  })

  await test('A motor policy issued more than 30 days ago with no payment is created cancelled', async () => {
    const staleIssue = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const futureExpiry = new Date(Date.now() + 300 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const motorRes = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: {
        insuranceType: 'MOTOR', customerName: 'Stale Motor', contactNumber: '0771110000',
        companyPolicyNumber: 'FF/MOT/300', salesCode: 'SC-300', businessType: 'NEW', gwp: 12000,
        vehicleNumber: 'WP CAB-9999', vehicleMakeModel: 'Toyota Aqua', fuelType: 'Petrol', vehicleUsage: 'Private',
        sumInsured: 2000000, premium: 15000, issueDate: staleIssue, expiryDate: futureExpiry, paymentAmount: 0,
      },
    }), motorRes)
    assert.equal(motorRes.statusCode, 201)
    assert.equal(motorRes.body.status, 'CANCELLED')

    // The identical shape as a marine policy must be created active instead.
    const marineRes = mockRes()
    await insuranceCtrl.createPolicy(mockReq({
      user: ffInsuranceUser,
      body: {
        insuranceType: 'MARINE', customerName: 'Stale Marine', contactNumber: '0771110001',
        companyPolicyNumber: 'FF/MAR/300', salesCode: 'SC-300', businessType: 'NEW', gwp: 12000,
        cargoDescription: 'Tea chests', transitFrom: 'Colombo', transitTo: 'Dubai', conveyance: 'Vessel',
        sumInsured: 2000000, premium: 15000, issueDate: staleIssue, expiryDate: futureExpiry, paymentAmount: 0,
      },
    }), marineRes)
    assert.equal(marineRes.statusCode, 201)
    assert.equal(marineRes.body.status, 'ACTIVE')
  })

  await test('Past-expiry policies become expired and can also be reactivated', async () => {
    await prisma.insurancePolicy.update({ where: { id: directPolicyId }, data: { expiryDate: new Date('2026-07-01'), status: 'ACTIVE' } })
    const listRes = mockRes(); await insuranceCtrl.listPolicies(mockReq({ user: ffInsuranceUser, query: {} }), listRes)
    assert.equal(listRes.body.find((row: any) => row.id === directPolicyId).status, 'EXPIRED')
    const res = mockRes()
    await insuranceCtrl.reactivatePolicy(mockReq({ user: ffInsuranceUser, params: { id: directPolicyId }, body: { companyPolicyNumber: 'FF/TRV/202', salesCode: 'SC-202', businessType: 'RENEWAL', premium: 19000, gwp: 18500, issueDate: inDays(0), expiryDate: inDays(364), paymentAmount: 6000 } }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.status, 'ACTIVE')
  })

  await test('Director can complete mandatory business data on an existing policy', async () => {
    await prisma.insurancePolicy.update({ where: { id: directPolicyId }, data: { companyPolicyNumber: null, salesCode: null, businessType: null, gwp: 0 } })
    const listRes = mockRes(); await insuranceCtrl.listIncompletePolicies(mockReq({ user: ffAdminUser }), listRes)
    assert.equal(listRes.body.some((policy: any) => policy.id === directPolicyId), true)
    const updateRes = mockRes()
    await insuranceCtrl.completePolicyBusinessDetails(mockReq({ user: ffAdminUser, params: { id: directPolicyId }, body: { companyPolicyNumber: 'FF/TRV/203', salesCode: 'SC-203', businessType: 'NEW', gwp: 18000 } }), updateRes)
    assert.equal(updateRes.statusCode, 200)
    assert.equal(updateRes.body.gwp, 18000)
    assert.equal(updateRes.body.companyPolicyNumber, 'FF/TRV/203')
  })

  await test('A policy missing only the company policy number is still flagged at login', async () => {
    await prisma.insurancePolicy.update({ where: { id: directPolicyId }, data: { companyPolicyNumber: null } })
    const listRes = mockRes(); await insuranceCtrl.listIncompletePolicies(mockReq({ user: ffAdminUser }), listRes)
    assert.equal(listRes.body.some((policy: any) => policy.id === directPolicyId), true)

    const updateRes = mockRes()
    await insuranceCtrl.completePolicyBusinessDetails(mockReq({ user: ffAdminUser, params: { id: directPolicyId }, body: { companyPolicyNumber: 'FF/TRV/204', salesCode: 'SC-203', businessType: 'NEW', gwp: 18000 } }), updateRes)
    assert.equal(updateRes.statusCode, 200)

    const clearedRes = mockRes(); await insuranceCtrl.listIncompletePolicies(mockReq({ user: ffAdminUser }), clearedRes)
    assert.equal(clearedRes.body.some((policy: any) => policy.id === directPolicyId), false)
  })

  await test('Insurance records remain isolated from other company workspaces', async () => {
    const quoteRes = mockRes(); await insuranceCtrl.listQuotations(mockReq({ user: ycAdminUser, query: {} }), quoteRes)
    const policyRes = mockRes(); await insuranceCtrl.listPolicies(mockReq({ user: ycAdminUser, query: {} }), policyRes)
    assert.deepEqual(quoteRes.body, [])
    assert.deepEqual(policyRes.body, [])
    assert.equal(await prisma.insuranceQuotation.count({ where: { workspaceId: ycWs.id } }), 0)
    assert.equal(await prisma.insurancePolicy.count({ where: { workspaceId: ycWs.id } }), 0)
  })

  // =========================================================================
  section('Assigned task activity auto-start')
  const activityProject = await prisma.project.create({
    data: { workspaceId: ffWorkspace!.id, directorId: ffAdminId, name: 'Activity Auto-start Test' },
  })
  const ffActivityUser = {
    actorId: ffInsuranceStaff.id,
    actorType: 'personnel',
    workspaceId: ffWorkspace!.id,
    departmentId: ffInsuranceStaff.departmentId,
  }
  const createAssignedActivityTask = (title: string, departmentOnly = false, creatorIsAssignee = false) => prisma.task.create({
    data: {
      workspaceId: ffWorkspace!.id,
      projectId: activityProject.id,
      title,
      status: 'ASSIGNED',
      deadline: creatorIsAssignee ? new Date('2027-01-01') : undefined,
      originalDeadline: creatorIsAssignee ? new Date('2027-01-01') : undefined,
      createdByPersonnelId: creatorIsAssignee ? ffInsuranceStaff.id : undefined,
      assignments: { create: departmentOnly ? { departmentId: ffInsuranceStaff.departmentId } : { personnelId: ffInsuranceStaff.id } },
    },
  })

  await test('An assignee progress update automatically starts an assigned task', async () => {
    const task = await createAssignedActivityTask('Progress starts work')
    const res = mockRes()
    await taskCtrl.addProgressLog(mockReq({
      params: { id: task.id }, body: { note: 'Work has begun' }, user: ffActivityUser,
    }), res)
    assert.equal(res.statusCode, 201)
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } })
    assert.equal(stored.status, 'IN_PROGRESS')
    assert.equal(stored.actedById, ffInsuranceStaff.id)
    assert.ok(stored.startedAt)
    const audit = await prisma.auditLog.findFirst({ where: { taskId: task.id, event: 'TASK_STARTED' } })
    assert.equal((audit?.payload as any)?.trigger, 'progress_update')
  })

  await test('A department member comment claims and starts a department task', async () => {
    const task = await createAssignedActivityTask('Comment starts department work', true)
    const res = mockRes()
    await taskCtrl.addComment(mockReq({
      params: { id: task.id }, body: { content: 'I am working on this' }, user: ffActivityUser,
    }), res)
    assert.equal(res.statusCode, 201)
    const stored = await prisma.task.findUniqueOrThrow({ where: { id: task.id } })
    assert.equal(stored.status, 'IN_PROGRESS')
    const assignments = await prisma.taskAssignment.findMany({ where: { taskId: task.id } })
    assert.equal(assignments.some(item => item.personnelId === ffInsuranceStaff.id), true)
    assert.equal(assignments.some(item => item.departmentId === ffInsuranceStaff.departmentId), false)
  })

  await test('Creating a subtask automatically starts the assigned parent task', async () => {
    const parent = await createAssignedActivityTask('Subtask starts work')
    const res = mockRes()
    await taskCtrl.createTask(mockReq({
      body: { title: 'First work item', projectId: activityProject.id, parentTaskId: parent.id },
      user: ffActivityUser,
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: parent.id } })).status, 'IN_PROGRESS')
  })

  await test('Editing an assigned task automatically starts it for its assignee', async () => {
    const task = await createAssignedActivityTask('Edit starts work')
    const res = mockRes()
    await taskCtrl.updateTask(mockReq({
      params: { id: task.id }, body: { description: 'Added working details' }, user: ffActivityUser,
    }), res)
    assert.equal(res.statusCode, 200)
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'IN_PROGRESS')
  })

  await test('Extending a deadline starts the task only when the creator is also its assignee', async () => {
    const task = await createAssignedActivityTask('Deadline starts work', false, true)
    const res = mockRes()
    await taskCtrl.extendDeadline(mockReq({
      params: { id: task.id },
      body: { newDeadline: '2027-02-01', reason: 'More implementation time' },
      user: ffActivityUser,
    }), res)
    assert.equal(res.statusCode, 200)
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'IN_PROGRESS')
  })

  await test('A director comment does not start somebody else\'s assigned task', async () => {
    const task = await createAssignedActivityTask('Director comment is administrative')
    const res = mockRes()
    await taskCtrl.addComment(mockReq({
      params: { id: task.id }, body: { content: 'Please clarify this task' }, user: ffAdminUser,
    }), res)
    assert.equal(res.statusCode, 201)
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status, 'ASSIGNED')
  })

  // =========================================================================
  section('Director progress-update editing')
  const ffStaffForUpdate = await prisma.personnel.findFirstOrThrow({ where: { loginId: 'FF0759999999' } })
  const editProject = await prisma.project.create({
    data: { workspaceId: ffWorkspace!.id, directorId: ffAdminId, name: 'Progress Edit Test' },
  })
  const editTask = await prisma.task.create({
    data: { workspaceId: ffWorkspace!.id, projectId: editProject.id, title: 'Editable Progress', createdByDirectorId: ffAdminId },
  })
  const personnelUpdate = await prisma.taskProgressLog.create({
    data: {
      workspaceId: ffWorkspace!.id,
      taskId: editTask.id,
      authorType: 'personnel',
      authorPersonnelId: ffStaffForUpdate.id,
      note: 'Original personnel update',
    },
  })

  await test('A director can edit an update posted by personnel in the same workspace', async () => {
    const res = mockRes()
    await taskCtrl.updateProgressLog(mockReq({
      params: { id: editTask.id, logId: personnelUpdate.id },
      body: { note: 'Director corrected update' },
      user: ffAdminUser,
    }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.note, 'Director corrected update')
    assert.ok(res.body.editedAt)
    assert.equal(res.body.authorPersonnelId, ffStaffForUpdate.id)
    const audit = await prisma.auditLog.findFirst({ where: { event: 'PROGRESS_LOG_EDITED', taskId: editTask.id } })
    assert.equal(audit?.actorDirectorId, ffAdminId)
    assert.equal((audit?.payload as any)?.previousNote, 'Original personnel update')
    assert.equal((audit?.payload as any)?.updatedNote, 'Director corrected update')
  })

  await test('Personnel cannot use the director progress-update edit endpoint', async () => {
    const res = mockRes()
    await taskCtrl.updateProgressLog(mockReq({
      params: { id: editTask.id, logId: personnelUpdate.id },
      body: { note: 'Unauthorized change' },
      user: { actorId: ffStaffForUpdate.id, actorType: 'personnel', workspaceId: ffWorkspace!.id },
    }), res)
    assert.equal(res.statusCode, 403)
    const stored = await prisma.taskProgressLog.findUniqueOrThrow({ where: { id: personnelUpdate.id } })
    assert.equal(stored.note, 'Director corrected update')
  })

  await test('A director cannot edit an update from another workspace', async () => {
    const res = mockRes()
    await taskCtrl.updateProgressLog(mockReq({
      params: { id: editTask.id, logId: personnelUpdate.id },
      body: { note: 'Cross-workspace change' },
      user: ycAdminUser,
    }), res)
    assert.equal(res.statusCode, 404)
  })

  // =========================================================================
  section('Versioned scoring and cancelled-task review')
  await test('Edited point values apply only to future events', async () => {
    const firstTask = await prisma.task.create({
      data: { workspaceId: ffWorkspace!.id, projectId: activityProject.id, title: 'Scoring before change' },
    })
    const secondTask = await prisma.task.create({
      data: { workspaceId: ffWorkspace!.id, projectId: activityProject.id, title: 'Scoring after change' },
    })
    const before = (await computeWorkspaceScores(ffWorkspace!.id)).find(row => row.id === ffInsuranceStaff.id)!.taskUpdatePoints
    const oldEventAt = new Date(Date.now() - 60_000)
    await prisma.taskProgressLog.create({
      data: { workspaceId: ffWorkspace!.id, taskId: firstTask.id, authorType: 'personnel', authorPersonnelId: ffInsuranceStaff.id, note: 'Before rule', logDate: oldEventAt },
    })

    const settingsRes = mockRes()
    await auditCtrl.updateScoringSettings(mockReq({
      user: ffAdminUser,
      body: { points: { TASK_UPDATE: 9 } },
    }), settingsRes)
    assert.equal(settingsRes.statusCode, 200)
    assert.equal(settingsRes.body.points.TASK_UPDATE, 9)

    await prisma.taskProgressLog.create({
      data: { workspaceId: ffWorkspace!.id, taskId: secondTask.id, authorType: 'personnel', authorPersonnelId: ffInsuranceStaff.id, note: 'After rule', logDate: new Date(Date.now() + 1_000) },
    })
    const after = (await computeWorkspaceScores(ffWorkspace!.id)).find(row => row.id === ffInsuranceStaff.id)!.taskUpdatePoints
    assert.equal(after - before, 11) // original +2, future +9
  })

  await test('A cancelled task stays neutral until the director decides to deduct', async () => {
    const task = await prisma.task.create({
      data: {
        workspaceId: ffWorkspace!.id,
        projectId: activityProject.id,
        title: 'Cancellation penalty review',
        status: 'IN_PROGRESS',
        actedById: ffInsuranceStaff.id,
        actedByType: 'personnel',
        assignments: { create: { personnelId: ffInsuranceStaff.id } },
      },
    })
    const baseline = (await computeWorkspaceScores(ffWorkspace!.id)).find(row => row.id === ffInsuranceStaff.id)!.cancellationPoints
    const cancelRes = mockRes()
    await taskCtrl.cancelTask(mockReq({ user: ffAdminUser, params: { id: task.id }, body: { reason: 'Work no longer required' } }), cancelRes)
    assert.equal(cancelRes.statusCode, 200)

    const pending = await prisma.taskCancellationReview.findUniqueOrThrow({ where: { taskId: task.id }, include: { recipients: true } })
    assert.equal(pending.status, 'PENDING')
    assert.deepEqual(pending.recipients.map(item => item.personnelId), [ffInsuranceStaff.id])
    const neutral = (await computeWorkspaceScores(ffWorkspace!.id)).find(row => row.id === ffInsuranceStaff.id)!.cancellationPoints
    assert.equal(neutral, baseline)

    const listRes = mockRes()
    await auditCtrl.listCancelledTaskReviews(mockReq({ user: ffAdminUser, query: { status: 'pending' } }), listRes)
    assert.equal(listRes.statusCode, 200)
    assert.equal(listRes.body.reviews.some((item: any) => item.task.id === task.id), true)

    const decisionRes = mockRes()
    await auditCtrl.decideCancelledTaskReview(mockReq({ user: ffAdminUser, params: { taskId: task.id }, body: { decision: 'DEDUCT' } }), decisionRes)
    assert.equal(decisionRes.statusCode, 200)
    assert.equal(decisionRes.body.penaltyPoints, -5)
    const deducted = (await computeWorkspaceScores(ffWorkspace!.id)).find(row => row.id === ffInsuranceStaff.id)!
    assert.equal(deducted.cancellationPoints - baseline, -5)
    assert.equal(deducted.cancellationCount, 1)
  })

  await test('The director can waive a cancelled-task penalty', async () => {
    const task = await prisma.task.create({
      data: {
        workspaceId: ffWorkspace!.id,
        projectId: activityProject.id,
        title: 'Waived cancellation',
        status: 'ASSIGNED',
        assignments: { create: { personnelId: ffInsuranceStaff.id } },
      },
    })
    await taskCtrl.cancelTask(mockReq({ user: ffAdminUser, params: { id: task.id }, body: { reason: 'Cancelled by customer' } }), mockRes())
    const decisionRes = mockRes()
    await auditCtrl.decideCancelledTaskReview(mockReq({ user: ffAdminUser, params: { taskId: task.id }, body: { decision: 'DONT_DEDUCT' } }), decisionRes)
    assert.equal(decisionRes.statusCode, 200)
    assert.equal(decisionRes.body.status, 'NOT_DEDUCTED')
    assert.equal(decisionRes.body.penaltyPoints, null)
  })

  // =========================================================================
  section('System Admin support access')
  await test('The global account directory excludes System Admin accounts', async () => {
    const res = mockRes()
    await authCtrl.listImpersonationTargets(mockReq({ user: ycAdminUser }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.some((target: any) => target.id === adminDir.id), false)
    assert.equal(res.body.some((target: any) => target.id === ffAdminId && target.actorType === 'director'), true)
    assert.equal(res.body.some((target: any) => target.loginId === 'FF0759999999' && target.actorType === 'personnel'), true)
  })

  await test('Support access rejects a normal session token as step-up verification', async () => {
    const ffStaff = await prisma.personnel.findFirstOrThrow({ where: { loginId: 'FF0759999999' } })
    const passwordToken = jwt.sign(
      { actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id, authenticationMethod: 'password' },
      process.env.JWT_SECRET!,
      { expiresIn: '5m' },
    )
    const res = mockRes()
    await authCtrl.startImpersonation(mockReq({
      user: ycAdminUser,
      body: { targetActorId: ffStaff.id, targetActorType: 'personnel', reason: 'Approved support ticket', stepUpToken: passwordToken },
    }), res)
    // 403, not 401: the administrator stays signed in and is asked for the passkey again.
    assert.equal(res.statusCode, 403)
    assert.equal(await prisma.impersonationSession.count({ where: { adminId: adminDir.id } }), 0)
  })

  await test('Passkey-verified support access is cross-company, audited, and immediately revocable', async () => {
    const ffStaff = await prisma.personnel.findFirstOrThrow({ where: { loginId: 'FF0759999999' } })
    const start = (stepUpToken: string, res: any) => authCtrl.startImpersonation(mockReq({
      user: ycAdminUser,
      body: { targetActorId: ffStaff.id, targetActorType: 'personnel', reason: 'Approved support ticket TW-1042', stepUpToken },
      ip: '10.8.0.1',
    }), res)
    // A passkey sign-in token is not enough: support access needs its own one-time proof.
    const signInToken = jwt.sign(
      { actorId: adminDir.id, actorType: 'director', workspaceId: ycWs.id, authenticationMethod: 'webauthn' },
      process.env.JWT_SECRET!,
      { expiresIn: '5m' },
    )
    const signInRes = mockRes()
    await start(signInToken, signInRes)
    assert.equal(signInRes.statusCode, 403)

    // The proof supportVerificationVerify leaves after a real passkey check (covered in supportAccess.test.ts).
    const proofId = 'onboarding-test-proof'
    await prisma.director.update({ where: { id: adminDir.id }, data: { webAuthnChallenge: SUPPORT_PROOF_PREFIX + proofId } })
    const stepUpToken = jwt.sign({ purpose: SUPPORT_PURPOSE, adminId: adminDir.id, proofId }, process.env.JWT_SECRET!, { expiresIn: '5m' })
    const startRes = mockRes()
    await start(stepUpToken, startRes)
    assert.equal(startRes.statusCode, 200)
    const replayRes = mockRes()
    await start(stepUpToken, replayRes)
    assert.equal(replayRes.statusCode, 403) // the proof works once
    assert.equal(startRes.body.user.workspaceId, ffWorkspace!.id)
    assert.equal(startRes.body.user.impersonation.reason, 'Approved support ticket TW-1042')

    const claims = jwt.verify(startRes.body.token, process.env.JWT_SECRET!) as jwt.JwtPayload
    assert.equal(claims.adminId, adminDir.id)
    assert.equal(claims.actorId, ffStaff.id)
    assert.equal(Number(claims.exp) - Number(claims.iat), 15 * 60)

    const session = await prisma.impersonationSession.findUniqueOrThrow({ where: { id: claims.impersonationSessionId as string } })
    assert.equal(session.reason, 'Approved support ticket TW-1042')
    assert.ok(session.expiresAt)
    assert.ok(await prisma.auditLog.findFirst({ where: { event: 'IMPERSONATION_STARTED', actorDirectorId: adminDir.id } }))

    const revokeRes = mockRes()
    await authCtrl.revokeImpersonationSession(mockReq({
      user: ycAdminUser,
      params: { id: claims.impersonationSessionId },
    }), revokeRes)
    assert.equal(revokeRes.statusCode, 200)
    assert.ok(await prisma.auditLog.findFirst({ where: { event: 'IMPERSONATION_REVOKED', actorDirectorId: adminDir.id } }))

    const authRes = mockRes(); let nexted = false
    await authenticateToken(mockReq({ headers: { authorization: `Bearer ${startRes.body.token}` } }), authRes, () => { nexted = true })
    assert.equal(nexted, false)
    assert.equal(authRes.statusCode, 401)
  })

  // =========================================================================
  section('Data isolation')
  await test('Youth Council listing does not include Fair First users (and vice versa)', async () => {
    const ycRes = mockRes()
    await wsCtrl.getPersonnel(mockReq({ query: {}, user: ycAdminUser }), ycRes)
    const ycIds = ycRes.body.map((p: any) => p.companyId)
    assert.equal(ycIds.every((id: string) => id !== ffCompanyId), true)

    const ffRes = mockRes()
    await wsCtrl.getPersonnel(mockReq({ query: {}, user: ffAdminUser }), ffRes)
    const ffIds = ffRes.body.map((p: any) => p.companyId)
    assert.equal(ffIds.every((id: string) => id !== ycCompany.id), true)
    assert.ok(ffRes.body.length >= 1)
  })

  await test('Users cannot bypass isolation through object IDs', async () => {
    const ffStaff = await prisma.personnel.findFirst({ where: { companyId: ffCompanyId, loginId: 'FF0759999999' } })
    // Youth Council admin tries to move a Fair First person by id -> not found (scoped by workspace).
    const res = mockRes()
    await wsCtrl.movePersonnel(mockReq({ params: { id: ffStaff!.id }, body: { departmentId: ycDept.id }, user: ycAdminUser }), res)
    assert.equal(res.statusCode, 404)
  })

  await test('Cross-company department access is denied (departments scoped to workspace)', async () => {
    const res = mockRes()
    await wsCtrl.getDepartments(mockReq({ query: {}, user: ffAdminUser }), res)
    const ids = res.body.map((d: any) => d.id)
    assert.equal(ids.includes(ycDept.id), false)
    assert.equal(ids.includes(ffDept.id), true)
  })

  await test('New-request notifications target only Syswise administrators', async () => {
    const notifs = await prisma.notification.findMany({ where: { type: 'company_request_submitted' } })
    assert.ok(notifs.length >= 1)
    assert.equal(notifs.every(n => n.recipientDirectorId === adminDir.id), true)
  })

  await test('Audit log records the submission and approval and never stores secrets', async () => {
    const logs = await prisma.auditLog.findMany({ where: { event: { in: ['COMPANY_REQUEST_SUBMITTED', 'COMPANY_ADMINISTRATOR_CREATED'] } } })
    assert.ok(logs.length >= 2)
    const blob = JSON.stringify(logs)
    assert.equal(blob.includes('FairPass123'), false)
    assert.equal(blob.includes('$2'), false) // no bcrypt hashes leaked into audit payloads
  })

  // ---- Summary --------------------------------------------------------------
  console.log(`\n${passed} passed, ${failed} failed`)
  await prisma.$disconnect()
  if (failed) { console.error('Failing tests: ' + failures.join(', ')); process.exit(1) }
}

main().catch(err => { console.error(err); process.exit(1) })
