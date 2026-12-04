import prisma from '../prisma'

// Anyone can start one company per Pickiti phone, with no approval, on a 30-day free trial.
// After it an unsubscribed company is on the Free plan: up to FREE_SEATS team members
// (active directors and staff positions). Billing is not built yet, so a Syswise admin
// sets `subscribed` by hand.
export const TRIAL_DAYS = 30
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

export const SEAT_LIMIT_MESSAGE = `The free trial has ended and the Free plan allows ${FREE_SEATS} team members. Subscribe to add more people.`
export const OVER_CAP_MESSAGE = `The free trial has ended and the Free plan allows ${FREE_SEATS} team members. ` +
  'Subscribe, or remove team members, to keep adding and changing work.'
