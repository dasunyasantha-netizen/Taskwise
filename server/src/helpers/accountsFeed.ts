import { createHash, timingSafeEqual } from 'node:crypto'
import prisma from '../prisma'
import { TEST_COMPANY_ID } from './testSandbox'
import { companyPlan } from './plans'

/** The link to the Accountants app: on once ACCOUNTS_FEED_KEY (16+ characters) is set. */
export const accountsLinked = () => (process.env.ACCOUNTS_FEED_KEY ?? '').length >= 16
const digest = (value: string) => createHash('sha256').update(value).digest()
export const accountsKeyMatches = (given: unknown) => accountsLinked()
  && timingSafeEqual(digest(typeof given === 'string' ? given : ''), digest(process.env.ACCOUNTS_FEED_KEY!))

const closedTestPrefix = () => process.env.TASKWISE_CLOSED_TEST_PREFIX || 'PKTEST'
const isTest = (company: { id: string; prefix: string }) => company.id === TEST_COMPANY_ID || company.prefix === closedTestPrefix()

/** Owners are the main holders of the Chairman and company-admin roles, not their secretaries or testers. */
export async function feedCompanies() {
  const companies = await prisma.company.findMany({ orderBy: { createdAt: 'asc' },
    include: { directors: { where: { isActive: true, OR: [{ isChairman: true }, { isCompanyAdmin: true }] }, select: { id: true, normalizedPhone: true } } } })
  const contacts = await prisma.migrationRoleContact.findMany({ where: { actorType: 'director', holderKey: '',
    actorId: { in: companies.flatMap(c => c.directors.map(d => d.id)) } }, select: { actorId: true, phoneE164: true, syswiseUserId: true } })
  return companies.filter(c => !isTest(c)).map(c => ({
    id: c.id, name: c.displayName || c.legalName, paid: c.status === 'ACTIVE' && companyPlan(c) === 'subscribed',
    owners: c.directors.flatMap(d => {
      const contact = contacts.find(k => k.actorId === d.id)
      const phone = contact?.phoneE164 || d.normalizedPhone
      return phone || contact?.syswiseUserId ? [{ phone, userId: contact?.syswiseUserId ?? null }] : []
    }),
  }))
}

/** The company the "Accounts" button opens, or undefined for someone who does not own it. */
export async function accountsCompanyId(director: { companyId: string | null; isChairman: boolean; isCompanyAdmin: boolean } | null | undefined, holderKey?: string): Promise<string | undefined> {
  if (!accountsLinked() || !director?.companyId || holderKey || !(director.isChairman || director.isCompanyAdmin)) return undefined
  const company = await prisma.company.findUnique({ where: { id: director.companyId }, select: { id: true, prefix: true } })
  return company && !isTest(company) ? company.id : undefined
}
