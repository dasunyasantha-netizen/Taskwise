import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'

dotenv.config()

// Refuse to start on an unknown PICKITI_ENV, or a staging host while PICKITI_ENV is not
// staging (docs/STAGING_GATE.md). Runs before the routes load.
import { assertSafeEnvironment } from './helpers/pickitiEnv'
const CORS_ORIGINS = [
  'http://localhost:3500',
  'http://localhost:3100',
  'https://syswise.lk',
]
assertSafeEnvironment(process.env, { CORS_ORIGINS })

import authRoutes        from './routes/authRoutes'
import workspaceRoutes   from './routes/workspaceRoutes'
import projectRoutes     from './routes/projectRoutes'
import taskRoutes        from './routes/taskRoutes'
import notificationRoutes from './routes/notificationRoutes'
import auditRoutes       from './routes/auditRoutes'
import noticeRoutes      from './routes/noticeRoutes'
import taskGroupRoutes        from './routes/taskGroupRoutes'
import projectCategoryRoutes  from './routes/projectCategoryRoutes'
import companyRequestRoutes   from './routes/companyRequestRoutes'
import insuranceRoutes        from './routes/insuranceRoutes'
import adminRoutes            from './routes/adminRoutes'
import letterRoutes from './routes/letterRoutes'
import { startLetterWorker } from './helpers/letterWorker'
import ysoRoutes              from './routes/ysoRoutes'
import { retryPendingMigrationContacts } from './controllers/migrationContactController'
import testSandboxRoutes from './routes/testSandboxRoutes'
import syswiseRoutes from './routes/syswiseRoutes'
import accountsFeedRoutes from './routes/accountsFeedRoutes'
import { startTestSandboxWorker } from './helpers/testSandbox'
import recruitmentRoutes, { recruitmentPublicRoutes } from './routes/recruitmentRoutes'
import { cleanupRecruitment } from './controllers/recruitmentController'

const app  = express()
const PORT = process.env.PORT || 4300

app.use(cors({
  origin: CORS_ORIGINS,
  credentials: true,
}))

app.use('/api/letters', letterRoutes)
// Applications: public form (no sign-in). Own body limits, so before the global JSON parser.
app.use('/api/public/applications', recruitmentPublicRoutes)

// YSO certificate scans (up to 10 MB, sent base64) are forwarded to Google Drive
app.use('/api/yso/submissions', express.json({ limit: '15mb' }))
app.use(express.json({ limit: '2mb' }))  // allow avatar/logo base64 payloads up to ~1.5MB

// Routes
app.use('/api/auth',          authRoutes)
app.use('/api/workspace',     workspaceRoutes)
app.use('/api/projects',      projectRoutes)
app.use('/api/tasks',         taskRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/audit',         auditRoutes)
app.use('/api/reports',       auditRoutes)
app.use('/api/notices',       noticeRoutes)
app.use('/api/task-groups',        taskGroupRoutes)
app.use('/api/project-categories', projectCategoryRoutes)
app.use('/api/company',            companyRequestRoutes)
app.use('/api/insurance',          insuranceRoutes)
app.use('/api/admin',              adminRoutes)
app.use('/api/yso',                ysoRoutes)
app.use('/api/test-sandbox', testSandboxRoutes)
app.use('/api/syswise', syswiseRoutes)
app.use('/api/accounts-feed', accountsFeedRoutes) // the Accountants app (own key)
app.use('/api/applications', recruitmentRoutes)

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'taskwise-backend', timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
  console.log(`TaskWise backend running on port ${PORT}`)
  startLetterWorker()
  startTestSandboxWorker()
  // Applications: drop abandoned uploads (24 h) and purge applications deleted 30+ days ago.
  const recruitmentCleanup = () => cleanupRecruitment().catch(() => console.error('Recruitment clean-up failed'))
  recruitmentCleanup()
  setInterval(recruitmentCleanup, 60 * 60 * 1000).unref()
  if (process.env.SYSWISE_BASE_URL && process.env.SYSWISE_TASKWISE_SERVICE_KEY) {
    retryPendingMigrationContacts().catch(() => {})
    setInterval(() => retryPendingMigrationContacts().catch(() => {}), 5 * 60 * 1000).unref()
  }
})

export default app
