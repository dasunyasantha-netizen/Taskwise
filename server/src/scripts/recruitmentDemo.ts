/**
 * REC1 local demo for screenshots and the Applications e2e test. LOCAL ONLY.
 *
 * Drops and re-creates the throwaway database `taskwise_recruitment_demo` on the local PostgreSQL
 * from server/.env (refuses any other host), seeds one sample company with the Applications feature,
 * a second sample company without it, a Freelancer Registration form and a few sample submissions
 * (made-up names and NIC numbers that only pass the pattern), then serves the API on
 * RECRUITMENT_DEMO_PORT (default 4300) without starting any background worker or message sender.
 *
 * Writes the director session to ../.cache/recruitment-demo.json so the e2e test can sign in.
 *   cd server && npx tsx src/scripts/recruitmentDemo.ts
 */
import 'dotenv/config'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import jwt from 'jsonwebtoken'

const SERVER = path.resolve(__dirname, '../..')
const original = new URL(process.env.DATABASE_URL!)
if (!['localhost', '127.0.0.1'].includes(original.hostname)) throw new Error('The demo only runs against local PostgreSQL')
const dbUrl = (name: string) => Object.assign(new URL(original), { pathname: `/${name}` }).toString()
const DB = 'taskwise_recruitment_demo'
process.env.DATABASE_URL = dbUrl(DB)
process.env.JWT_SECRET = 'local-recruitment-demo-only'
process.env.NODE_ENV = 'development'
const PORT = Number(process.env.RECRUITMENT_DEMO_PORT || 4300)

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')])

async function main() {
  const { PrismaClient } = await import('@prisma/client')
  const admin = new PrismaClient({ datasources: { db: { url: dbUrl('postgres') } } })
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}"`)
  await admin.$disconnect()
  execSync('npx prisma migrate deploy', { cwd: SERVER, env: { ...process.env, DATABASE_URL: dbUrl(DB) }, stdio: 'ignore' })

  const db = (await import('../prisma')).default
  const { FEATURES } = await import('../helpers/features')
  const authRoutes = (await import('../routes/authRoutes')).default
  const workspaceRoutes = (await import('../routes/workspaceRoutes')).default
  const projectRoutes = (await import('../routes/projectRoutes')).default
  const taskRoutes = (await import('../routes/taskRoutes')).default
  const notificationRoutes = (await import('../routes/notificationRoutes')).default
  const auditRoutes = (await import('../routes/auditRoutes')).default
  const noticeRoutes = (await import('../routes/noticeRoutes')).default
  const taskGroupRoutes = (await import('../routes/taskGroupRoutes')).default
  const projectCategoryRoutes = (await import('../routes/projectCategoryRoutes')).default
  const companyRequestRoutes = (await import('../routes/companyRequestRoutes')).default
  const { default: recruitmentRoutes, recruitmentPublicRoutes } = await import('../routes/recruitmentRoutes')

  const app = express()
  app.set('trust proxy', false)
  app.use('/api/public/applications', recruitmentPublicRoutes)
  app.use(express.json({ limit: '2mb' }))
  app.use('/api/auth', authRoutes)
  app.use('/api/workspace', workspaceRoutes)
  app.use('/api/projects', projectRoutes)
  app.use('/api/tasks', taskRoutes)
  app.use('/api/notifications', notificationRoutes)
  app.use('/api/audit', auditRoutes)
  app.use('/api/reports', auditRoutes)
  app.use('/api/notices', noticeRoutes)
  app.use('/api/task-groups', taskGroupRoutes)
  app.use('/api/project-categories', projectCategoryRoutes)
  app.use('/api/company', companyRequestRoutes)
  app.use('/api/applications', recruitmentRoutes)
  app.use('/api', (_req, res) => { res.json([]) })
  const server = app.listen(PORT, '127.0.0.1')
  await new Promise<void>(r => server.once('listening', r))
  const base = `http://127.0.0.1:${PORT}/api`

  let userId = 7000
  async function company(label: string, feature: boolean, displayName: string) {
    const ws = await db.workspace.create({ data: { name: `${displayName}` } })
    const c = await db.company.create({ data: { legalName: `${displayName} (Private) Limited`, displayName, registrationNumber: `PV-${label}`, prefix: label.toUpperCase().slice(0, 6), workspaceId: ws.id } })
    await db.workspace.update({ where: { id: ws.id }, data: { companyId: c.id } })
    const d = await db.director.create({ data: { workspaceId: ws.id, companyId: c.id, name: 'Sample Chairman', phone: `07700${userId}`, password: 'not-a-login-hash', isChairman: true } })
    if (feature) await db.companyFeature.create({ data: { companyId: c.id, featureKey: FEATURES.RECRUITMENT_APPLICATIONS } })
    const syswiseUserId = ++userId
    await db.migrationRoleContact.create({ data: { actorType: 'director', actorId: d.id, workspaceId: ws.id, country: 'LK', phoneE164: `+94799${String(syswiseUserId).padStart(6, '0')}`, syswiseUserId } })
    const token = jwt.sign({ actorId: d.id, actorType: 'director', workspaceId: ws.id, authenticationMethod: 'syswise', syswiseUserId, assignmentVersion: 1 }, process.env.JWT_SECRET!)
    return { ws, c, d, token }
  }
  const A = await company('Sample', true, 'Sample Youth Services')
  const B = await company('Other', false, 'Other Sample Company')

  let ip = 1
  async function call(token: string | null, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await fetch(base + route, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    })
    const data: any = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null
    if (!r.ok) throw new Error(`${method} ${route} -> ${r.status} ${JSON.stringify(data)}`)
    return data
  }
  const me = await call(A.token, 'GET', '/auth/me')

  const created = await call(A.token, 'POST', '/applications', { templateKey: 'freelancer_lk' })
  const form = await call(A.token, 'GET', `/applications/${created.id}`)
  const qs: any[] = form.schema.sections.flatMap((s: any) => s.questions)
  const byLabel = (start: string) => qs.find(q => q.label.startsWith(start))

  const people = [
    { name: 'Nimal Sample Perera', district: 'Colombo', role: 1, status: 'SUBMITTED' },
    { name: 'Kumari Sample Silva', district: 'Kandy', role: 2, status: 'SUBMITTED' },
    { name: 'Sample Rajan Kumar', district: 'Jaffna', role: 0, status: 'NEXT_STAGE' },
    { name: 'Ayesha Sample Fernando', district: 'Galle', role: 3, status: 'SELECTED' },
    { name: 'Sample Fathima Rizwan', district: 'Batticaloa', role: 4, status: 'REJECTED' },
    { name: 'Dinesh Sample Bandara', district: 'Kurunegala', role: 5, status: 'NEXT_STAGE' },
    { name: '<b>Sample</b> <img src=x onerror=alert(1)> Tester', district: 'Matara', role: 6, status: 'SUBMITTED' },
  ]
  for (const [i, p] of people.entries()) {
    const answers: Record<string, unknown> = {}
    for (const q of qs) {
      if (!q.required) continue
      switch (q.type) {
        case 'choice': answers[q.id] = (q.options.find((o: any) => !o.endMessage && o.label === 'Yes') || q.options.find((o: any) => !o.endMessage)).id; break
        case 'dropdown': answers[q.id] = (q.options.find((o: any) => o.label === p.district) || q.options[Math.min(p.role, q.options.length - 1)]).id; break
        case 'checkboxes': answers[q.id] = [q.options[i % q.options.length].id, q.options[(i + 2) % q.options.length].id]; break
        case 'lk_nic': answers[q.id] = `1995${String(101 + i * 17).padStart(3, '0')}0${String(4100 + i * 37).padStart(4, '0')}`; break
        case 'date': answers[q.id] = `199${i}-0${(i % 9) + 1}-1${i}`; break
        case 'email': answers[q.id] = `sample.applicant${i + 1}@example.test`; break
        case 'lk_mobile': answers[q.id] = `07712345${String(10 + i)}`; break
        case 'number': answers[q.id] = String(2015 + i); break
        case 'consent': answers[q.id] = true; break
        case 'file': {
          const up = await call(null, 'POST', `/public/applications/${form.publicToken}/files?q=${q.id}&name=${encodeURIComponent(`sample-cv-${i + 1}.pdf`)}`, PDF, { 'Content-Type': 'application/octet-stream', 'X-Forwarded-For': `10.9.0.${ip}` })
          answers[q.id] = [{ id: up.id, secret: up.secret }]
          break
        }
        default: answers[q.id] = 'Sample answer for the demo (made-up data).'
      }
    }
    answers[byLabel('Full name').id] = p.name
    const role = byLabel('Primary role'); answers[role.id] = role.options[p.role % role.options.length].id
    const res = await call(null, 'POST', `/public/applications/${form.publicToken}/submit`, { answers }, { 'X-Forwarded-For': `10.9.0.${ip++}` })
    if (p.status !== 'SUBMITTED') {
      const list = await call(A.token, 'GET', `/applications/${form.id}/responses?q=${encodeURIComponent(res.reference)}`)
      await call(A.token, 'POST', `/applications/${form.id}/responses/status`, { ids: [list.items[0].id], status: p.status, note: p.status === 'REJECTED' ? 'Sample note: portfolio not attached.' : '' })
    }
  }
  // A second, small form made from scratch so the list shows two cards.
  await call(A.token, 'POST', '/applications', {
    title: 'Volunteer interest (sample)', description: 'A short sample form.', closingMessage: 'Thank you. We will be in touch.',
    schema: { sections: [{ id: 's1', title: 'About you', description: '', questions: [
      { id: 'q1', type: 'short', label: 'Your name', required: true, listRole: 'name' },
      { id: 'q2', type: 'lk_mobile', label: 'Mobile number', required: true, listRole: 'phone' },
    ] }] },
  })

  const cache = path.resolve(SERVER, '../.cache')
  fs.mkdirSync(cache, { recursive: true })
  fs.writeFileSync(path.join(cache, 'recruitment-demo.json'), JSON.stringify({
    token: A.token, user: me, formId: form.id, publicToken: form.publicToken, otherToken: B.token,
  }, null, 2))
  console.log(`RECRUITMENT DEMO READY on ${base} (database ${DB}, sample data only)`)
}

main().catch(e => { console.error(e); process.exit(1) })
