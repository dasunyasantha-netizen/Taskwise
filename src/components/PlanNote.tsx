import type { AuthUser, CompanyPlan } from '../types'

/** Days left in a free trial, never below zero. */
function daysLeft(iso?: string | null): number {
  return iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000)) : 0
}

export function planText(plan: CompanyPlan): string {
  const seats = plan.freeSeats ?? 3
  if (plan.plan === 'trial') {
    const days = daysLeft(plan.trialEndsAt)
    return `Free for ${days} more day${days === 1 ? '' : 's'}. After that, subscribe or the company moves to the Free plan (up to ${seats} team members).`
  }
  if ((plan.seatsUsed ?? 0) > seats) {
    return `The free months have ended. The Free plan allows ${seats} team members and you have ${plan.seatsUsed}: everything is view-only until you subscribe or remove team members.`
  }
  return `Free plan: ${plan.seatsUsed ?? 0} of ${seats} team members. Subscribe to add more people.`
}

/** The trial / Free plan line under the user in the sidebar and phone menu. */
export default function PlanNote({ user }: { user: AuthUser }) {
  const plan = user.companyPlan
  if (!plan || plan.plan === 'subscribed' || user.impersonation) return null
  const over = plan.plan === 'free' && (plan.seatsUsed ?? 0) > (plan.freeSeats ?? 3)
  return <p className={`rounded-lg px-3 py-2 text-[11.5px] leading-snug ${over ? 'bg-tw-danger-light text-tw-danger' : 'bg-tw-primary/10 text-tw-text'}`}>
    {planText(plan)}
  </p>
}
