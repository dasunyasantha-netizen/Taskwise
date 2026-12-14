# TW1: TaskWise pushes go only to people who still hold the role

Branch `dennis/push-current-holder` (from `dennis/staging-gate`), commits `1bcb1b2` and
`bb95192` plus this report. Not pushed, not deployed.

**Before deploying, Dasun must confirm one date in the migration (question 1).**

## What changed

| Part | File |
|---|---|
| Holder lookup, send-time rule, former-holder clean-up (no `web-push` import, so the role screens can use it without loading VAPID keys) | `server/src/helpers/pushOwners.ts` (new) |
| Every push filtered before sending; on staging, filtered first and then the gate is asked | `server/src/helpers/push.ts` |
| Clean-up on reassignment (`reassigned` is true) and on extra-holder removal | `server/src/controllers/migrationContactController.ts` |
| Clean-up on account closed / purged | `server/src/helpers/accountDeletion.ts` |
| Owner backfill (new migration; the SS2 one is untouched) | `server/prisma/migrations/20261214130000_push_subscription_owner_backfill/migration.sql` |
| Tests | `server/src/tests/pushHolders.test.ts` (new); `npm test` runs it, also `npm run test:push-holders` |

No screen changed.

### The rule at send time (every environment)

`sendPushToActor` now:

1. reads the position's current holders in **one** query (`currentHolders`): the
   `syswiseUserId`s on its `MigrationRoleContact` rows;
2. reads the position's subscriptions (as before) and keeps only those whose
   `syswiseUserId` is one of those holders (`savedByHolder`);
3. sends to what is left (production/local), or hands what is left to the staging gate
   (staging, unchanged otherwise). Without VAPID keys on staging, the gate is still asked
   about the holders (same list, no extra query).

- Unknown owner (`NULL`): not sent, row kept. Exception: subscriptions in the test company
  (`TEST_WORKSPACE`) are sent as before. (On staging the gate still holds them because it
  can't check an unknown owner; that is SS2 behaviour, not changed.)
- Holder lookup fails: the `try` around the send catches it and nothing is sent. The task
  action, the in-app notification and `sendToPickitiApp` are not affected.
- Two queries per push instead of one (`$queryRaw` holder lookup + `PushSubscription.findMany`),
  whatever the number of subscriptions or holders. The lookup uses the
  `(actorType, actorId, holderKey)` unique index and `WorkspaceRole.personnelId`'s unique index.

### Clean-up

`dropFormerHolderSubscriptions(actorType, actorId, syswiseUserId)` deletes that person's
subscriptions **for that position only**, and only if they no longer hold any row of it.
Other holders keep theirs; the same person keeps theirs on other positions. It is best
effort: a failure is logged (generic text, no ids) and the reassignment/removal carries on;
the send-time rule still blocks the left-over row.

- Reassignment: the former holder's id is read from `previous` (loaded before the upsert
  clears it).
- Extra holder removed: from the deleted row.
- Account closed / purged: all of that person's subscriptions. Here the error is not
  swallowed: the webhook answers 500 and SysWise retries until it succeeds (both steps
  repeat safely).

## The migration: exact conditions and why each is safe

It is one `UPDATE "PushSubscription"`. It sets the owner to the holder row's
`syswiseUserId` only when **all** of these hold, and touches no other table. On an empty
database it changes nothing (tested).

| # | Condition | Why |
|---|---|---|
| 1 | subscription has no owner yet | never overwrites a known owner |
| 2 | holder row is the position's main row (`holderKey = ''`) with a `syswiseUserId`, same `actorType` + `actorId` **and same `workspaceId`** | order's condition; workspace match added as a cheap consistency check |
| 3 | it is the position's **only** `MigrationRoleContact` row | order's condition: no other holder could have saved it |
| 4 | `assignmentVersion = 1` and `legacyAccessRevokedAt IS NULL` | order's condition. Every number/email change goes through `assignMigrationContact`, which raises the version and sets `legacyAccessRevokedAt`; a merged Chairman position also has `legacyAccessRevokedAt`. The main row (`holderKey ''`) is never deleted and recreated by any code path (checked every writer below). |
| 5 | subscription `createdAt >=` holder row `createdAt` | order's condition. Note: `createdAt` is when the browser **first** subscribed; a later save that moves the row to another position keeps the old `createdAt`. That only makes the real save time later, so the condition stays safe. |
| 6 | **added:** subscription `createdAt >= 2026-10-05 18:30 UTC` (2026-10-06 00:00 Colombo) | Conditions 3-5 assume only the holder could be signed in to the position after the holder row existed. Not true before Pickiti-only sign-in: anyone with the position's password (e.g. the previous person in a seat that a director then assigned to a new phone) and support access (`b43a453`, 2026-10-04, stopped support saving) could save a subscription. Pickiti-only sign-in is commit `3285222` (2026-10-05 12:58 +0530); sessions also end at Colombo midnight. **This assumes it was deployed to production on 2026-10-05.** See question 1. |
| 7 | **added:** no `LoginLog` row for the position with `actorName LIKE '% — %'` | Extra holders sign in as `"<role> — <name>"`. That catches closed-test testers, whose `tester-<id>` rows are deleted without an audit entry when they leave the tester list, so conditions 3 and 8 can't see them. |
| 8 | no `ROLE_HOLDER_REMOVED` audit entry for the position | order's condition |
| 9 | **added:** not the test company (`taskwise-company-testing-v1`, password sessions) and not the closed-test company (`Company.prefix = 'PKTEST'`, testers) | those positions have had other people in them. If `TASKWISE_CLOSED_TEST_PREFIX` is set to something else on production, condition 7 still covers testers who signed in. |

Writers of `MigrationRoleContact` checked: `migrationContactController` (first collection,
assign/reassign, add/remove holder, sync), `syswiseController` (launch exchange sets
`syswiseUserId` only when the version matches; tester rows; self-serve company),
`companyRequestController` (admin director), `accountDeletion` (unlinks),
`migrateFixedRoles` (alias), `migrateNyscRoles` (sync only), and the 5-minute retry.

Can the holder row's `syswiseUserId` change to a **different** person without a version
change? Only through SysWise's answer to the sync or the launch exchange. I read SysWise's
code (read only, `authentication/taskwise.py`): it links a role to an immutable user id and
re-links only when the phone/email or version changes; a closed or purged account keeps the
link (so a recycled number can't inherit it) and is reported as `null`, which TaskWise then
stores. So no. Residual: if a SysWise user row were hard-deleted by an admin (FK
`SET_NULL`), SysWise would link the role to whoever has the phone next. Purge anonymises
rather than deletes, so this needs manual admin action.

## Check and report only

**Aliases (`isRoleAlias`, `migrateFixedRoles.ts`): fixed.** Yes, pushes go to an actor id
whose holders are stored under another id: a merged Chairman personnel record
(`WorkspaceRole` with `directorId`) still receives `notifyActor` calls (tasks assigned to
it, approvals by it), and its in-app notifications are shown to the management role's
holders (`personnelRoleId`). Its browser pushes only reached subscriptions under the
personnel id. Since the merge, nobody can sign in to that id, so those subscriptions are
old, have no owner, and could belong to a former Chairman. The new rule would silence them
all, and a current Chairman whose browser row was still there would lose those pushes.
`currentHolders` now resolves an alias to the management role in the same query: holders
and subscriptions are the management role's (tested: both Chairman holders get it, old
rows under the personnel id get nothing). That is also a small improvement: today a
Chairman who has opened TaskWise since the merge gets no browser push for these at all.
Not changed: `sendToPickitiApp` still sends the personnel id. SysWise has that alias
synced as inactive, so the Pickiti app gets nothing for these (question 3).

**`sendToPickitiApp` while `syncStatus` is `PENDING`.** SysWise picks phones from its own
`TaskwiseRoleContact` (active, linked user). A reassignment calls `syncMigrationContact`
straight away; if that succeeds, SysWise unlinks the former holder at once. If it fails
(SysWise down, 8-second timeout, non-2xx), SysWise still has the former holder linked and
**they keep getting the position's Pickiti phone notices** until a retry succeeds. Retries
run at start-up and every 5 minutes over the 1000 contacts with the oldest `updatedAt`
(all contacts, not just pending ones). The reassigned row was just updated, so it is last
in line: with more than 1000 contacts it waits for later rounds. So: about 5 minutes after
SysWise is reachable again, longer with more than 1000 contacts, and no limit while
SysWise stays unreachable. Worse case found: `removeRoleHolder` deletes the row and then
syncs once (`removed = true`). If that one call fails, nothing retries it, and **the
removed extra holder keeps getting the Chairman role's Pickiti notices indefinitely**. Not
fixed here (order).

**Support access** still can't save a subscription (`savePushSubscription` answers 403;
tested again) and so never receives one. The admin's own SysWise id is not a holder, so
even a planted row would be filtered.

## Tests and results

All runs used throwaway local databases (`taskwise_push_holders_test`,
`taskwise_push_owner_migration_test`, the existing suites' own `taskwise_*_test`
databases, `taskwise_sandbox_tw1_test`). The database host came from the main checkout's
`.env` and was never printed. VAPID keys were generated fresh for each run. Logs are in
`.ai-workspace/solo/` (`suite-*.log`, `suites-summary.txt`, `ph-2.log`, `mut-*.log`), which
is not committed.

**New: `pushHolders.test.ts`: 26 passed.** 12 send cases × (`PICKITI_ENV` unset, `staging`),
plus a log check and the migration test:

- The current holder gets it, with exactly two queries for several browsers.
- After a real reassignment (`assignMigrationContact`), the former holder's browsers are
  deleted and get nothing. The new holder gets it once they subscribe.
- A former holder's row left in place on purpose gets nothing.
- Clean-up made to fail: the reassignment still answers 200, the version is raised and
  the new holder is linked. The left-over row gets nothing.
- Someone who lost one position still gets the other's pushes, and that row is kept.
- An old session of the former holder is refused by `authenticateToken` (401) before
  `savePushSubscription` runs, and nothing is saved. Control: the new holder's session passes.
- Support access: 403 on save, nothing saved, nothing received.
- Three Chairman holders (main + 2 extra via `addRoleHolder`): all get it, with one holder
  query. `removeRoleHolder` deletes the removed holder's browser; the others are kept.
  A planted row of the removed holder gets nothing.
- Merged Chairman personnel id: goes to the management role's current holders. Old rows
  under the personnel id (no owner, or a former person) get nothing.
- `NULL` owner: not sent. Test company: the `NULL` row is sent (unset). On staging the gate
  holds it as before; the test checks the "held … no known SysWise owner" warning. A
  non-holder's row in the test company is not sent.
- Holder lookup made to fail, through the real `assignTask`: 200 `{success: true}`, task
  `ASSIGNED`, in-app notification saved, Pickiti app notice sent, no push, gate not asked.
- Account closed (`handleDeletion`): all of that person's rows on 3 positions are gone,
  they are unlinked, nothing is sent to them, and the other holders are unaffected.
- On staging every case also checks that the gate is asked only about the owners of the
  browsers that were sent to (filter first, then gate).
- Migration (its own database): changes 0 rows on an empty database. With one row per
  condition (16 cases: certain ×2 browsers, two holder rows, holder without account,
  version 2, legacy access revoked, subscribed before holder row, subscribed before
  Pickiti-only, holder-removed audit, extra-holder sign-in, only row is an extra holder,
  other company, test company, closed-test company, no holder row, already owned), exactly
  the 2 certain rows get an owner and the already-owned one is untouched.
  `MigrationRoleContact`, `AuditLog`, `LoginLog`, `Company` and `Workspace` are unchanged
  (md5 of every row before and after). A second run changes 0 rows.
- The message text never appears in the log.

**Mutation checks** (each reverted; the file stops at its first failure): sending without
the filter → fails at the 3rd test; no clean-up on reassignment → fails at the 2nd;
migration without the date condition → the migration test fails; migration without the
sign-in condition → the migration test fails.

| Suite | Result |
|---|---|
| **New** `pushHolders.test.ts` | **26 passed** |
| `stagingGate.test.ts` (expectations changed, see below) | 39 passed |
| `noMessageBypass.test.ts` | 4 passed. It first failed because the new test imports `web-push` to mock it, so the test was added to the guard's list of mocking tests (commit `bb95192`). Production files are still guarded. |
| companyHelpers / taskFilters / deduction / accountDeletion | passed |
| `companyOnboarding.test.ts` | 80 passed, **2 failed: the same 2 known support-access tests as SS2** |
| fourLevelHierarchy / selfServeCompany | 33 / 7 passed |
| test:support / test:roles / identityMigration | 15 / 20 / 16 passed |
| test:yso (`ysoRules`) | 29 passed |
| test:yso:integration | **fails: known**, the same `/dashboard` `401 !== 403` as SS2 |
| test:letters (builds first) | 21 passed |
| `testSandbox.test.ts` (live server on :4300 with its throwaway DB, then stopped) | passed (10 logins, role scope, …, real-company isolation) |
| Server type check (`tsc --noEmit`) and build (`tsc`) | pass |
| Frontend build (`tsc && vite build`) | pass |

The known-failure list has not grown. Playwright end-to-end suites were not run: the order
asks for the server tests and both builds, and no screen changed.

## Existing tests changed

Only expectations in `server/src/tests/stagingGate.test.ts` (SS2), each made wrong by this
order:

- Production/local/unset loop: "every subscription gets the push … one database read"
  became "every current holder's subscription … two database reads". Expected browsers
  `[1,2,3,4]` → `[1,2,3]` (4 has no owner); queries `['PushSubscription.findMany']` →
  `['undefined.queryRaw', 'PushSubscription.findMany']` (the holder lookup; Prisma middleware
  logs raw queries with model `undefined`); "subscriptions with no known owner are still
  served on production" → not served (`pushes.length` 1 → 0).
- "staging with VAPID keys: a holder without a subscription is not asked": query list as above.
- Fixtures added (not changed): holder rows for `actor-shared` (501, 502) and
  `actor-expiring` (501), so the existing send tests still have current holders.

- `server/src/tests/noMessageBypass.test.ts`: `pushHolders.test.ts` added to `MOCKS`, the
  list of test files allowed to import `web-push` to mock it, next to `stagingGate.test.ts`.
  The guard on production files is unchanged.

No test was removed or weakened. `server/package.json`: the new file is added at the end of
`npm test`, plus `test:push-holders`.

## Not tested

- A real push service, a real SysWise or gate, real browsers (all mocked; no network).
- The migration on a copy of production data (only on a throwaway database built from the
  migrations with one row per condition).
- Condition 6's date against the real deploy date (question 1).
- Pickiti app delivery (SysWise side).

## Questions for Dasun

1. **Deploy date of Pickiti-only sign-in.** The backfill only trusts subscriptions created
   from 2026-10-06 00:00 Colombo, assuming commit `3285222` ("Make Pickiti the only way to
   sign in", 2026-10-05) went live on production that day. If it went live later, change
   the timestamp on that line of the migration to the midnight (Colombo) after the real
   deploy **before** deploying. If you are unsure, a later date is always safe (more people
   wait until their next visit).
2. `removeRoleHolder` syncs the removal to SysWise once, with no retry. A failed call leaves
   the removed holder getting Pickiti phone notices indefinitely. Should a separate order
   add a retry (e.g. keep a tombstone row until SysWise confirms)?
3. Notifications to a merged Chairman personnel record now reach the management role's
   browsers. Should `sendToPickitiApp` also send them to the management role (today
   SysWise has the alias as inactive, so phones get nothing)?
4. When a closed-test tester leaves the tester list, their `tester-<id>` rows are deleted
   without an audit entry, and their subscriptions are not deleted (the send-time rule
   blocks them). Delete them there too?
