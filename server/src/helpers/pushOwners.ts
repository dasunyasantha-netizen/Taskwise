import prisma from '../prisma'
import { TEST_WORKSPACE } from './testSandbox'

// A browser push for a position goes only to browsers saved by someone who still holds it.
// Kept apart from push.ts (which loads web-push and the VAPID keys) so the role screens can
// clean up without loading the push service.

export type PushTarget = { actorType: string; actorId: string }
type Owned = { syswiseUserId?: number | null; workspaceId: string }

/**
 * Who holds the position now: the SysWise accounts on its MigrationRoleContact rows, in one
 * query. A Chairman personnel record merged into the management role (isRoleAlias) has no
 * holders of its own: its holders, and their browsers, are the management role's.
 */
export async function currentHolders(actorId: string, actorType: string): Promise<{ target: PushTarget; holders: number[] }> {
  const rows = await prisma.$queryRaw<Array<{ actorType: string; actorId: string; syswiseUserId: number | null }>>`
    SELECT t."actorType", t."actorId", c."syswiseUserId"
    FROM (
      SELECT COALESCE(r."directorId", ${actorId}) AS "actorId",
             CASE WHEN r."directorId" IS NULL THEN ${actorType} ELSE 'director' END AS "actorType"
      FROM (SELECT 1) AS one
      LEFT JOIN "WorkspaceRole" r ON ${actorType} = 'personnel' AND r."personnelId" = ${actorId}
        AND r."directorId" IS NOT NULL
        AND EXISTS (SELECT 1 FROM "Workspace" w WHERE w.id = r."workspaceId" AND w."roleBasedIdentity")
    ) t
    LEFT JOIN "MigrationRoleContact" c
      ON c."actorType" = t."actorType" AND c."actorId" = t."actorId" AND c."syswiseUserId" IS NOT NULL`
  const holders = [...new Set(rows.flatMap(r => r.syswiseUserId === null ? [] : [Number(r.syswiseUserId)]))]
  return { target: { actorType: rows[0].actorType, actorId: rows[0].actorId }, holders }
}

/**
 * A subscription may get the position's push only if the account that saved it holds the
 * position now. An unknown owner (saved before owners were recorded, or by a password
 * session) gets nothing, except in the made-up test company where password sessions remain.
 */
export function savedByHolder(sub: Owned, holders: number[]): boolean {
  if (typeof sub.syswiseUserId === 'number') return holders.includes(sub.syswiseUserId)
  return sub.workspaceId === TEST_WORKSPACE
}

/**
 * Someone stopped holding a position: remove the browsers they saved for it. Other holders
 * keep theirs, as does the same person on other positions (or on another row of this one).
 * Best effort: the send-time check above already stops their pushes, so a failure here
 * never blocks the change that caused it.
 */
export async function dropFormerHolderSubscriptions(actorType: string, actorId: string, syswiseUserId: number | null | undefined): Promise<void> {
  if (typeof syswiseUserId !== 'number') return
  try {
    if (await prisma.migrationRoleContact.count({ where: { actorType, actorId, syswiseUserId } })) return
    await prisma.pushSubscription.deleteMany({ where: { actorType, actorId, syswiseUserId } })
  } catch {
    console.error('[push] could not remove a former holder\'s browser subscriptions; pushes to them are still blocked at send time')
  }
}
