import crypto from 'node:crypto'
import prisma from '../prisma'

// SysWise account deletion. SysWise calls POST /api/syswise/account-deleted with
// `account.closed` when someone deletes their account and `account.purged` 30
// days later. Taskwise positions, people and tasks belong to the company, so
// both events only unlink the SysWise account from every role it held. That ends
// its Taskwise sessions at once (authMiddleware compares this id); SysWise keeps
// the position away from whoever gets the phone number next, and the company
// reassigns it.
export type DeletionEvent = 'account.closed' | 'account.purged'

export function deletionKeyMatches(presented: unknown): boolean {
  const key = process.env.SYSWISE_DELETION_KEY || ''
  if (!key || typeof presented !== 'string') return false
  const a = Buffer.from(presented)
  const b = Buffer.from(key)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * SEC L3: verify a deletion webhook. Prefer the HMAC signature (timestamp.userId.event)
 * when present and reject stale (>5 min) or forged calls; otherwise fall back to the bare
 * X-Deletion-Key header until SYSWISE_DELETION_REQUIRE_SIGNATURE is set.
 */
export function deletionRequestValid(
  headers: Record<string, unknown>,
  userId: number,
  event: string,
): boolean {
  const key = process.env.SYSWISE_DELETION_KEY || ''
  if (!key) return false
  const sig = headers['x-deletion-signature']
  const ts = headers['x-deletion-timestamp']
  if (typeof sig === 'string' && typeof ts === 'string') {
    const tsNum = Number(ts)
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) return false
    const expected = crypto.createHmac('sha256', key).update(`${ts}.${userId}.${event}`).digest('hex')
    const a = Buffer.from(sig)
    const b = Buffer.from(expected)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }
  const requireSig = ['1', 'true', 'yes'].includes((process.env.SYSWISE_DELETION_REQUIRE_SIGNATURE || '').toLowerCase())
  if (requireSig) return false
  return deletionKeyMatches(headers['x-deletion-key'])
}

export async function handleDeletion(syswiseUserId: number, _event: DeletionEvent): Promise<void> {
  await prisma.migrationRoleContact.updateMany({ where: { syswiseUserId }, data: { syswiseUserId: null } })
  // Their browsers stop getting any position's pushes. Both steps repeat safely, so if this
  // fails the webhook answers 500 and SysWise retries.
  await prisma.pushSubscription.deleteMany({ where: { syswiseUserId } })
}
