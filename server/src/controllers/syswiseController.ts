import { Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import prisma from '../prisma'
import { getEnabledFeatures } from '../helpers/features'
import { ysoRole } from '../helpers/ysoAccess'
import { checkPublicThrottle } from '../helpers/publicThrottle'
import { fixedRoleMetadata, isRoleAlias } from '../helpers/fixedRoles'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'crypto'
import { accountsCompanyId } from '../helpers/accountsFeed'
import { companyPlan, FREE_SEATS, planSummary, TRIAL_DAYS } from '../helpers/plans'
import { makeLoginId, normalizeSriLankanPhone } from '../helpers/phone'
import { suggestAvailablePrefix } from '../helpers/prefix'
import { syncMigrationContact } from './migrationContactController'

type Assignment = { actorType: 'director' | 'personnel'; actorId: string; workspaceId: string; assignmentVersion: number; holderKey?: string }
type Choice = jwt.JwtPayload & { purpose: string; syswiseUserId: number; assignments: Assignment[]; phone?: string; name?: string }
type SyswiseIdentity = { user: { id: number; phone?: string; name?: string; pickiti_tester?: boolean }; roles: Assignment[] }

/** A Sri Lankan mobile (+947XXXXXXXX) in its local and E.164 forms, or null. */
function lankanMobile(phone: string | undefined) {
  try {
    const { local, canonical } = normalizeSriLankanPhone(String(phone || ''))
    return String(phone || '').replace(/\s/g, '').startsWith('+94') ? { local, canonical, e164: `+${canonical}` } : null
  } catch { return null }
}

/** One free company per Pickiti phone; no approval needed. */
async function canStartCompany(phone: string | undefined): Promise<boolean> {
  const mobile = lankanMobile(phone)
  if (!mobile) return false
  return !await prisma.company.findFirst({ where: { createdByPhone: mobile.e164 }, select: { id: true } })
}

async function availableRole(a: Assignment) {
  if (await isRoleAlias(a.actorType, a.actorId)) return null
  const contact = await prisma.migrationRoleContact.findUnique({ where: { actorType_actorId_holderKey: { actorType: a.actorType, actorId: a.actorId, holderKey: a.holderKey || '' } } })
  if (!contact || contact.assignmentVersion !== a.assignmentVersion || contact.workspaceId !== a.workspaceId) return null
  const actor = a.actorType === 'director'
    ? await prisma.director.findUnique({ where: { id: a.actorId }, include: { company: true } })
    : await prisma.personnel.findUnique({ where: { id: a.actorId }, include: { company: true, department: { include: { layer: true } } } })
  if (!actor?.isActive || actor.workspaceId !== a.workspaceId || ('deletedAt' in actor && actor.deletedAt) || (actor.company && actor.company.status !== 'ACTIVE')) return null
  const workspace = await prisma.workspace.findUnique({ where: { id: a.workspaceId } })
  if (!workspace) return null
  return { contact, actor, workspace }
}

/** The key of a Play closed-test tester's extra holder rows (see syncClosedTestRoles). */
export const testerHolderKey = (syswiseUserId: number) => `tester-${syswiseUserId}`

/**
 * Pickiti says a person is a Play closed-test tester (their account email is on its tester
 * list). They get every role in the test company (prefix TASKWISE_CLOSED_TEST_PREFIX,
 * default PKTEST) as an extra holder of each role, kept only in TaskWise (never synced to
 * Syswise). Leaving the list removes those rows; roles given by hand are never touched.
 */
async function syncClosedTestRoles(user: SyswiseIdentity['user']): Promise<Assignment[]> {
  const holderKey = testerHolderKey(user.id)
  if (!user.pickiti_tester) {
    await prisma.migrationRoleContact.deleteMany({ where: { holderKey } })
    return []
  }
  const company = await prisma.company.findFirst({ where: { prefix: process.env.TASKWISE_CLOSED_TEST_PREFIX || 'PKTEST', status: 'ACTIVE' } })
  if (!company?.workspaceId) return []
  const workspaceId = company.workspaceId
  const directors = await prisma.director.findMany({ where: { companyId: company.id, isActive: true }, select: { id: true } })
  const people = await prisma.personnel.findMany({ where: { companyId: company.id, isActive: true, deletedAt: null }, select: { id: true } })
  const actors = [...directors.map(d => ({ actorType: 'director' as const, actorId: d.id })),
    ...people.map(p => ({ actorType: 'personnel' as const, actorId: p.id }))]
  const holderName = user.name || 'Tester'
  const out: Assignment[] = []
  for (const { actorType, actorId } of actors) {
    const contact = await prisma.migrationRoleContact.upsert({
      where: { actorType_actorId_holderKey: { actorType, actorId, holderKey } },
      create: { actorType, actorId, holderKey, holderName, workspaceId, companyId: company.id, country: 'LK',
        phoneE164: lankanMobile(user.phone)?.e164 || user.phone || '', syswiseUserId: user.id, syncStatus: 'LOCAL' },
      update: { holderName, syswiseUserId: user.id },
    })
    out.push({ actorType, actorId, workspaceId, assignmentVersion: contact.assignmentVersion, holderKey })
  }
  return out
}

// A one-use, 60-second Syswise launch code is redeemed on the server. No
// platform access token or arbitrary browser-supplied phone is accepted.
export async function exchangeSyswiseCode(req: Request, res: Response): Promise<void> {
  if (!checkPublicThrottle(`identity-exchange:${req.ip}`, 60, 60_000)) { res.status(429).json({ error: 'Please wait and try again.' }); return }
  const code = String(req.body?.code || '')
  const base = process.env.SYSWISE_BASE_URL?.replace(/\/$/, '')
  const key = process.env.SYSWISE_TASKWISE_SERVICE_KEY
  if (!base || !key) { res.status(503).json({ error: 'Syswise sign-in is temporarily unavailable.' }); return }
  if (!/^[A-Za-z0-9_-]{32,100}$/.test(code)) { res.status(400).json({ error: 'Invalid launch code.' }); return }
  try {
    const response = await fetch(`${base}/api/auth/launch-code/exchange/`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Service-Key': key },
      body: JSON.stringify({ code }), signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) { res.status(response.status === 400 ? 400 : 403).json({ error: 'This launch expired or access changed. Open Taskwise from Syswise again.' }); return }
    const identity = await response.json() as SyswiseIdentity
    if (!Number.isSafeInteger(identity.user?.id) || !Array.isArray(identity.roles)) throw new Error('Invalid identity response')
    const assignments: Assignment[] = []
    const roles = []
    const given = new Set(identity.roles.map(a => `${a.actorType}:${a.actorId}`))
    const testerRoles = (await syncClosedTestRoles(identity.user)).filter(a => !given.has(`${a.actorType}:${a.actorId}`))
    for (const a of [...identity.roles, ...testerRoles]) {
      if (!['director', 'personnel'].includes(a.actorType)) continue
      const role = await availableRole(a)
      if (!role) continue
      const updated = await prisma.migrationRoleContact.updateMany({
        where: { id: role.contact.id, assignmentVersion: a.assignmentVersion },
        data: { syswiseUserId: identity.user.id },
      })
      if (!updated.count) continue
      assignments.push({ ...a, holderKey: a.holderKey || '' })
      roles.push({ contactId: role.contact.id, companyId: role.actor.companyId || role.workspace.id,
        companyName: role.actor.company?.displayName || role.actor.company?.legalName || role.workspace.companyName || role.workspace.name,
        plan: companyPlan(role.actor.company),
        roleName: role.contact.holderName ? `${role.contact.holderName} (${role.actor.name})` : role.workspace.roleBasedIdentity ? role.actor.name : a.actorType === 'director' ? 'Director' : 'department' in role.actor ? role.actor.department.name : 'Personnel' })
    }
    // No role is fine: the person can still start their own company.
    const selectionToken = jwt.sign({ purpose: 'taskwise-role-choice', syswiseUserId: identity.user.id, assignments,
      phone: identity.user.phone || '', name: identity.user.name || '' }, process.env.JWT_SECRET!, { expiresIn: '15m' })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ selectionToken, roles, phone: identity.user.phone || '', canStartCompany: await canStartCompany(identity.user.phone),
      trialDays: TRIAL_DAYS, freeSeats: FREE_SEATS })
  } catch { res.status(503).json({ error: 'Could not connect to Syswise. Please try again.' }) }
}

function readChoice(req: Request): Choice {
  const proof = jwt.verify(String(req.body?.selectionToken || ''), process.env.JWT_SECRET!) as Choice
  if (proof.purpose !== 'taskwise-role-choice' || !Number.isSafeInteger(proof.syswiseUserId) || !Array.isArray(proof.assignments)) throw new Error('Invalid choice')
  return proof
}

async function signIn(req: Request, res: Response, a: Assignment, syswiseUserId: number): Promise<void> {
  const role = await availableRole(a)
  if (!role || role.contact.syswiseUserId !== syswiseUserId) { res.status(403).json({ error: 'This assignment changed. Open Taskwise again.' }); return }
  const { actor, workspace } = role
  const personnel = 'department' in actor ? actor : null
  const features = await getEnabledFeatures(workspace.id)
  const roleMetadata = await fixedRoleMetadata(a.actorType, actor.id, workspace.id)
  const token = jwt.sign({ actorId: actor.id, actorType: a.actorType, workspaceId: workspace.id,
    authenticationMethod: 'syswise', syswiseUserId,
    assignmentVersion: a.assignmentVersion, holderKey: role.contact.holderKey,
    ...(personnel ? { layerNumber: personnel.department.layer.number, departmentId: personnel.departmentId } : {}) }, process.env.JWT_SECRET!, { expiresIn: '7d' })
  await prisma.loginLog.create({ data: { actorId: actor.id, actorType: a.actorType, workspaceId: workspace.id,
    actorName: role.contact.holderName ? `${actor.name} — ${role.contact.holderName}` : actor.name, ipAddress: req.ip, userAgent: req.headers['user-agent'] } })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ token, user: { actorId: actor.id, actorType: a.actorType, workspaceId: workspace.id,
    ...roleMetadata, syswiseUserId, name: actor.name, holderName: role.contact.holderName || undefined, phone: role.contact.phoneE164, email: role.contact.email,
    avatarUrl: actor.avatarUrl, preferredLanguage: actor.preferredLanguage,
    companyId: actor.companyId, companyPrefix: actor.company?.prefix,
    companyName: actor.company?.displayName || actor.company?.legalName || workspace.companyName || workspace.name,
    companyLogo: workspace.companyLogo, loginId: actor.loginId || actor.phone, mustChangePassword: false,
    companyPlan: await planSummary(actor.companyId),
    accountsCompanyId: await accountsCompanyId('isChairman' in actor ? actor : null, role.contact.holderKey),
    ...(!personnel && 'isChairman' in actor ? { isChairman: actor.isChairman, isSyswiseAdmin: actor.isSyswiseAdmin, isCompanyAdmin: actor.isCompanyAdmin } : {}),
    ...(personnel ? { layerNumber: personnel.department.layer.number, departmentId: personnel.departmentId, isLetterAssigner: personnel.isLetterAssigner, ysoRole: ysoRole(personnel.department) } : {}), features } })
}

export async function selectSyswiseRole(req: Request, res: Response): Promise<void> {
  try {
    const proof = readChoice(req)
    const contact = await prisma.migrationRoleContact.findUnique({ where: { id: String(req.body?.contactId || '') } })
    const a = contact && proof.assignments.find(a => a.actorId === contact.actorId && a.actorType === contact.actorType && (a.holderKey || '') === contact.holderKey)
    if (!a) { res.status(403).json({ error: 'That role is not assigned to your account.' }); return }
    await signIn(req, res, a, proof.syswiseUserId)
  } catch { res.status(401).json({ error: 'Your company selection expired. Open Taskwise again.' }) }
}

// POST /api/auth/syswise/new-company — anyone starts one company per phone, with no approval.
// It opens on a 30-day free trial; afterwards it needs a subscription or is capped at the
// Free plan. The person becomes its Director and is signed straight in.
export async function createSyswiseCompany(req: Request, res: Response): Promise<void> {
  let proof: Choice
  try { proof = readChoice(req) } catch { res.status(401).json({ error: 'Your sign-in expired. Open Taskwise again.' }); return }
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ')
  if (name.length < 2 || name.length > 120) { res.status(400).json({ error: 'Give your company a name.' }); return }
  if (req.body?.understood !== true) { res.status(400).json({ error: 'Confirm you understand the free trial.' }); return }
  const mobile = lankanMobile(proof.phone)
  if (!mobile) { res.status(400).json({ error: 'Starting a company needs a verified Sri Lankan mobile number on your Pickiti account.' }); return }
  if (!await canStartCompany(proof.phone)) {
    res.status(409).json({ error: 'This mobile number has already started a company. Subscribe to add another.', code: 'trial_used' }); return
  }
  try {
    const prefix = await suggestAvailablePrefix(name, async c => Boolean(await prisma.company.findFirst({ where: { prefix: { equals: c, mode: 'insensitive' } }, select: { id: true } })))
      .catch(() => null) || await randomPrefix()
    const password = await bcrypt.hash(randomBytes(24).toString('base64url'), 12)
    const created = await prisma.$transaction(async tx => {
      const workspace = await tx.workspace.create({ data: { name, companyName: name } })
      await tx.layer.createMany({ data: [
        { workspaceId: workspace.id, number: 1, name: 'Management' },
        { workspaceId: workspace.id, number: 2, name: 'Team Leads' },
        { workspaceId: workspace.id, number: 3, name: 'Staff' },
      ] })
      const company = await tx.company.create({ data: {
        legalName: name, displayName: name, registrationNumber: `SELF-${randomBytes(6).toString('hex').toUpperCase()}`,
        prefix, status: 'ACTIVE', workspaceId: workspace.id, subscribed: false,
        trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000), createdByPhone: mobile.e164,
      } })
      await tx.workspace.update({ where: { id: workspace.id }, data: { companyId: company.id } })
      const director = await tx.director.create({ data: {
        name: proof.name || 'Director', phone: mobile.local, normalizedPhone: mobile.canonical,
        loginId: makeLoginId(prefix, mobile.local), password, workspaceId: workspace.id, companyId: company.id,
        isCompanyAdmin: true, isActive: true,
      } })
      const contact = await tx.migrationRoleContact.create({ data: { actorType: 'director', actorId: director.id,
        workspaceId: workspace.id, companyId: company.id, country: 'LK', phoneE164: mobile.e164, syswiseUserId: proof.syswiseUserId } })
      await tx.auditLog.create({ data: { workspaceId: workspace.id, event: 'COMPANY_SELF_SERVE_CREATED', actorDirectorId: director.id,
        actorType: 'director', payload: { companyId: company.id, prefix, trialDays: TRIAL_DAYS } } })
      return { contact, director }
    })
    // Tell Syswise, so this role is listed the next time the person opens Taskwise.
    await syncMigrationContact(created.contact)
    await prisma.migrationRoleContact.update({ where: { id: created.contact.id }, data: { syswiseUserId: proof.syswiseUserId } })
    await signIn(req, res, { actorType: 'director', actorId: created.director.id, workspaceId: created.contact.workspaceId,
      assignmentVersion: created.contact.assignmentVersion, holderKey: '' }, proof.syswiseUserId)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Could not create your company. Please try again.' })
  }
}

async function randomPrefix(): Promise<string> {
  for (;;) {
    const candidate = Array.from(randomBytes(4), b => String.fromCharCode(65 + (b % 26))).join('')
    if (!await prisma.company.findFirst({ where: { prefix: candidate }, select: { id: true } })) return candidate
  }
}

/**
 * GET /api/auth/testing-now — in the closed-test company: records that the caller is here
 * and names who else was here in the last 10 minutes, so testers aren't surprised by
 * records others add. Elsewhere it answers { closedTest: false }.
 */
export async function testingNow(req: Request, res: Response): Promise<void> {
  const u = req.user!
  const company = await prisma.company.findFirst({ where: { workspaceId: u.workspaceId }, select: { prefix: true } })
  if (!company || company.prefix !== (process.env.TASKWISE_CLOSED_TEST_PREFIX || 'PKTEST')) { res.json({ closedTest: false, others: [] }); return }
  const now = new Date()
  if (u.authenticationMethod === 'syswise' && !u.impersonationSessionId) {
    await prisma.migrationRoleContact.updateMany({ where: { actorType: u.actorType, actorId: u.actorId, holderKey: u.holderKey || '' }, data: { lastSeenAt: now } })
  }
  const recent = await prisma.migrationRoleContact.findMany({
    where: { workspaceId: u.workspaceId, lastSeenAt: { gte: new Date(now.getTime() - 10 * 60_000) },
      ...(u.syswiseUserId ? { NOT: { syswiseUserId: u.syswiseUserId } } : {}) },
    orderBy: { lastSeenAt: 'desc' },
  })
  const directors = new Map((await prisma.director.findMany({ where: { id: { in: recent.filter(c => c.actorType === 'director').map(c => c.actorId) } }, select: { id: true, name: true } })).map(d => [d.id, d.name]))
  const people = new Map((await prisma.personnel.findMany({ where: { id: { in: recent.filter(c => c.actorType === 'personnel').map(c => c.actorId) } }, select: { id: true, name: true } })).map(p => [p.id, p.name]))
  const others = new Map<string, string>()
  for (const c of recent) {
    const key = String(c.syswiseUserId ?? c.phoneE164)
    if (!others.has(key)) others.set(key, c.holderName || (c.actorType === 'director' ? directors.get(c.actorId) : people.get(c.actorId)) || 'A tester')
  }
  res.json({ closedTest: true, others: [...others.values()] })
}
