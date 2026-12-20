/**
 * Applications (recruitment forms). Public handlers (no sign-in) and owner handlers
 * (Director/Chairman of a company with the 'recruitment_applications' feature).
 * See docs/recruitment-applications.md. Applicant data is never logged.
 */
import { Request, Response } from 'express'
import { Prisma } from '@prisma/client'
import prisma from '../prisma'
import { FEATURES } from '../helpers/features'
import { checkPublicThrottle } from '../helpers/publicThrottle'
import {
  LIMITS, PUBLIC_TOKEN_PATTERN, STATUSES, STATUS_LABEL, SchemaError, Status, FormSchema, FormQuestion,
  allQuestions, answerText, companySlug, csvDocument, ipHash, kindOfMime, listColumns, maskDate, maskNic, newPublicToken, newDeadToken, normalisePublicToken,
  newReference, newUploadSecret, normaliseNic, safeFileName, sanitizeSchema, sha256, sniffMime, uniqueKeyHash,
  validateAnswers, NIC_PATTERN, Answers,
} from '../helpers/recruitment'
import { TEMPLATES, buildTemplate } from '../helpers/recruitmentTemplates'

// ── Limits for the public API (per client IP) ──
export const PUBLIC_LIMITS = {
  viewPer10Min: 300,
  uploadsPer10Min: 120,
  submitsPer10Min: 20,
  pendingBytesPerIpPerDay: 300 * 1024 * 1024,
}

const NOT_FOUND = { error: 'This application link is not available.' }
const TEN_MIN = 10 * 60 * 1000

export function clientIp(req: Request): string {
  // nginx appends the address it saw last ($proxy_add_x_forwarded_for); earlier entries can be
  // written by the client, so only the last one is trusted.
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean)
  return fwd[fwd.length - 1] || req.socket.remoteAddress || 'unknown'
}

async function companyName(companyId: string, workspaceId: string): Promise<{ name: string; logo: string | null }> {
  const [company, workspace] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { displayName: true, legalName: true } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { companyName: true, companyLogo: true } }),
  ])
  return {
    name: company?.displayName || workspace?.companyName || company?.legalName || '',
    logo: workspace?.companyLogo || null,
  }
}

/** The live form for a public token, or null (unknown, deleted, feature off, company not ACTIVE). */
async function liveForm(raw: string) {
  const token = normalisePublicToken(raw)
  if (!PUBLIC_TOKEN_PATTERN.test(token)) return null
  const form = await prisma.recruitmentForm.findUnique({ where: { publicToken: token } })
  if (!form || form.deletedAt) return null
  const entitled = await prisma.companyFeature.findFirst({
    where: { companyId: form.companyId, featureKey: FEATURES.RECRUITMENT_APPLICATIONS, enabled: true, company: { status: 'ACTIVE', workspaceId: form.workspaceId } },
    select: { id: true },
  })
  return entitled ? form : null
}

/** A short public code not used by any application yet. */
async function freshPublicToken(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const token = newPublicToken()
    if (!await prisma.recruitmentForm.findUnique({ where: { publicToken: token }, select: { id: true } })) return token
  }
  throw new Error('Could not find a free link code')
}

/** Pending (never attached) uploads older than 24 h, and forms deleted more than 30 days ago. */
export async function cleanupRecruitment(now = new Date()) {
  const pending = await prisma.recruitmentFile.deleteMany({
    where: { responseId: null, createdAt: { lt: new Date(now.getTime() - LIMITS.pendingHours * 3600_000) } },
  })
  const expired = await prisma.recruitmentForm.findMany({
    where: { deletedAt: { lt: new Date(now.getTime() - LIMITS.purgeDays * 86400_000) } }, select: { id: true },
  })
  let purgedForms = 0
  for (const { id } of expired) {
    // Responses, files, unique keys and their events cascade; form-level events (exports) are removed here.
    await prisma.$transaction([
      prisma.recruitmentResponseEvent.deleteMany({ where: { formId: id } }),
      prisma.recruitmentForm.deleteMany({ where: { id } }),
    ])
    purgedForms++
  }
  return { pendingFiles: pending.count, purgedForms }
}

/** What the applicant's browser needs: no list roles or other owner-only hints. */
function publicSchema(schema: FormSchema) {
  return {
    sections: schema.sections.map(s => ({
      id: s.id, title: s.title, description: s.description,
      questions: s.questions.map(q => ({
        id: q.id, type: q.type, label: q.label, help: q.help, required: !!q.required, pattern: q.pattern,
        patternMessage: q.patternMessage, options: q.options, unique: !!q.unique, maxFiles: q.maxFiles,
        maxMb: q.maxMb, accept: q.accept, min: q.min, max: q.max,
      })),
    })),
  }
}

// ═══════════════════════════ Public (no sign-in) ═══════════════════════════

export async function publicGetForm(req: Request, res: Response) {
  if (!checkPublicThrottle(`rec-view:${clientIp(req)}`, PUBLIC_LIMITS.viewPer10Min, TEN_MIN)) { res.status(429).json({ error: 'Too many requests. Please wait a few minutes.' }); return }
  const form = await liveForm(req.params.token)
  if (!form) { res.status(404).json(NOT_FOUND); return }
  const company = await companyName(form.companyId, form.workspaceId)
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex')
  res.json({
    title: form.title,
    description: form.description,
    company: { name: company.name, hasLogo: !!company.logo && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(company.logo), logoUrl: company.logo && /^https:\/\//.test(company.logo) ? company.logo : null },
    schema: publicSchema(form.schema as unknown as FormSchema),
    limits: { fileMaxMb: LIMITS.fileMaxMb, submissionMb: LIMITS.submissionBytes / 1024 / 1024 },
    version: form.updatedAt.toISOString(),
  })
}

/** Company logo stored as a data URL (raster only), served without running anything. */
export async function publicGetLogo(req: Request, res: Response) {
  const form = await liveForm(req.params.token)
  const logo = form ? (await companyName(form.companyId, form.workspaceId)).logo : null
  const m = logo ? /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(logo) : null
  if (!m) { res.status(404).end(); return }
  res.set('Cache-Control', 'public, max-age=300').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Security-Policy', "default-src 'none'; sandbox").type(m[1]).send(Buffer.from(m[2], 'base64'))
}

export async function publicUpload(req: Request, res: Response) {
  const ip = clientIp(req)
  if (!checkPublicThrottle(`rec-upload:${ip}`, PUBLIC_LIMITS.uploadsPer10Min, TEN_MIN)) { res.status(429).json({ error: 'Too many uploads. Please wait a few minutes.' }); return }
  // Lazy clean-up of abandoned uploads (also runs hourly from index.ts).
  await prisma.recruitmentFile.deleteMany({ where: { responseId: null, createdAt: { lt: new Date(Date.now() - LIMITS.pendingHours * 3600_000) } } }).catch(() => {})
  const form = await liveForm(req.params.token)
  if (!form) { res.status(404).json(NOT_FOUND); return }
  const question = allQuestions(form.schema as unknown as FormSchema).find(q => q.id === String(req.query.q || '') && q.type === 'file')
  if (!question) { res.status(400).json({ error: 'This question does not take files.' }); return }
  const body = req.body
  if (!Buffer.isBuffer(body) || body.length === 0) { res.status(400).json({ error: 'The file is empty.' }); return }
  const maxBytes = (question.maxMb || LIMITS.fileMaxMb) * 1024 * 1024
  if (body.length > maxBytes) { res.status(413).json({ error: `Each file must be ${question.maxMb || LIMITS.fileMaxMb} MB or smaller.` }); return }
  const mime = sniffMime(body)
  const accept = question.accept || ['pdf', 'image']
  if (!mime || !accept.includes(kindOfMime(mime))) {
    const kinds = accept.map(k => (k === 'pdf' ? 'PDF' : 'JPG, PNG or WebP image')).join(' or ')
    res.status(415).json({ error: `Only ${kinds} files can be uploaded here.` }); return
  }
  const hashIp = ipHash(ip)
  const pending = await prisma.recruitmentFile.aggregate({
    where: { ipHash: hashIp, responseId: null, createdAt: { gt: new Date(Date.now() - 86400_000) } },
    _sum: { size: true },
  })
  if ((pending._sum.size || 0) + body.length > PUBLIC_LIMITS.pendingBytesPerIpPerDay) { res.status(429).json({ error: 'Too many uploads. Please try again tomorrow.' }); return }
  const secret = newUploadSecret()
  const file = await prisma.recruitmentFile.create({
    data: {
      formId: form.id, questionId: question.id, originalName: safeFileName(String(req.query.name || ''), mime), mime,
      size: body.length, sha256: sha256(body), bytes: body, uploadSecretHash: sha256(secret), ipHash: hashIp,
    },
    select: { id: true, originalName: true, size: true, mime: true },
  })
  res.status(201).json({ id: file.id, secret, name: file.originalName, size: file.size, mime: file.mime })
}

const DUPLICATE_MESSAGE: Record<string, string> = {
  lk_nic: 'An application with this NIC number has already been received.',
  email: 'An application with this email address has already been received.',
  lk_mobile: 'An application with this mobile number has already been received.',
}

class SubmitError extends Error { constructor(public status: number, public body: Record<string, unknown>) { super('submit') } }

export async function publicSubmit(req: Request, res: Response) {
  const ip = clientIp(req)
  if (!checkPublicThrottle(`rec-submit:${ip}`, PUBLIC_LIMITS.submitsPer10Min, TEN_MIN)) { res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' }); return }
  const form = await liveForm(req.params.token)
  if (!form) { res.status(404).json(NOT_FOUND); return }
  const body = (req.body && typeof req.body === 'object') ? req.body : {}
  // Honeypot: people never see this field; bots fill it. Answer like a success, store nothing.
  if (typeof body.website === 'string' && body.website.trim()) {
    res.status(201).json({ reference: newReference(), closingMessage: form.closingMessage }); return
  }
  const schema = form.schema as unknown as FormSchema
  const result = validateAnswers(schema, body.answers)
  if (result.stop) { res.json({ stopped: true, message: result.stop.message }); return }
  if (Object.keys(result.errors).length) { res.status(400).json({ error: 'Some answers need attention.', errors: result.errors }); return }

  const questions = allQuestions(schema)
  // Files: each must be this form's, for this question, unused, recent, and proven by its secret.
  const fileRows = result.files.length ? await prisma.recruitmentFile.findMany({
    where: { id: { in: result.files.map(f => f.id) } },
    select: { id: true, formId: true, questionId: true, responseId: true, createdAt: true, uploadSecretHash: true, size: true, mime: true, originalName: true },
  }) : []
  const fileErrors: Record<string, string> = {}
  const cutoff = Date.now() - LIMITS.pendingHours * 3600_000
  let totalBytes = 0
  for (const f of result.files) {
    const row = fileRows.find(r => r.id === f.id)
    const q = questions.find(x => x.id === f.questionId)
    if (!row || row.formId !== form.id || row.questionId !== f.questionId || row.responseId || row.createdAt.getTime() < cutoff ||
        row.uploadSecretHash !== sha256(f.secret) || !(q?.accept || ['pdf', 'image']).includes(kindOfMime(row.mime))) {
      fileErrors[f.questionId] = 'Please upload this file again.'
      continue
    }
    totalBytes += row.size
  }
  if (Object.keys(fileErrors).length) { res.status(400).json({ error: 'Some files need to be uploaded again.', errors: fileErrors }); return }
  if (totalBytes > LIMITS.submissionBytes) { res.status(413).json({ error: `All files together must be ${LIMITS.submissionBytes / 1024 / 1024} MB or smaller.` }); return }

  const uniques = result.uniques.map(u => ({ ...u, keyHash: uniqueKeyHash(form.id, u.questionId, u.normalised) }))
  const duplicateBody = (questionId: string) => {
    const q = questions.find(x => x.id === questionId)
    const message = DUPLICATE_MESSAGE[q?.type || ''] || 'An application with this answer has already been received.'
    return { error: message, errors: { [questionId]: message }, duplicate: true }
  }
  for (const u of uniques) {
    const taken = await prisma.recruitmentUniqueValue.findUnique({ where: { formId_questionId_keyHash: { formId: form.id, questionId: u.questionId, keyHash: u.keyHash } }, select: { id: true } })
    if (taken) { res.status(409).json(duplicateBody(u.questionId)); return }
  }

  const columns = listColumns(schema, result.clean)
  const ua = String(req.headers['user-agent'] || '').slice(0, 160) || null
  for (let attempt = 0; attempt < 5; attempt++) {
    const reference = newReference()
    try {
      await prisma.$transaction(async tx => {
        const response = await tx.recruitmentResponse.create({
          data: {
            formId: form.id, workspaceId: form.workspaceId, reference, answers: result.clean as Prisma.InputJsonObject,
            schemaSnapshot: form.schema as Prisma.InputJsonValue, ...columns, ipHash: ipHash(ip), userAgent: ua,
          },
          select: { id: true },
        })
        for (const u of uniques) {
          try {
            await tx.recruitmentUniqueValue.create({ data: { formId: form.id, questionId: u.questionId, keyHash: u.keyHash, responseId: response.id } })
          } catch (e) {
            if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new SubmitError(409, duplicateBody(u.questionId))
            throw e
          }
        }
        if (result.files.length) {
          const attached = await tx.recruitmentFile.updateMany({
            where: { id: { in: result.files.map(f => f.id) }, formId: form.id, responseId: null },
            data: { responseId: response.id },
          })
          if (attached.count !== result.files.length) throw new SubmitError(400, { error: 'Some files need to be uploaded again.' })
        }
        await tx.recruitmentResponseEvent.create({
          data: { formId: form.id, responseId: response.id, kind: 'SUBMITTED', toStatus: 'SUBMITTED', actorType: 'applicant', actorId: 'applicant' },
        })
      })
      res.status(201).json({ reference, closingMessage: form.closingMessage })
      return
    } catch (e) {
      if (e instanceof SubmitError) { res.status(e.status).json(e.body); return }
      // Reference collision: try another one.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && String((e.meta as any)?.target || '').includes('reference')) continue
      console.error('Recruitment submit failed', e instanceof Error ? e.name : 'error')
      res.status(500).json({ error: 'Could not send your application. Please try again.' })
      return
    }
  }
  res.status(500).json({ error: 'Could not send your application. Please try again.' })
}

// ═══════════════════════════ Owner (signed in) ═══════════════════════════

function viewerKey(req: Request) {
  const u = req.user!
  return `${u.actorType}:${u.actorId}:${u.holderName || ''}`
}

async function actorLabel(req: Request): Promise<string> {
  const u = req.user!
  if (u.adminId) return `Support: ${u.adminName || 'System Administrator'}`
  if (u.holderName) return u.holderName
  const d = u.actorType === 'director'
    ? await prisma.director.findUnique({ where: { id: u.actorId }, select: { name: true } })
    : await prisma.personnel.findUnique({ where: { id: u.actorId }, select: { name: true } })
  return d?.name || 'Director'
}

async function audit(req: Request, event: string, payload: Record<string, unknown>) {
  const { actorId, actorType, workspaceId, adminId, adminName, impersonationSessionId, holderName } = req.user!
  const impersonated = !!adminId
  await prisma.auditLog.create({
    data: {
      workspaceId,
      event,
      actorType: impersonated ? 'director' : actorType,
      actorDirectorId: impersonated ? adminId : actorType === 'director' ? actorId : undefined,
      actorPersonnelId: impersonated ? undefined : actorType === 'personnel' ? actorId : undefined,
      actorHolderName: impersonated ? undefined : holderName,
      payload: {
        ...payload,
        ...(impersonated ? { _impersonatedBy: adminName || adminId, _impersonationSessionId: impersonationSessionId } : {}),
      } as Prisma.InputJsonObject,
    },
  })
}

async function ownerCompany(req: Request) {
  return prisma.company.findFirst({ where: { workspaceId: req.user!.workspaceId }, select: { id: true } })
}

async function ownForm(req: Request, res: Response) {
  const form = await prisma.recruitmentForm.findFirst({ where: { id: String(req.params.id), workspaceId: req.user!.workspaceId, deletedAt: null } })
  if (!form) res.status(404).json({ error: 'Application not found' })
  return form
}

async function statusCounts(formIds: string[]) {
  const rows = formIds.length ? await prisma.recruitmentResponse.groupBy({ by: ['formId', 'status'], where: { formId: { in: formIds } }, _count: { _all: true } }) : []
  const out = new Map<string, Record<Status | 'total', number>>()
  for (const id of formIds) out.set(id, { total: 0, SUBMITTED: 0, NEXT_STAGE: 0, SELECTED: 0, REJECTED: 0 })
  for (const r of rows) {
    const c = out.get(r.formId)!
    c[r.status as Status] = r._count._all
    c.total += r._count._all
  }
  return out
}

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try { await fn(req, res) } catch (e) {
    if (e instanceof SchemaError) { res.status(400).json({ error: e.message }); return }
    console.error('Recruitment owner API error', e instanceof Error ? e.name : 'error')
    if (!res.headersSent) res.status(500).json({ error: 'Internal server error' })
  }
}

export const listForms = handle(async (req, res) => {
  const forms = await prisma.recruitmentForm.findMany({
    where: { workspaceId: req.user!.workspaceId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, createdAt: true, updatedAt: true, templateKey: true, views: { where: { viewerKey: viewerKey(req) }, select: { lastViewedAt: true } } },
  })
  const counts = await statusCounts(forms.map(f => f.id))
  const newCounts = await Promise.all(forms.map(f => prisma.recruitmentResponse.count({
    where: { formId: f.id, ...(f.views[0] ? { submittedAt: { gt: f.views[0].lastViewedAt } } : {}) },
  })))
  res.json({
    forms: forms.map((f, i) => ({ id: f.id, title: f.title, createdAt: f.createdAt, updatedAt: f.updatedAt, templateKey: f.templateKey, counts: counts.get(f.id), newCount: newCounts[i] })),
    templates: TEMPLATES,
  })
})

export const createForm = handle(async (req, res) => {
  const company = await ownerCompany(req)
  if (!company) { res.status(400).json({ error: 'This workspace has no company' }); return }
  const templateKey = typeof req.body?.templateKey === 'string' ? req.body.templateKey : ''
  let title: string, description: string, closingMessage: string, schema: FormSchema
  if (templateKey) {
    const names = await companyName(company.id, req.user!.workspaceId)
    const tpl = buildTemplate(templateKey, names.name)
    if (!tpl) { res.status(400).json({ error: 'Unknown template' }); return }
    ;({ title, description, closingMessage } = tpl)
    schema = sanitizeSchema(tpl.schema)
  } else {
    title = String(req.body?.title || '').trim().slice(0, LIMITS.title)
    description = String(req.body?.description || '').trim().slice(0, LIMITS.description)
    closingMessage = String(req.body?.closingMessage || '').trim().slice(0, LIMITS.closingMessage)
    if (!title) { res.status(400).json({ error: 'Give the application a title' }); return }
    schema = sanitizeSchema(req.body?.schema)
  }
  const form = await prisma.recruitmentForm.create({
    data: {
      workspaceId: req.user!.workspaceId, companyId: company.id, title, description, closingMessage,
      schema: schema as unknown as Prisma.InputJsonObject, publicToken: await freshPublicToken(), templateKey: templateKey || null,
      createdByType: req.user!.actorType, createdById: req.user!.actorId, createdByName: await actorLabel(req),
    },
    select: { id: true },
  })
  await audit(req, 'RECRUITMENT_FORM_CREATED', { formId: form.id, title, templateKey: templateKey || null })
  res.status(201).json({ id: form.id })
})

export const getForm = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const key = viewerKey(req)
  const view = await prisma.recruitmentFormView.findUnique({ where: { formId_viewerKey: { formId: form.id, viewerKey: key } } })
  // Support Access looks without resetting the owner's "new" badge.
  if (!req.user!.adminId && req.query.markSeen !== '0') {
    await prisma.recruitmentFormView.upsert({
      where: { formId_viewerKey: { formId: form.id, viewerKey: key } },
      create: { formId: form.id, viewerKey: key }, update: { lastViewedAt: new Date() },
    })
  }
  const counts = (await statusCounts([form.id])).get(form.id)
  const publicSlug = companySlug((await companyName(form.companyId, form.workspaceId)).name)
  res.json({
    id: form.id, title: form.title, description: form.description, closingMessage: form.closingMessage, schema: form.schema,
    publicToken: form.publicToken, publicSlug, templateKey: form.templateKey, createdAt: form.createdAt, updatedAt: form.updatedAt,
    createdByName: form.createdByName, counts, previousViewedAt: view?.lastViewedAt || null,
  })
})

export const updateForm = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const title = String(req.body?.title || '').trim().slice(0, LIMITS.title)
  if (!title) { res.status(400).json({ error: 'Give the application a title' }); return }
  const schema = sanitizeSchema(req.body?.schema)
  await prisma.recruitmentForm.update({
    where: { id: form.id },
    data: {
      title, description: String(req.body?.description || '').trim().slice(0, LIMITS.description),
      closingMessage: String(req.body?.closingMessage || '').trim().slice(0, LIMITS.closingMessage),
      schema: schema as unknown as Prisma.InputJsonObject,
    },
  })
  await audit(req, 'RECRUITMENT_FORM_UPDATED', { formId: form.id, title })
  res.json({ ok: true })
})

export const deleteForm = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const typed = String(req.body?.confirmTitle || '').trim().toLowerCase()
  if (typed !== form.title.trim().toLowerCase()) { res.status(400).json({ error: 'Type the application title exactly to delete it' }); return }
  // New token as well, so the old link is dead even before the deletedAt check.
  await prisma.recruitmentForm.update({ where: { id: form.id }, data: { deletedAt: new Date(), publicToken: newDeadToken() } })
  await audit(req, 'RECRUITMENT_FORM_DELETED', { formId: form.id, title: form.title, purgeAfterDays: LIMITS.purgeDays })
  res.json({ ok: true, purgeAfterDays: LIMITS.purgeDays })
})

export const regenerateLink = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const publicToken = await freshPublicToken()
  await prisma.recruitmentForm.update({ where: { id: form.id }, data: { publicToken } })
  await audit(req, 'RECRUITMENT_LINK_REGENERATED', { formId: form.id })
  res.json({ publicToken })
})

function firstOfType(schema: FormSchema, type: FormQuestion['type']) {
  return allQuestions(schema).find(q => q.type === type)
}

export const listResponses = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize) || 25))
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1))
  const status = STATUSES.includes(req.query.status as Status) ? req.query.status as Status : undefined
  const q = String(req.query.q || '').trim().slice(0, 100)
  const where: Prisma.RecruitmentResponseWhereInput = { formId: form.id, ...(status ? { status } : {}) }
  if (q) {
    const or: Prisma.RecruitmentResponseWhereInput[] = [
      { reference: { contains: q, mode: 'insensitive' } },
      { name: { contains: q, mode: 'insensitive' } },
      { phone: { contains: q.replace(/\s+/g, '') } },
      { email: { contains: q, mode: 'insensitive' } },
      { listExtra: { contains: q, mode: 'insensitive' } },
    ]
    // An NIC can be searched exactly through its keyed hash (never stored in plain text columns).
    const compact = q.replace(/\s+/g, '')
    if (NIC_PATTERN.test(compact)) {
      const nicQs = allQuestions(form.schema as unknown as FormSchema).filter(x => x.type === 'lk_nic' && x.unique)
      if (nicQs.length) or.push({ uniqueValues: { some: { OR: nicQs.map(x => ({ questionId: x.id, keyHash: uniqueKeyHash(form.id, x.id, normaliseNic(compact)) })) } } })
    }
    where.OR = or
  }
  const [total, rows] = await Promise.all([
    prisma.recruitmentResponse.count({ where }),
    prisma.recruitmentResponse.findMany({
      where, orderBy: { submittedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
      select: { id: true, reference: true, name: true, phone: true, email: true, listExtra: true, submittedAt: true, status: true, answers: true, schemaSnapshot: true },
    }),
  ])
  const since = req.query.since ? new Date(String(req.query.since)) : null
  res.json({
    total, page, pageSize,
    counts: (await statusCounts([form.id])).get(form.id),
    items: rows.map(r => {
      const snap = r.schemaSnapshot as unknown as FormSchema
      const nicQ = firstOfType(snap, 'lk_nic')
      const nic = nicQ ? (r.answers as Answers)[nicQ.id] : undefined
      return {
        id: r.id, reference: r.reference, name: r.name, phone: r.phone, email: r.email, listExtra: r.listExtra,
        submittedAt: r.submittedAt, status: r.status, nicMasked: typeof nic === 'string' ? maskNic(nic) : null,
        isNew: !!since && !Number.isNaN(since.getTime()) && r.submittedAt > since,
      }
    }),
  })
})

export const getResponse = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const r = await prisma.recruitmentResponse.findFirst({
    where: { id: String(req.params.rid), formId: form.id },
    include: {
      files: { select: { id: true, questionId: true, originalName: true, mime: true, size: true } },
      events: { orderBy: { at: 'asc' }, select: { id: true, kind: true, fromStatus: true, toStatus: true, note: true, actorName: true, actorType: true, at: true } },
    },
  })
  if (!r) { res.status(404).json({ error: 'Submission not found' }); return }
  res.set('Cache-Control', 'private, no-store')
  res.json({
    id: r.id, reference: r.reference, status: r.status, submittedAt: r.submittedAt, name: r.name, phone: r.phone, email: r.email,
    listExtra: r.listExtra, answers: r.answers, schema: r.schemaSnapshot, files: r.files, events: r.events,
  })
})

export const changeStatus = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const status = req.body?.status as Status
  if (!STATUSES.includes(status)) { res.status(400).json({ error: 'Unknown status' }); return }
  const ids = Array.isArray(req.body?.ids) ? Array.from(new Set((req.body.ids as unknown[]).filter((x): x is string => typeof x === 'string'))).slice(0, 500) : []
  if (!ids.length) { res.status(400).json({ error: 'Choose at least one submission' }); return }
  const note = String(req.body?.note || '').trim().slice(0, 1000) || null
  const rows = await prisma.recruitmentResponse.findMany({ where: { id: { in: ids }, formId: form.id }, select: { id: true, status: true } })
  if (rows.length !== ids.length) { res.status(404).json({ error: 'Submission not found' }); return }
  const changing = rows.filter(r => r.status !== status)
  const actorName = await actorLabel(req)
  const now = new Date()
  await prisma.$transaction(async tx => {
    for (const r of changing) {
      const updated = await tx.recruitmentResponse.updateMany({ where: { id: r.id, status: r.status }, data: { status, statusChangedAt: now } })
      if (updated.count !== 1) continue // changed by someone else in the meantime
      await tx.recruitmentResponseEvent.create({
        data: { formId: form.id, responseId: r.id, kind: 'STATUS_CHANGED', fromStatus: r.status, toStatus: status, note, actorType: req.user!.actorType, actorId: req.user!.actorId, actorName, at: now },
      })
    }
  })
  if (changing.length) await audit(req, 'RECRUITMENT_STATUS_CHANGED', { formId: form.id, responseIds: changing.map(r => r.id), to: status, count: changing.length, hasNote: !!note })
  res.json({ changed: changing.length, counts: (await statusCounts([form.id])).get(form.id) })
})

export const getFile = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const file = await prisma.recruitmentFile.findFirst({
    where: { id: String(req.params.fid), formId: form.id, responseId: String(req.params.rid), response: { formId: form.id } },
  })
  if (!file) { res.status(404).json({ error: 'File not found' }); return }
  const inline = req.query.mode === 'view'
  const kind = inline ? 'FILE_VIEWED' : 'FILE_DOWNLOADED'
  await prisma.recruitmentResponseEvent.create({
    data: { formId: form.id, responseId: file.responseId, kind, fileId: file.id, actorType: req.user!.actorType, actorId: req.user!.actorId, actorName: await actorLabel(req) },
  })
  await audit(req, kind === 'FILE_VIEWED' ? 'RECRUITMENT_FILE_VIEWED' : 'RECRUITMENT_FILE_DOWNLOADED', { formId: form.id, responseId: file.responseId, fileId: file.id })
  res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Security-Policy', "default-src 'none'; sandbox")
    .set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.originalName)}`)
    .type(file.mime).send(Buffer.from(file.bytes))
})

function colomboTime(d: Date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(d).replace(/(\d{2})\/(\d{2})\/(\d{4}),?/, '$3-$2-$1')
}

export const exportCsv = handle(async (req, res) => {
  const form = await ownForm(req, res); if (!form) return
  const status = STATUSES.includes(req.query.status as Status) ? req.query.status as Status : undefined
  const rows = await prisma.recruitmentResponse.findMany({
    where: { formId: form.id, ...(status ? { status } : {}) }, orderBy: { submittedAt: 'asc' },
    select: { id: true, reference: true, status: true, submittedAt: true, answers: true, schemaSnapshot: true, files: { select: { id: true, originalName: true } } },
  })
  // Columns: current questions, then questions that only exist in older submissions.
  const columns: FormQuestion[] = allQuestions(form.schema as unknown as FormSchema)
  const known = new Set(columns.map(q => q.id))
  for (const r of rows) {
    for (const q of allQuestions(r.schemaSnapshot as unknown as FormSchema)) {
      if (!known.has(q.id)) { known.add(q.id); columns.push({ ...q, label: `${q.label} (removed)` }) }
    }
  }
  const header = ['Reference', 'Status', 'Submitted at (Sri Lanka time)', ...columns.map(q => q.label)]
  const data = rows.map(r => {
    const snapQs = new Map(allQuestions(r.schemaSnapshot as unknown as FormSchema).map(q => [q.id, q]))
    const names = new Map(r.files.map(f => [f.id, f.originalName]))
    const answers = r.answers as Answers
    // Each answer is read with the question as the applicant saw it.
    return [r.reference, STATUS_LABEL[r.status as Status], colomboTime(r.submittedAt),
      ...columns.map(c => answerText(snapQs.get(c.id) || c, answers[c.id], names))]
  })
  await prisma.recruitmentResponseEvent.create({
    data: { formId: form.id, kind: 'EXPORTED', note: `${rows.length} rows${status ? `, ${status}` : ''}`, actorType: req.user!.actorType, actorId: req.user!.actorId, actorName: await actorLabel(req) },
  })
  await audit(req, 'RECRUITMENT_EXPORTED', { formId: form.id, rows: rows.length, status: status || 'ALL' })
  const fileName = `${form.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().slice(0, 60) || 'applications'} ${new Date().toISOString().slice(0, 10)}.csv`
  res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    .type('text/csv; charset=utf-8').send(csvDocument([header, ...data]))
})

export { maskDate }
