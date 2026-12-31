import prisma from '../prisma'

// Anyone can start one company per Pickiti phone, with no approval, free for
// its first 3 months (launch offer, Dasun 2026-12-31).
// After it an unsubscribed company is on the Free plan: up to FREE_SEATS team members
// (active directors and staff positions). Billing is not built yet, so a Syswise admin
// sets `subscribed` by hand.
export const TRIAL_MONTHS = 3
/** Three calendar months on, at the same time of day (31 Dec -> 31 Mar; 30 Nov -> 28 Feb). */
export function trialEnd(from = new Date()): Date {
  const end = new Date(from)
  end.setUTCMonth(end.getUTCMonth() + TRIAL_MONTHS)
  if (end.getUTCDate() !== from.getUTCDate()) end.setUTCDate(0)
  return end
}
export const FREE_SEATS = 3

export type Plan = 'trial' | 'free' | 'subscribed'
type PlanFields = { subscribed: boolean; trialEndsAt: Date | null } | null | undefined

export function companyPlan(company: PlanFields, now = new Date()): Plan {
  if (!company || company.subscribed) return 'subscribed'
  if (company.trialEndsAt && company.trialEndsAt > now) return 'trial'
  return 'free'
}

export async function seatsUsed(companyId: string): Promise<number> {
  const [directors, staff] = await Promise.all([
    prisma.director.count({ where: { companyId, isActive: true } }),
    prisma.personnel.count({ where: { companyId, isActive: true, deletedAt: null } }),
  ])
  return directors + staff
}

export async function planSummary(companyId: string | null | undefined) {
  if (!companyId) return null
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { subscribed: true, trialEndsAt: true } })
  const plan = companyPlan(company)
  if (plan === 'subscribed') return { plan }
  return { plan, trialEndsAt: company!.trialEndsAt, seatsUsed: await seatsUsed(companyId), freeSeats: FREE_SEATS }
}

export const SEAT_LIMIT_MESSAGE = `The free months have ended and the Free plan allows ${FREE_SEATS} team members. Subscribe to add more people.`
export const OVER_CAP_MESSAGE = `The free months have ended and the Free plan allows ${FREE_SEATS} team members. ` +
  'Subscribe, or remove team members, to keep adding and changing work.'
