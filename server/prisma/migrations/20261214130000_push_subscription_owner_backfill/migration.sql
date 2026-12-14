-- TW1: a browser push now goes only to a subscription whose owner ("syswiseUserId")
-- still holds the position. Existing subscriptions were saved before owners were
-- recorded, so they have none and would go quiet until their next visit (the dashboard
-- saves the subscription again on every visit). Give them their owner only where it is
-- certain that the position's one holder saved it. Every other row stays NULL.
-- Changes only "PushSubscription"; on an empty database it changes nothing.
UPDATE "PushSubscription" s
SET "syswiseUserId" = c."syswiseUserId"
FROM "MigrationRoleContact" c
WHERE s."syswiseUserId" IS NULL
  -- The position's main holder, linked to a SysWise account, in the same company.
  AND c."actorType" = s."actorType" AND c."actorId" = s."actorId" AND c."workspaceId" = s."workspaceId"
  AND c."holderKey" = '' AND c."syswiseUserId" IS NOT NULL
  -- ...and the only holder row the position has.
  AND NOT EXISTS (SELECT 1 FROM "MigrationRoleContact" o
                  WHERE o."actorType" = s."actorType" AND o."actorId" = s."actorId" AND o.id <> c.id)
  -- Never reassigned (a reassignment raises the version and sets legacyAccessRevokedAt;
  -- a merged Chairman position also has legacyAccessRevokedAt).
  AND c."assignmentVersion" = 1 AND c."legacyAccessRevokedAt" IS NULL
  -- Saved after the holder row existed. createdAt is when the browser first subscribed;
  -- moving it to this position later only makes the real save time later still.
  AND s."createdAt" >= c."createdAt"
  -- Saved after password and support-access sessions could no longer save one: Pickiti-only
  -- sign-in (commit 3285222, 2026-10-05) ended every password session by midnight
  -- Asia/Colombo. 2026-10-06 00:00 Asia/Colombo = 2026-10-05 18:30 UTC.
  AND s."createdAt" >= TIMESTAMP '2026-10-05 18:30:00'
  -- No extra holder was ever removed from the position...
  AND NOT EXISTS (SELECT 1 FROM "AuditLog" a
                  WHERE a.event = 'ROLE_HOLDER_REMOVED'
                    AND a.payload->>'targetType' = s."actorType" AND a.payload->>'targetId' = s."actorId")
  -- ...and no extra holder (including closed-test testers, whose rows are removed without
  -- an audit entry) ever signed in to it: their sign-ins are logged as "<role> — <name>".
  AND NOT EXISTS (SELECT 1 FROM "LoginLog" l
                  WHERE l."workspaceId" = s."workspaceId" AND l."actorId" = s."actorId"
                    AND l."actorType" = s."actorType" AND l."actorName" LIKE '% — %')
  -- Not the made-up test company (password sessions) or the closed-test company (testers).
  AND s."workspaceId" <> 'taskwise-company-testing-v1'
  AND NOT EXISTS (SELECT 1 FROM "Company" co WHERE co."workspaceId" = s."workspaceId" AND co.prefix = 'PKTEST');
