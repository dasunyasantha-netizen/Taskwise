import crypto from 'node:crypto'
import prisma from '../prisma'
import { testerHolderKey } from '../controllers/syswiseController'

// SysWise account merge (syswise-local docs/ACCOUNT_MERGE.md, STD-31). A person proved a
// second phone number that already had its own SysWise account (B, "from"); SysWise folded
// B into A ("into") and calls POST /api/syswise/account-merged.
//
// Taskwise positions are keyed by phone and stay on their number; the number is now A's,
// and SysWise's role lookup returns them for A. Here only the SysWise-account link moves:
// MigrationRoleContact.syswiseUserId and PushSubscription.syswiseUserId. That also ends B's
// sessions: authMiddleware refuses a session whose contact no longer names its account.

export type MergeRequest = { mergeId: number; fromUserId: number; intoUserId: number }

const MAX_SKEW_SECONDS = 300

const positiveId = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const phoneList = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.every(p => typeof p === 'string'))

/** The merge body, or null when it is malformed (answer 400). */
export function parseMergeBody(body: unknown): MergeRequest | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (b.event !== 'account.merged') return null
  const mergeId = positiveId(b.mergeId)
  const fromUserId = positiveId(b.fromUserId)
  const intoUserId = positiveId(b.intoUserId)
  if (!mergeId || !fromUserId || !intoUserId || fromUserId === intoUserId) return null
  if (!phoneList(b.phones) || !phoneList(b.fromPhones)) return null
  return { mergeId, fromUserId, intoUserId }
}

/**
 * HMAC-SHA256 with SYSWISE_DELETION_KEY over "{ts}.merge.{mergeId}.{from}.{into}", sent as
 * X-Merge-Signature with X-Merge-Timestamp (unix seconds, at most 300 s away). Mandatory:
 * there is no bare-key fallback for merges.
 */
export function mergeRequestValid(headers: Record<string, unknown>, req: MergeRequest, nowMs = Date.now()): boolean {
  const key = process.env.SYSWISE_DELETION_KEY || ''
  const sig = headers['x-merge-signature']
  const ts = headers['x-merge-timestamp']
  if (!key || typeof sig !== 'string' || typeof ts !== 'string' || !/^\d{1,12}$/.test(ts)) return false
  if (Math.abs(nowMs / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return false
  const expected = crypto.createHmac('sha256', key)
    .update(`${ts}.merge.${req.mergeId}.${req.fromUserId}.${req.intoUserId}`)
    .digest('hex')
  const a = Buffer.from(sig.toLowerCase())
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export type MergeCounts = Record<string, number>

/** Move B's links to A in one transaction. Repeating it moves nothing. */
export async function mergeAccounts(from: number, into: number): Promise<MergeCounts> {
  return prisma.$transaction(async tx => {
    // Closed-test tester rows carry the account in their key (@@unique actorType, actorId,
    // holderKey). Where A already has a tester row for the same position, B's is dropped;
    // otherwise it becomes A's. Pickiti's tester list decides on A's next sign-in whether
    // A keeps them (syncClosedTestRoles).
    const fromKey = testerHolderKey(from)
    const intoKey = testerHolderKey(into)
    let testerRolesMoved = 0
    let testerRolesDropped = 0
    for (const row of await tx.migrationRoleContact.findMany({ where: { holderKey: fromKey } })) {
      const mine = await tx.migrationRoleContact.findUnique({
        where: { actorType_actorId_holderKey: { actorType: row.actorType, actorId: row.actorId, holderKey: intoKey } },
        select: { id: true },
      })
      if (mine) {
        await tx.migrationRoleContact.delete({ where: { id: row.id } })
        testerRolesDropped += 1
      } else {
        await tx.migrationRoleContact.update({ where: { id: row.id }, data: { holderKey: intoKey, syswiseUserId: into } })
        testerRolesMoved += 1
      }
    }

    // Every other position B held (main or extra holder): the same person, now as A.
    const roles = await tx.migrationRoleContact.updateMany({ where: { syswiseUserId: from }, data: { syswiseUserId: into } })
    // B's browsers keep getting their positions' pushes, as A, who holds them now (STD-27).
    const push = await tx.pushSubscription.updateMany({ where: { syswiseUserId: from }, data: { syswiseUserId: into } })

    return { roles: roles.count, testerRolesMoved, testerRolesDropped, pushSubscriptions: push.count }
  })
}
