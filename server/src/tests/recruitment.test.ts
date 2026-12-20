/**
 * REC1: Applications (recruitment forms with a public link). Real routes, real PostgreSQL in a
 * throwaway local database (dropped and re-created each run, STD-29). Sample data only: the NIC
 * numbers below are made up and only pass the pattern. Nothing leaves this machine.
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import path from 'node:path'
import express from 'express'
import jwt from 'jsonwebtoken'

const SERVER = path.resolve(__dirname, '../..')
const original = new URL(process.env.DATABASE_URL!)
if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('Recruitment tests require local PostgreSQL')
const dbUrl = (name: string) => Object.assign(new URL(original), { pathname: `/${name}` }).toString()
const DB = 'taskwise_recruitment_test'
process.env.DATABASE_URL = dbUrl(DB)
process.env.JWT_SECRET = 'isolated-recruitment-tests-only'
delete process.env.RECRUITMENT_HASH_SECRET

// Sample files: the first bytes decide the type, whatever the name says.
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n% sample\n'), Buffer.alloc(2048, 0x20), Buffer.from('\n%%EOF')])
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(512, 1)])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(512, 2)])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 2, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(512, 3)])
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1024, 0x90)])
const HTML = Buffer.from('<!doctype html><script>alert(1)</script>')
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')

async function freshDatabase() {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: dbUrl('postgres') } } })
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}"`)
  await admin.$disconnect()
  execSync('npx prisma migrate deploy', { cwd: SERVER, env: { ...process.env, DATABASE_URL: dbUrl(DB) }, stdio: 'ignore' })
}

async function main() {
  await freshDatabase()
  const db = (await import('../prisma')).default
  const { default: ownerRoutes, recruitmentPublicRoutes } = await import('../routes/recruitmentRoutes')
  const ctl = await import('../controllers/recruitmentController')
  const rec = await import('../helpers/recruitment')
  const { FEATURE_CATALOG, FEATURES } = await import('../helpers/features')
  const { seatsUsed } = await import('../helpers/plans')

  const app = express()
  app.use('/api/public/applications', recruitmentPublicRoutes)
  app.use(express.json({ limit: '2mb' }))
  app.use('/api/applications', ownerRoutes)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>(r => server.once('listening', r))
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`

  // ── Companies: A and B have the feature, C does not ──
  let userId = 5000
  async function company(label: string, feature: boolean, displayName: string) {
    const ws = await db.workspace.create({ data: { name: `${label} workspace` } })
    const c = await db.company.create({ data: { legalName: `${label} (Private) Limited`, displayName, registrationNumber: `PV-${label}`, prefix: label.toUpperCase().slice(0, 6), workspaceId: ws.id } })
    await db.workspace.update({ where: { id: ws.id }, data: { companyId: c.id } })
    const d = await db.director.create({ data: { workspaceId: ws.id, companyId: c.id, name: `${label} Chairman`, phone: `07700${userId}`, password: 'not-a-login-hash', isChairman: true } })
    if (feature) await db.companyFeature.create({ data: { companyId: c.id, featureKey: FEATURES.RECRUITMENT_APPLICATIONS } })
    const syswiseUserId = ++userId
    await db.migrationRoleContact.create({ data: { actorType: 'director', actorId: d.id, workspaceId: ws.id, country: 'LK', phoneE164: `+94799${String(syswiseUserId).padStart(6, '0')}`, syswiseUserId } })
    const token = jwt.sign({ actorId: d.id, actorType: 'director', workspaceId: ws.id, authenticationMethod: 'syswise', syswiseUserId, assignmentVersion: 1 }, process.env.JWT_SECRET!)
    return { ws, c, d, token }
  }
  const A = await company('Alpha', true, 'Sample Youth Services')
  const B = await company('Bravo', true, 'Bravo Sample Co')
  const C = await company('Charlie', false, 'Charlie Sample Co')

  let ipCounter = 1
  const freshIp = () => `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`
  async function call(token: string | null, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await fetch(base + route, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    })
    const type = r.headers.get('content-type') || ''
    const data: any = type.includes('json') ? await r.json() : type.includes('csv') ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer()) : Buffer.from(await r.arrayBuffer())
    return { status: r.status, data, headers: r.headers }
  }
  const upload = (token: string, questionId: string, bytes: Buffer, name = 'file.pdf', ip = freshIp()) =>
    call(null, 'POST', `/public/applications/${token}/files?q=${questionId}&name=${encodeURIComponent(name)}`, bytes, { 'Content-Type': 'application/octet-stream', 'X-Forwarded-For': ip })
  const submit = (token: string, answers: unknown, extra: Record<string, unknown> = {}, ip = freshIp()) =>
    call(null, 'POST', `/public/applications/${token}/submit`, { answers, ...extra }, { 'X-Forwarded-For': ip })

  let passed = 0
  const failures: string[] = []
  const test = async (name: string, run: () => Promise<void>) => {
    try { await run(); console.log('PASS ' + name); passed++ } catch (e) { console.log('FAIL ' + name); console.error(e); failures.push(name) }
  }

  // ── Helpers to build a full, valid answer set for the template ──
  type Q = { id: string; type: string; required?: boolean; options?: Array<{ id: string; label: string; endMessage?: string }>; maxFiles?: number; label: string }
  const questionsOf = (schema: any): Q[] => schema.sections.flatMap((s: any) => s.questions)
  async function validAnswers(publicToken: string, schema: any, nic: string, overrides: Record<string, unknown> = {}) {
    const answers: Record<string, unknown> = {}
    for (const q of questionsOf(schema)) {
      if (!q.required) continue
      switch (q.type) {
        case 'choice': answers[q.id] = (q.options!.find(o => !o.endMessage && o.label === 'Yes') || q.options!.find(o => !o.endMessage))!.id; break
        case 'dropdown': answers[q.id] = q.options![0].id; break
        case 'checkboxes': answers[q.id] = [q.options![0].id, q.options![2].id]; break
        case 'lk_nic': answers[q.id] = nic; break
        case 'date': answers[q.id] = '1996-04-12'; break
        case 'email': answers[q.id] = 'sample.applicant@example.test'; break
        case 'lk_mobile': answers[q.id] = '0771234567'; break
        case 'number': answers[q.id] = '2019'; break
        case 'consent': answers[q.id] = true; break
        case 'file': {
          const up = await upload(publicToken, q.id, PDF, 'cv.pdf')
          assert.equal(up.status, 201, JSON.stringify(up.data))
          answers[q.id] = [{ id: up.data.id, secret: up.data.secret }]
          break
        }
        default: answers[q.id] = q.label.includes('name') ? 'Sample Applicant Perera' : 'Sample answer'
      }
    }
    return { ...answers, ...overrides }
  }

  // ═══ Feature switch ═══
  await test('feature is in the catalog with its plain name', async () => {
    const entry = FEATURE_CATALOG.find(f => f.key === 'recruitment_applications')
    assert.ok(entry)
    assert.equal(entry!.name, 'Applications (recruitment forms)')
  })
  await test('company without the feature: owner API refused', async () => {
    assert.equal((await call(C.token, 'GET', '/applications')).status, 403)
    assert.equal((await call(C.token, 'POST', '/applications', { templateKey: 'freelancer_lk' })).status, 403)
    assert.equal(await db.recruitmentForm.count({ where: { workspaceId: C.ws.id } }), 0)
  })
  await test('no token: owner API refused', async () => {
    assert.equal((await call(null, 'GET', '/applications')).status, 401)
  })

  // ═══ Template ═══
  let formA: any
  await test('template creation fills the company display name', async () => {
    const r = await call(A.token, 'POST', '/applications', { templateKey: 'freelancer_lk' })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    formA = (await call(A.token, 'GET', `/applications/${r.data.id}`)).data
    assert.equal(formA.title, 'Freelancer Registration – Sample Youth Services')
    assert.equal(formA.schema.sections.length, 10)
    const qs = questionsOf(formA.schema)
    assert.ok(qs.some(q => q.type === 'consent' && q.label.startsWith('I consent to Sample Youth Services collecting')))
    assert.ok(!JSON.stringify(formA.schema).includes('[Company Name]'))
    const nic = qs.find(q => q.type === 'lk_nic') as any
    assert.ok(nic.unique && nic.sensitive)
    const eligibility = formA.schema.sections[0].questions
    assert.equal(eligibility.length, 4)
    for (const q of eligibility) assert.ok(q.options.find((o: any) => o.label === 'No').endMessage.startsWith('Thank you for your interest'))
    // Every section, question and option has an id, all different.
    const ids = [...formA.schema.sections.map((s: any) => s.id), ...qs.map(q => q.id)]
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(qs.every(q => /^[A-Za-z0-9_-]+$/.test(q.id)))
  })

  // ═══ Public link token ═══
  // Changed 2026-12-20 at Dasun's request (long links looked like spam): 8-char short codes
  // replace the 256-bit token for new links; old 43-char links keep working.
  await test('public link code is 8 easy-to-read characters, random and unique', async () => {
    assert.match(formA.publicToken, /^[2-9A-HJKMNP-Z]{8}$/)
    const many = new Set(Array.from({ length: 2000 }, () => rec.newPublicToken()))
    assert.equal(many.size, 2000)
    for (const t of many) { assert.match(t, rec.PUBLIC_TOKEN_PATTERN); assert.match(t, /^[2-9A-HJKMNP-Z]{8}$/) }
    // Rough randomness check: all 31 characters show up across 2000 codes.
    const chars = new Set([...Array.from(many).join('')])
    assert.equal(chars.size, 31)
    // Old long tokens still match; ambiguous characters never appear.
    assert.match('a'.repeat(43), rec.PUBLIC_TOKEN_PATTERN)
    assert.ok(![...Array.from(many).join('')].some(c => '01ILO'.includes(c)))
  })

  await test('link carries the company name (decorative), legal suffixes dropped', async () => {
    assert.equal(rec.companySlug('Sri Lanka Youth Services Private Limited'), 'sri-lanka-youth-services')
    assert.equal(rec.companySlug('Acme (Pvt) Ltd'), 'acme')
    assert.equal(rec.companySlug('Silva & Sons PLC'), 'silva-and-sons')
    assert.equal(rec.companySlug('ශ්‍රී ලංකා'), '')
    assert.ok(rec.companySlug('A very long company name that goes on and on and on forever Ltd').length <= 40)
  })

  await test('a short code works typed in lower case', async () => {
    const r = await call(null, 'GET', `/public/applications/${formA.publicToken.toLowerCase()}`)
    assert.equal(r.status, 200)
  })
  await test('public form: shows company and questions, hides owner-only hints', async () => {
    const r = await call(null, 'GET', `/public/applications/${formA.publicToken}`)
    assert.equal(r.status, 200)
    assert.equal(r.data.company.name, 'Sample Youth Services')
    assert.equal(r.data.schema.sections.length, 10)
    assert.ok(!JSON.stringify(r.data).includes('listRole'))
    assert.ok(!JSON.stringify(r.data).includes('workspaceId'))
  })
  await test('unknown, malformed token: same 404', async () => {
    const a = await call(null, 'GET', `/public/applications/${rec.newPublicToken()}`)
    const b = await call(null, 'GET', `/public/applications/not-a-token`)
    assert.equal(a.status, 404); assert.equal(b.status, 404)
    assert.deepEqual(a.data, b.data)
    assert.equal((await submit(rec.newPublicToken(), {})).status, 404)
    assert.equal((await upload(rec.newPublicToken(), 'q', PDF)).status, 404)
  })

  // ═══ Server-side validation ═══
  const qs = () => questionsOf(formA.schema)
  const qOf = (type: string, n = 0) => qs().filter(q => q.type === type)[n]
  await test('server re-validates: required, NIC, mobile, email, options, checkboxes, consent, date, number', async () => {
    const valid = await validAnswers(formA.publicToken, formA.schema, '199612345678')
    const nic = qOf('lk_nic').id, mobile = qOf('lk_mobile').id, email = qOf('email').id, date = qOf('date').id
    const dropdown = qOf('dropdown').id, checkboxes = qs().find(q => q.type === 'checkboxes' && q.required)!.id
    const consent = qOf('consent').id, number = qOf('number').id
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['missing required', { [nic]: '' }, nic],
      ['NIC pattern', { [nic]: '12345' }, nic],
      ['NIC letters', { [nic]: '19961234567A' }, nic],
      ['mobile pattern', { [mobile]: '0112345678' }, mobile],
      ['email', { [email]: 'not-an-email' }, email],
      ['date', { [date]: '1996-02-31' }, date],
      ['unknown option id', { [dropdown]: 'no_such_option' }, dropdown],
      ['checkbox option id', { [checkboxes]: ['javascript', 'evil'] }, checkboxes],
      ['checkbox not a list', { [checkboxes]: 'javascript' }, checkboxes],
      ['consent not ticked', { [consent]: false }, consent],
      ['consent as text', { [consent]: 'yes' }, consent],
      ['number range', { [number]: '1800' }, number],
      ['number text', { [number]: 'twenty' }, number],
    ]
    for (const [label, override, qid] of cases) {
      const r = await submit(formA.publicToken, { ...valid, ...override })
      assert.equal(r.status, 400, label)
      assert.ok(r.data.errors[qid], `${label}: error for ${qid} (${JSON.stringify(r.data.errors)})`)
    }
    assert.equal(await db.recruitmentResponse.count(), 0)
  })
  await test('owner custom pattern is enforced by the server', async () => {
    const r = await call(A.token, 'POST', '/applications', { title: 'Pattern test', schema: { sections: [{ title: 'One', questions: [
      { id: 'code', type: 'short', label: 'Staff code', required: true, pattern: '^SC-[0-9]{4}$', patternMessage: 'Use SC-1234' },
    ] }] } })
    assert.equal(r.status, 201)
    const f = (await call(A.token, 'GET', `/applications/${r.data.id}`)).data
    const bad = await submit(f.publicToken, { code: 'SC-12' })
    assert.equal(bad.status, 400); assert.equal(bad.data.errors.code, 'Use SC-1234')
    assert.equal((await submit(f.publicToken, { code: 'SC-1234' })).status, 201)
  })
  await test('builder rejects dangerous or invalid patterns and unknown types', async () => {
    const bad = (q: any) => call(A.token, 'POST', '/applications', { title: 'x', schema: { sections: [{ title: 's', questions: [q] }] } })
    assert.equal((await bad({ type: 'short', label: 'x', pattern: '(a+)+$' })).status, 400)
    assert.equal((await bad({ type: 'short', label: 'x', pattern: '([a-z' })).status, 400)
    assert.equal((await bad({ type: 'html', label: 'x' })).status, 400)
    assert.equal((await bad({ type: 'choice', label: 'x', options: [] })).status, 400)
    assert.throws(() => rec.sanitizeSchema({ sections: [] }))
  })

  // ═══ Eligibility stop ═══
  await test('eligibility "No" ends the form and stores nothing', async () => {
    const counts = async () => [await db.recruitmentResponse.count(), await db.recruitmentUniqueValue.count(),
      await db.recruitmentResponseEvent.count(), await db.recruitmentFile.count({ where: { responseId: { not: null } } })]
    const before = await counts()
    const valid = await validAnswers(formA.publicToken, formA.schema, '199612345671')
    for (const q1 of formA.schema.sections[0].questions) {
      const r = await submit(formA.publicToken, { ...valid, [q1.id]: q1.options.find((o: any) => o.label === 'No').id })
      assert.equal(r.status, 200)
      assert.equal(r.data.stopped, true)
      assert.ok(r.data.message.includes('individual Sri Lankan freelancers'))
      assert.ok(!r.data.reference)
    }
    // Also when only Section 1 was sent (the browser stops there).
    const q1 = formA.schema.sections[0].questions[0]
    assert.equal((await submit(formA.publicToken, { [q1.id]: q1.options.find((o: any) => o.label === 'No').id })).data.stopped, true)
    assert.deepEqual(await counts(), before, 'no response, NIC key, event or attached file was stored')
  })

  // ═══ A full submission ═══
  let firstRef = ''
  await test('valid submission is stored with a reference and list columns', async () => {
    const valid = await validAnswers(formA.publicToken, formA.schema, '961234567V')
    const r = await submit(formA.publicToken, valid)
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.match(r.data.reference, /^APP-[2-9A-HJ-NP-Z]{6}$/)
    firstRef = r.data.reference
    const row = await db.recruitmentResponse.findUniqueOrThrow({ where: { reference: firstRef }, include: { files: true, events: true } })
    assert.equal(row.status, 'SUBMITTED')
    assert.equal(row.name, 'Sample Applicant Perera')
    assert.equal(row.phone, '0771234567')
    assert.equal(row.email, 'sample.applicant@example.test')
    assert.equal(row.listExtra, 'Ampara · Backend developer')
    assert.equal(row.files.length, 2) // CV + NIC copy (certificates are optional)
    assert.ok(row.ipHash && !row.ipHash.includes('10.20.'))
    assert.equal(row.events[0].kind, 'SUBMITTED')
    assert.deepEqual((row.schemaSnapshot as any).sections.length, 10)
  })

  // ═══ One per NIC ═══
  await test('one application per NIC per form (old and new NIC formats match)', async () => {
    // 961234567V (old) is 199612304567 in the 12-digit format.
    const again = await submit(formA.publicToken, await validAnswers(formA.publicToken, formA.schema, '199612304567'))
    assert.equal(again.status, 409)
    assert.equal(again.data.error, 'An application with this NIC number has already been received.')
    const lower = await submit(formA.publicToken, await validAnswers(formA.publicToken, formA.schema, '961234567v'))
    assert.equal(lower.status, 409)
    // The same NIC in another form of the same company is accepted (nothing leaks across forms).
    const other = await call(A.token, 'POST', '/applications', { templateKey: 'freelancer_lk' })
    const formA2 = (await call(A.token, 'GET', `/applications/${other.data.id}`)).data
    assert.equal((await submit(formA2.publicToken, await validAnswers(formA2.publicToken, formA2.schema, '961234567V'))).status, 201)
    // The stored key is a keyed hash, never the NIC.
    const keys = await db.recruitmentUniqueValue.findMany()
    assert.ok(keys.every(k => /^[0-9a-f]{64}$/.test(k.keyHash) && !k.keyHash.includes('961234567')))
    assert.notEqual(keys[0].keyHash, keys[1].keyHash)
  })

  // ═══ Files ═══
  const cvQ = () => qs().find(q => q.type === 'file' && q.label === 'Upload CV')!
  const nicCopyQ = () => qs().find(q => q.type === 'file' && q.label.startsWith('Upload a copy of your NIC'))!
  await test('magic bytes: renamed .exe, HTML and SVG refused; PDF/JPEG/PNG/WebP accepted', async () => {
    for (const [bytes, name] of [[EXE, 'cv.pdf'], [HTML, 'cv.pdf'], [SVG, 'photo.png'], [Buffer.from('plain text'), 'a.pdf']] as Array<[Buffer, string]>) {
      const r = await upload(formA.publicToken, nicCopyQ().id, bytes, name)
      assert.equal(r.status, 415, name)
    }
    for (const [bytes, mime] of [[PDF, 'application/pdf'], [JPG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp']] as Array<[Buffer, string]>) {
      const r = await upload(formA.publicToken, nicCopyQ().id, bytes, 'evil.html')
      assert.equal(r.status, 201)
      assert.equal(r.data.mime, mime)
      assert.ok(!r.data.name.endsWith('.html'), 'stored name takes the real type')
    }
    // The CV question takes PDF only.
    assert.equal((await upload(formA.publicToken, cvQ().id, PNG, 'cv.png')).status, 415)
    // Not a file question.
    assert.equal((await upload(formA.publicToken, qOf('lk_nic').id, PDF)).status, 400)
  })
  await test('size limits: over 10 MB and over the question limit refused', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024 + 10)])
    assert.equal((await upload(formA.publicToken, cvQ().id, big)).status, 413)
    const r = await call(A.token, 'POST', '/applications', { title: 'Small files', schema: { sections: [{ title: 'One', questions: [
      { id: 'doc', type: 'file', label: 'Document', maxFiles: 1, maxMb: 1, accept: ['pdf'] },
    ] }] } })
    const f = (await call(A.token, 'GET', `/applications/${r.data.id}`)).data
    assert.equal((await upload(f.publicToken, 'doc', Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]))).status, 413)
    assert.equal((await upload(f.publicToken, 'doc', PDF)).status, 201)
  })
  await test('file count per question is enforced at submit', async () => {
    const valid = await validAnswers(formA.publicToken, formA.schema, '200012345678')
    const extra = await upload(formA.publicToken, cvQ().id, PDF)
    const r = await submit(formA.publicToken, { ...valid, [cvQ().id]: [...(valid[cvQ().id] as any[]), { id: extra.data.id, secret: extra.data.secret }] })
    assert.equal(r.status, 400)
    assert.ok(r.data.errors[cvQ().id])
  })
  await test('total upload cap per submission', async () => {
    const saved = rec.LIMITS.submissionBytes
    ;(rec.LIMITS as any).submissionBytes = 4000
    try {
      const valid = await validAnswers(formA.publicToken, formA.schema, '200112345678')
      const r = await submit(formA.publicToken, valid)
      assert.equal(r.status, 413)
    } finally { (rec.LIMITS as any).submissionBytes = saved }
  })
  await test('upload secret: wrong secret, another form, reuse by a second submission all refused', async () => {
    const valid = await validAnswers(formA.publicToken, formA.schema, '200212345678')
    const cv = (valid[cvQ().id] as any[])[0]
    const wrong = await submit(formA.publicToken, { ...valid, [cvQ().id]: [{ id: cv.id, secret: 'x'.repeat(32) }] })
    assert.equal(wrong.status, 400)
    assert.ok(wrong.data.errors[cvQ().id])
    // A file uploaded for a different question can't be moved.
    const nicCopy = (valid[nicCopyQ().id] as any[])[0]
    assert.equal((await submit(formA.publicToken, { ...valid, [cvQ().id]: [nicCopy] })).status, 400)
    // Used once...
    assert.equal((await submit(formA.publicToken, valid)).status, 201)
    // ...never again, even with the right secret.
    const second = await validAnswers(formA.publicToken, formA.schema, '200312345678', { [cvQ().id]: [cv] })
    const reuse = await submit(formA.publicToken, second)
    assert.equal(reuse.status, 400)
    // B's form can't take A's upload.
    const formB = await call(B.token, 'POST', '/applications', { templateKey: 'freelancer_lk' })
    const fB = (await call(B.token, 'GET', `/applications/${formB.data.id}`)).data
    const fresh = await upload(formA.publicToken, cvQ().id, PDF)
    const bValid = await validAnswers(fB.publicToken, fB.schema, '200412345678')
    const bCv = questionsOf(fB.schema).find(q => q.label === 'Upload CV')!.id
    assert.equal((await submit(fB.publicToken, { ...bValid, [bCv]: [{ id: fresh.data.id, secret: fresh.data.secret }] })).status, 400)
  })
  await test('pending uploads expire after 24 hours', async () => {
    const valid = await validAnswers(formA.publicToken, formA.schema, '200512345678')
    const cv = (valid[cvQ().id] as any[])[0]
    await db.recruitmentFile.update({ where: { id: cv.id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } })
    const r = await submit(formA.publicToken, valid)
    assert.equal(r.status, 400)
    const result = await ctl.cleanupRecruitment()
    assert.ok(result.pendingFiles >= 1)
    assert.equal(await db.recruitmentFile.count({ where: { id: cv.id } }), 0)
    // Attached files are never touched by the clean-up.
    assert.ok(await db.recruitmentFile.count({ where: { responseId: { not: null } } }) >= 2)
  })

  // ═══ Abuse ═══
  await test('honeypot: a filled hidden field looks accepted but stores nothing', async () => {
    const before = await db.recruitmentResponse.count()
    const valid = await validAnswers(formA.publicToken, formA.schema, '200612345678')
    const r = await submit(formA.publicToken, valid, { website: 'http://spam.example' })
    assert.equal(r.status, 201)
    assert.match(r.data.reference, /^APP-/)
    assert.equal(await db.recruitmentResponse.count(), before)
    assert.equal(await db.recruitmentResponse.count({ where: { reference: r.data.reference } }), 0)
  })
  await test('throttle per IP for submits and uploads', async () => {
    const ip = '10.99.0.1'
    let last = 0
    for (let i = 0; i < ctl.PUBLIC_LIMITS.submitsPer10Min + 1; i++) last = (await submit(formA.publicToken, {}, {}, ip)).status
    assert.equal(last, 429)
    // Another IP is not affected.
    assert.equal((await submit(formA.publicToken, {}, {}, '10.99.0.2')).status, 400)
    const upIp = '10.99.0.3'
    for (let i = 0; i < ctl.PUBLIC_LIMITS.uploadsPer10Min + 1; i++) last = (await upload(formA.publicToken, cvQ().id, EXE, 'x.pdf', upIp)).status
    assert.equal(last, 429)
  })
  await test('submit body over 256 KB refused', async () => {
    const r = await submit(formA.publicToken, { x: 'a'.repeat(300 * 1024) })
    assert.equal(r.status, 413)
  })

  // ═══ Owner pages: list, counts, status, history ═══
  let responses: any
  await test('list: counts, new badge, masked NIC, search', async () => {
    const list = await call(A.token, 'GET', '/applications')
    const card = list.data.forms.find((f: any) => f.id === formA.id)
    assert.equal(card.counts.total, 2)
    assert.equal(card.counts.SUBMITTED, 2)
    assert.equal(card.newCount, 2)
    responses = await call(A.token, 'GET', `/applications/${formA.id}/responses`)
    assert.equal(responses.data.total, 2)
    assert.ok(responses.data.items.every((r: any) => /^•+\d{3}$|^•+\d{2}[VX]$/.test(r.nicMasked) && !String(r.nicMasked).includes('9612')))
    assert.ok(!JSON.stringify(responses.data).includes('1996-04-12'), 'date of birth not in list')
    assert.ok(!JSON.stringify(responses.data).includes('961234567V'), 'NIC not in list')
    // Opening the application clears the badge for this viewer.
    await call(A.token, 'GET', `/applications/${formA.id}`)
    const after = (await call(A.token, 'GET', '/applications')).data.forms.find((f: any) => f.id === formA.id)
    assert.equal(after.newCount, 0)
    // Search: name, reference, exact NIC (through its keyed hash).
    assert.equal((await call(A.token, 'GET', `/applications/${formA.id}/responses?q=${firstRef}`)).data.total, 1)
    assert.equal((await call(A.token, 'GET', `/applications/${formA.id}/responses?q=Perera`)).data.total, 2)
    assert.equal((await call(A.token, 'GET', `/applications/${formA.id}/responses?q=199612304567`)).data.items[0].reference, firstRef)
    assert.equal((await call(A.token, 'GET', `/applications/${formA.id}/responses?q=Nobody`)).data.total, 0)
  })
  await test('status changes update the counts and record history + audit', async () => {
    const [one, two] = responses.data.items
    let r = await call(A.token, 'POST', `/applications/${formA.id}/responses/status`, { ids: [one.id], status: 'NEXT_STAGE', note: 'Good portfolio' })
    assert.equal(r.status, 200); assert.equal(r.data.changed, 1)
    assert.equal(r.data.counts.NEXT_STAGE, 1); assert.equal(r.data.counts.SUBMITTED, 1)
    r = await call(A.token, 'POST', `/applications/${formA.id}/responses/status`, { ids: [one.id, two.id], status: 'SELECTED' })
    assert.equal(r.data.changed, 2); assert.equal(r.data.counts.SELECTED, 2); assert.equal(r.data.counts.total, 2)
    r = await call(A.token, 'POST', `/applications/${formA.id}/responses/status`, { ids: [two.id], status: 'SELECTED' })
    assert.equal(r.data.changed, 0, 'same status is not a change')
    r = await call(A.token, 'POST', `/applications/${formA.id}/responses/status`, { ids: [two.id], status: 'REJECTED' })
    assert.equal(r.data.counts.REJECTED, 1)
    assert.equal((await call(A.token, 'POST', `/applications/${formA.id}/responses/status`, { ids: [two.id], status: 'HIRED' })).status, 400)
    const filtered = await call(A.token, 'GET', `/applications/${formA.id}/responses?status=REJECTED`)
    assert.equal(filtered.data.total, 1)
    const detail = await call(A.token, 'GET', `/applications/${formA.id}/responses/${one.id}`)
    const kinds = detail.data.events.map((e: any) => `${e.kind}:${e.fromStatus || ''}>${e.toStatus || ''}`)
    assert.deepEqual(kinds, ['SUBMITTED:>SUBMITTED', 'STATUS_CHANGED:SUBMITTED>NEXT_STAGE', 'STATUS_CHANGED:NEXT_STAGE>SELECTED'])
    assert.equal(detail.data.events[1].note, 'Good portfolio')
    assert.equal(detail.data.events[1].actorName, 'Alpha Chairman')
    assert.equal(await db.auditLog.count({ where: { workspaceId: A.ws.id, event: 'RECRUITMENT_STATUS_CHANGED' } }), 3)
  })
  await test('file view/download: authenticated, safe headers, logged', async () => {
    const one = responses.data.items[0]
    const detail = await call(A.token, 'GET', `/applications/${formA.id}/responses/${one.id}`)
    const file = detail.data.files[0]
    const dl = await call(A.token, 'GET', `/applications/${formA.id}/responses/${one.id}/files/${file.id}`)
    assert.equal(dl.status, 200)
    assert.ok(Buffer.isBuffer(dl.data) && dl.data.subarray(0, 5).toString() === '%PDF-')
    assert.match(dl.headers.get('content-disposition')!, /^attachment;/)
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff')
    const view = await call(A.token, 'GET', `/applications/${formA.id}/responses/${one.id}/files/${file.id}?mode=view`)
    assert.match(view.headers.get('content-disposition')!, /^inline;/)
    assert.equal(view.headers.get('content-type'), 'application/pdf')
    assert.equal((await call(null, 'GET', `/applications/${formA.id}/responses/${one.id}/files/${file.id}`)).status, 401)
    const events = await db.recruitmentResponseEvent.findMany({ where: { responseId: one.id, kind: { in: ['FILE_DOWNLOADED', 'FILE_VIEWED'] } } })
    assert.equal(events.length, 2)
    assert.equal(await db.auditLog.count({ where: { workspaceId: A.ws.id, event: { in: ['RECRUITMENT_FILE_DOWNLOADED', 'RECRUITMENT_FILE_VIEWED'] } } }), 2)
  })

  // ═══ Company isolation ═══
  await test('company B can never read or change company A’s forms, submissions, files or export', async () => {
    const one = responses.data.items[0]
    const fileId = (await db.recruitmentFile.findFirstOrThrow({ where: { responseId: one.id } })).id
    const routes: Array<[string, string, unknown?]> = [
      ['GET', `/applications/${formA.id}`],
      ['PUT', `/applications/${formA.id}`, { title: 'Hijack', schema: formA.schema }],
      ['DELETE', `/applications/${formA.id}`, { confirmTitle: formA.title }],
      ['POST', `/applications/${formA.id}/regenerate-link`],
      ['GET', `/applications/${formA.id}/responses`],
      ['GET', `/applications/${formA.id}/responses/${one.id}`],
      ['POST', `/applications/${formA.id}/responses/status`, { ids: [one.id], status: 'REJECTED' }],
      ['GET', `/applications/${formA.id}/responses/${one.id}/files/${fileId}`],
      ['GET', `/applications/${formA.id}/export`],
    ]
    for (const [method, route, body] of routes) {
      const r = await call(B.token, method, route, body)
      assert.equal(r.status, 404, `${method} ${route}`)
      assert.ok(!JSON.stringify(r.data).includes('Perera'))
    }
    // B's list doesn't show A's forms.
    const list = await call(B.token, 'GET', '/applications')
    assert.ok(list.data.forms.every((f: any) => f.id !== formA.id))
    // B's own form id with A's response id: not found either.
    const bForm = list.data.forms[0]
    assert.equal((await call(B.token, 'GET', `/applications/${bForm.id}/responses/${one.id}`)).status, 404)
    assert.equal((await call(B.token, 'GET', `/applications/${bForm.id}/responses/${one.id}/files/${fileId}`)).status, 404)
    assert.equal((await call(B.token, 'POST', `/applications/${bForm.id}/responses/status`, { ids: [one.id], status: 'REJECTED' })).status, 404)
    const unchanged = await db.recruitmentResponse.findUniqueOrThrow({ where: { id: one.id } })
    assert.equal(unchanged.status, 'SELECTED')
    assert.equal((await db.recruitmentForm.findUniqueOrThrow({ where: { id: formA.id } })).title, formA.title)
  })

  // ═══ Export ═══
  await test('CSV export: BOM, formula-safe cells, files as names, logged', async () => {
    // An applicant typing a formula and HTML into free-text answers.
    const valid = await validAnswers(formA.publicToken, formA.schema, '200712345678')
    const portfolio = qs().find(q => q.label.startsWith('Portfolio'))!.id
    const project = qs().find(q => q.label.startsWith('Best project 1'))!.id
    const r = await submit(formA.publicToken, { ...valid, [portfolio]: '=HYPERLINK("http://evil.example","click")', [project]: '<img src=x onerror=alert(1)> "quoted", @SUM(1)' })
    assert.equal(r.status, 201)
    const csv = await call(A.token, 'GET', `/applications/${formA.id}/export`)
    assert.equal(csv.status, 200)
    assert.match(csv.headers.get('content-disposition')!, /^attachment;/)
    assert.ok(csv.data.startsWith('﻿"Reference"'))
    assert.ok(csv.data.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`))
    assert.ok(csv.data.includes(`"<img src=x onerror=alert(1)> ""quoted"", @SUM(1)"`))
    assert.ok(csv.data.includes('cv.pdf'))
    assert.equal(csv.data.trim().split('\r\n').length, 4) // header + 3 rows
    assert.equal(await db.recruitmentResponseEvent.count({ where: { formId: formA.id, kind: 'EXPORTED' } }), 1)
    assert.equal(await db.auditLog.count({ where: { workspaceId: A.ws.id, event: 'RECRUITMENT_EXPORTED' } }), 1)
    // The answer is stored exactly as typed (rendering is always as text).
    const stored = await db.recruitmentResponse.findUniqueOrThrow({ where: { reference: r.data.reference } })
    assert.equal((stored.answers as any)[project], '<img src=x onerror=alert(1)> "quoted", @SUM(1)')
  })
  await test('csvCell unit cases', async () => {
    assert.equal(rec.csvCell('=1+1'), `"'=1+1"`)
    assert.equal(rec.csvCell('+94771234567'), `"'+94771234567"`)
    assert.equal(rec.csvCell('-5'), `"'-5"`)
    assert.equal(rec.csvCell('@cmd'), `"'@cmd"`)
    assert.equal(rec.csvCell('\tx'), `"'\tx"`)
    assert.equal(rec.csvCell('a "b"'), `"a ""b"""`)
    assert.equal(rec.csvCell('line1\nline2'), `"line1\nline2"`)
    assert.equal(rec.csvCell(null), '""')
  })

  // ═══ Editing keeps old answers ═══
  await test('editing an application keeps old submissions readable (snapshot) and in the export', async () => {
    const portfolio = qs().find(q => q.label.startsWith('Portfolio'))!.id
    const schema = JSON.parse(JSON.stringify(formA.schema))
    for (const s of schema.sections) s.questions = s.questions.filter((q: any) => q.id !== portfolio)
    const r = await call(A.token, 'PUT', `/applications/${formA.id}`, { title: formA.title, description: formA.description, closingMessage: 'Thanks!', schema })
    assert.equal(r.status, 200)
    const one = responses.data.items[0]
    const detail = await call(A.token, 'GET', `/applications/${formA.id}/responses/${one.id}`)
    assert.ok(questionsOf(detail.data.schema).some(q => q.id === portfolio), 'snapshot still has the removed question')
    assert.ok(detail.data.answers[portfolio])
    const csv = await call(A.token, 'GET', `/applications/${formA.id}/export`)
    assert.ok(csv.data.includes('Portfolio / GitHub / Behance link (removed)'))
    formA = (await call(A.token, 'GET', `/applications/${formA.id}`)).data
    assert.equal(formA.closingMessage, 'Thanks!')
  })

  // ═══ Link regeneration, suspension, feature off, delete ═══
  await test('regenerated link: old token 404, new one works', async () => {
    const old = formA.publicToken
    const r = await call(A.token, 'POST', `/applications/${formA.id}/regenerate-link`)
    assert.equal(r.status, 200)
    assert.notEqual(r.data.publicToken, old)
    assert.equal((await call(null, 'GET', `/public/applications/${old}`)).status, 404)
    assert.equal((await call(null, 'GET', `/public/applications/${r.data.publicToken}`)).status, 200)
    formA.publicToken = r.data.publicToken
    assert.equal(await db.auditLog.count({ where: { workspaceId: A.ws.id, event: 'RECRUITMENT_LINK_REGENERATED' } }), 1)
  })
  await test('public link 404 when the feature is off or the company is not ACTIVE', async () => {
    await db.companyFeature.updateMany({ where: { companyId: A.c.id }, data: { enabled: false } })
    assert.equal((await call(null, 'GET', `/public/applications/${formA.publicToken}`)).status, 404)
    assert.equal((await submit(formA.publicToken, {})).status, 404)
    assert.equal((await upload(formA.publicToken, cvQ().id, PDF)).status, 404)
    assert.equal((await call(A.token, 'GET', '/applications')).status, 403)
    await db.companyFeature.updateMany({ where: { companyId: A.c.id }, data: { enabled: true } })
    await db.company.update({ where: { id: A.c.id }, data: { status: 'SUSPENDED' } })
    assert.equal((await call(null, 'GET', `/public/applications/${formA.publicToken}`)).status, 404)
    await db.company.update({ where: { id: A.c.id }, data: { status: 'ACTIVE' } })
    assert.equal((await call(null, 'GET', `/public/applications/${formA.publicToken}`)).status, 200)
  })
  await test('Support Access can read without clearing the owner’s badge', async () => {
    const admin = await db.director.create({ data: { name: 'Sample System Admin', phone: '0700000999', password: 'x', isSyswiseAdmin: true } })
    const session = await db.impersonationSession.create({ data: { adminId: admin.id, targetActorId: A.d.id, targetActorType: 'director', targetName: 'Alpha Chairman', workspaceId: A.ws.id, expiresAt: new Date(Date.now() + 10 * 60_000) } })
    const token = jwt.sign({ actorId: A.d.id, actorType: 'director', workspaceId: A.ws.id, impersonationSessionId: session.id, adminId: admin.id, adminName: 'Sample System Admin' }, process.env.JWT_SECRET!)
    const valid = await validAnswers(formA.publicToken, formA.schema, '200812345678')
    assert.equal((await submit(formA.publicToken, valid)).status, 201)
    const before = (await call(A.token, 'GET', '/applications?x=1')).data.forms.find((f: any) => f.id === formA.id).newCount
    assert.equal(before, 1)
    const r = await call(token, 'GET', `/applications/${formA.id}`)
    assert.equal(r.status, 200)
    const after = (await call(A.token, 'GET', '/applications')).data.forms.find((f: any) => f.id === formA.id).newCount
    assert.equal(after, 1)
  })
  await test('applicants are not team members: Free-plan seat count unchanged', async () => {
    const before = await seatsUsed(A.c.id)
    const valid = await validAnswers(formA.publicToken, formA.schema, '200912345678')
    assert.equal((await submit(formA.publicToken, valid)).status, 201)
    assert.equal(await seatsUsed(A.c.id), before)
    assert.equal(before, 1)
    assert.equal(await db.personnel.count({ where: { companyId: A.c.id } }), 0)
  })
  await test('delete: needs the exact title, link stops at once, data purged after 30 days', async () => {
    assert.equal((await call(A.token, 'DELETE', `/applications/${formA.id}`, { confirmTitle: 'wrong' })).status, 400)
    const r = await call(A.token, 'DELETE', `/applications/${formA.id}`, { confirmTitle: formA.title })
    assert.equal(r.status, 200)
    assert.equal((await call(null, 'GET', `/public/applications/${formA.publicToken}`)).status, 404)
    assert.equal((await call(A.token, 'GET', `/applications/${formA.id}`)).status, 404)
    const kept = await db.recruitmentResponse.count({ where: { formId: formA.id } })
    assert.ok(kept >= 3)
    await ctl.cleanupRecruitment()
    assert.equal(await db.recruitmentResponse.count({ where: { formId: formA.id } }), kept, 'kept within 30 days')
    await db.recruitmentForm.update({ where: { id: formA.id }, data: { deletedAt: new Date(Date.now() - 31 * 86400_000) } })
    const result = await ctl.cleanupRecruitment()
    assert.equal(result.purgedForms, 1)
    assert.equal(await db.recruitmentResponse.count({ where: { formId: formA.id } }), 0)
    assert.equal(await db.recruitmentFile.count({ where: { formId: formA.id } }), 0)
    assert.equal(await db.recruitmentResponseEvent.count({ where: { formId: formA.id } }), 0)
    assert.equal(await db.auditLog.count({ where: { workspaceId: A.ws.id, event: 'RECRUITMENT_FORM_DELETED' } }), 1)
  })
  await test('helpers: NIC normalising, masking', async () => {
    assert.equal(rec.normaliseNic('961234567v'), '199612304567')
    assert.equal(rec.normaliseNic(' 199612304567 '), '199612304567')
    assert.equal(rec.maskNic('199612304567'), '•••••••••567')
    assert.equal(rec.maskDate('1996-04-12'), '1996-••-••')
    assert.equal(rec.sniffMime(SVG), null)
  })

  server.close()
  await db.$disconnect()
  console.log(`\n${passed} recruitment tests passed, ${failures.length} failed`)
  if (failures.length) { console.log('Failed: ' + failures.join(' | ')); process.exit(1) }
}

main().then(() => process.exit(0), err => { console.error(err); process.exit(1) })
