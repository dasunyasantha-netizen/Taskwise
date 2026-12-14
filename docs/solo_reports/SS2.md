# SS2: TaskWise connected to the staging gate

Branch `dennis/staging-gate`, commits `9e2044a` and `60f482d` (plus this report). Not pushed.

## First: one database change (nullable column)

`PushSubscription.syswiseUserId Int?`. Migration
`server/prisma/migrations/20261214120000_push_subscription_owner/migration.sql` contains
only `ALTER TABLE "PushSubscription" ADD COLUMN "syswiseUserId" INTEGER;`.

**Why there was no other way.** The gate lets a push through only when it knows whose
browser it is. A TaskWise subscription was stored against a *position* (`actorId`,
`actorType`) only, and one position can have several holders (`MigrationRoleContact`, one
row per holder) or a previous holder. Guessing the owner from the position's current
holder would be wrong in a dangerous way: after a role is reassigned, the former holder's
browser keeps its subscription for that position, so the gate would be asked about the new
holder (on the allow-list) and the push would land in the former holder's browser.
Recording who saved the subscription is the only certain link.

- It is set from the signed-in token (`req.user.syswiseUserId`) when a browser saves its
  subscription (`notificationController.savePushSubscription`). Old password sessions save
  `NULL`. The column is written on every environment but **read only on staging**.
- Existing rows stay `NULL`. The dashboard re-saves the browser's subscription every time
  it opens with notifications allowed (`src/hooks/usePWA.ts`), so rows get their owner on
  each person's next visit. Until then, staging holds them.
- `deploy.sh` runs `prisma migrate deploy`, so the column ships with the next deploy.

## What was built

| Part | File |
|---|---|
| `PICKITI_ENV` (`production` default, `staging`, `local`) and the start-up refusals, ported from SysWise's `envcheck.py` | `server/src/helpers/pickitiEnv.ts`, called at the top of `server/src/index.ts` before any route loads (checked in the compiled `dist/index.js`) |
| Gate client: `askStagingGate`, `reportStagingResult`, 3-second hard limit on the whole exchange (body included, even if the server ignores the abort), fail closed, never logs the text or key | `server/src/helpers/stagingGate.ts` |
| Web push gated at its lowest point | `server/src/helpers/push.ts` |
| Owner of each subscription | `prisma/schema.prisma`, the migration above, `controllers/notificationController.ts` |
| No-bypass guard | `server/src/tests/noMessageBypass.test.ts` |
| Tests | `server/src/tests/stagingGate.test.ts`; both added to `npm test` and as `npm run test:staging-gate` |
| Settings and how-to | `server/.env.example`, `docs/STAGING_GATE.md` |

Start-up refusal checks `WEBAUTHN_ORIGIN`, `WEBAUTHN_RP_ID`, `SYSWISE_BASE_URL`,
`LETTER_OAUTH_CALLBACK`, `LETTER_FRONTEND_URL`, `VITE_API_URL`, `VITE_SYSWISE_FRONTEND_URL`
and the CORS origins (moved into a `CORS_ORIGINS` constant in `index.ts`, same three values).

### How a push works now

- **Production / local / unset:** the same code as before. One database read
  (`PushSubscription.findMany`), every subscription is sent to, expired ones (404/410) are
  deleted, errors are swallowed. The only addition on the path is reading
  `process.env.PICKITI_ENV`. VAPID keys are set at load exactly as before, so missing keys
  still stop the server.
- **Staging:** subscriptions are grouped by `syswiseUserId`; the gate is asked **once per
  person** (`channel: push`, `user_id`, title as `subject`, text as `body`, cut to 300 /
  20,000 characters). Only `200` + `decision: "send"` + a numeric `id` sends, to that
  person's browsers, then the result is reported (`ok: true`, or `ok: false` with
  "push service answered 500" style text, never the message). Subscriptions with no owner
  are held without asking. A held push is silent success: the in-app notification is saved
  as before and the action carries on. TaskWise keeps no push log, so there is nothing to
  mark `held_on_staging` (the helper returns that status per subscription for tests).
- **Staging without VAPID keys:** the server starts. Browsers can't subscribe without a
  key, so the gate is asked for each SysWise holder of the position (from
  `MigrationRoleContact`) and each subscription owner. The push service is never called;
  a `send` answer is reported as `ok: false`, `provider_not_configured: ...`.

## Every sending path found

| Path | What it sends | Covered how |
|---|---|---|
| `helpers/push.ts` `sendPushToActor` | Browser web push | **Gated** (above). The only `web-push` import and the only `sendNotification` call in the repo (guard test). |
| `controllers/taskController.ts` `notifyActor` (21 call sites: assign, return, comment, progress, deadline extension, cancellation review, ...) | calls `sendPushToActor` | Gated through it |
| `controllers/projectController.ts` `updateProject` | calls `sendPushToActor` for each assignee | Gated through it |
| `helpers/push.ts` `sendToPickitiApp` → SysWise `POST /api/notifications/taskwise/` | Pickiti phone app notice (FCM, sent by SysWise) | **Not gated here**: SysWise's own gate covers it (`notifications.fcm.send`). Tests check it is still called on both production and staging. |
| `controllers/migrationContactController.ts` → SysWise `/api/auth/internal/taskwise-role-contact/` (also the 5-minute retry in `index.ts`) | Contact sync, not a message | Not a message. If SysWise sends anything as a result, SysWise's gate covers it. |
| `controllers/syswiseController.ts` → SysWise `/api/auth/launch-code/exchange/` | Sign-in exchange | Not a message |
| `helpers/letterDrive.ts`, `helpers/ysoDrive.ts` → Google Drive | Files | Not a message (order says don't gate) |
| `server/scripts/seed-yso-users.mjs`, `set-manager.mjs` | Call TaskWise's own API | Any push they trigger goes through `sendPushToActor` |
| In-app notifications (`notification.create` in company requests, YSO, letters, test sandbox) | Database rows, read in the app | Not a message to a device |
| `public/sw.js` `showNotification` | Shows a received push on the device | Not a sender |

Not found: email, SMS, WhatsApp, "send a test message" buttons, scheduled message jobs,
retries of pushes. The letter and test-sandbox workers don't send messages.

## Tests and results

All server suites were run in this worktree with packages installed here, each against its
own throwaway local database (`taskwise_staging_gate_test`, `taskwise_test`,
`taskwise_*_test`, `taskwise_sandbox_ss2_test`). Throwaway VAPID keys were generated per
run. Logs: `.ai-workspace/solo/suite-*.log`, `run-all-2.log`.

| Suite | Result |
|---|---|
| **New** `stagingGate.test.ts` | **39 passed** |
| **New** `noMessageBypass.test.ts` | **4 passed** |
| `npm test` chain: companyHelpers, taskFilters, deduction | passed |
| `companyOnboarding.test.ts` | 80 passed, **2 failed: pre-existing** (same 2 on the unchanged commit `3306c0a`) |
| fourLevelHierarchy / accountDeletion / selfServeCompany (rest of the chain, run one by one because the chain stops at the failure above) | 33 / all / 7 passed |
| test:support / test:roles / identityMigration | 15 / 20 / 16 passed |
| test:yso | 29 passed |
| test:yso:integration | **fails: pre-existing** (same `401 !== 403` on `3306c0a`) |
| test:letters (builds first) | 21 passed |
| testSandbox.test.ts (needs a live server: started on :4300 with the throwaway DB, then stopped) | passed (10 logins etc.) |
| Playwright e2e letters | 9 passed |
| Playwright e2e support | 6 passed, **1 failed: pre-existing** (same test fails on `3306c0a`) |
| Playwright e2e roles | **4 failed: pre-existing** (same 4 on `3306c0a`) |
| Server type check (`tsc --noEmit`) and build (`tsc`) | pass |
| Frontend build (`tsc && vite build`) | pass |

The baseline comparison ran on a clean export of `3306c0a` in `D:\tmp\ss2-baseline`
(deleted afterwards); logs kept as `.ai-workspace/solo/baseline-*.log`.

What the new tests prove:

- **Production / unset / local:** every subscription gets the push, the gate and the
  result address are never called, exactly one database query
  (`PushSubscription.findMany`, counted with a Prisma middleware), subscriptions without an
  owner are still served, 410 still deletes, a provider error is still swallowed, missing
  VAPID keys still stop web push loading.
- **Staging, `send`:** exact request (URL, `X-Service-Key`, body with `user_id`), the
  provider is called once, `{ok: true}` reported to `/<id>/result/`; provider failure
  reported as `ok: false`.
- **Staging, `hold`:** provider not called, no report, the Pickiti app notice still goes.
- **Once per person:** a position with two people and an unowned subscription asks the
  gate twice, sends only to the allowed person's two browsers, holds the unowned one.
- **Fail closed (nothing sent, no report):** connection error, 400, 401, 404, 500 (even
  with a `send` body), 503, non-JSON, `send` with no id, unknown decision, non-object
  reply, body that breaks while reading, missing address, missing key (gate not even
  called), no answer within 3 seconds (held after 2.9-4.5 s; also with a gate that ignores the
  abort), and any decision value other than exactly `send`.
- **Staging without VAPID keys** (separate process): loads, asks the gate (once per person,
  plus position holders when there are no subscriptions), never calls the provider,
  reports `provider_not_configured`.
- **Start-up:** unknown values refuse; a staging host in each checked setting refuses on
  unset/production/local and is accepted on staging; production's settings, `localhost`
  and IPs never refuse. The real `src/index.ts` was started three times: it refuses with
  `PICKITI_ENV=prodution`, refuses with a staging `WEBAUTHN_ORIGIN`, and starts with
  production's hosts.
- **Subscribing** records the signed-in account, moves to the next person on the same
  browser, and stores `NULL` for a password session.
- **Logs** never contain the message text or the service key.
- **Guard:** fails on a probe file importing `web-push` (checked by hand, then removed); a
  mutation that skipped the gate on staging made the staging tests fail (checked, reverted).

Not tested: a real SysWise gate (nothing may connect to a server; the contract is followed
from SysWise's doc and `views.py`), a real push service, and real browsers subscribing on
staging. No screen changed, so no screenshots.

## Existing tests changed

None. `server/package.json` gained the two new files at the end of `npm test` and a new
`test:staging-gate` script.

## Settings staging needs (TaskWise server)

- `PICKITI_ENV=staging`
- `SYSWISE_BASE_URL` = the staging SysWise address
- `SYSWISE_TASKWISE_SERVICE_KEY` = TaskWise's service key **registered on the staging
  SysWise** (the gate records the app from the key)
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_EMAIL`: optional. Use a staging-only
  pair, never production's. Without them pushes are only recorded in the outbox.
- `WEBAUTHN_ORIGIN`, `WEBAUTHN_RP_ID`, `LETTER_*` set to the staging hosts as needed.
- Run `prisma migrate deploy` on the staging database (adds the column).

## Questions for Dasun

1. **Existing privacy gap on production (not changed here):** when a role is reassigned,
   the former holder's browser subscriptions for that position are not removed, so the
   former holder keeps getting that position's task pushes. Staging is safe (it asks about
   the subscription's owner), but production isn't. Should a separate order delete or
   reassign subscriptions on reassignment (or only send to subscriptions whose
   `syswiseUserId` still holds the position)?
2. Subscriptions with no known owner are held on staging **without** an outbox entry (the
   gate needs a recipient). Is that acceptable, or should they be offered to the gate
   another way?
3. CORS origins are fixed in code (`localhost:3500`, `localhost:3100`, `https://syswise.lk`).
   If staging TaskWise is served from a different origin than its API, its origin has to be
   added. How will staging be hosted?
4. The frontend has no `PICKITI_ENV` of its own; `VITE_*` hosts are checked only if they
   happen to be in the server's environment. Is that enough?
5. Pre-existing failures to look at separately: 2 support-access tests in
   `companyOnboarding.test.ts`, `ysoIntegration.test.ts` (`/dashboard` now 401 instead of
   403), 1 support and 4 roles Playwright tests, and schema drift (`Company.workspaceId`
   foreign key, `ImpersonationSession` foreign key name) between the migrations and
   `schema.prisma`. None involve push.
6. Minor: `notifyActor` fires the push from inside some database transactions (as on
   production today), so a push can go out for a change that is later rolled back. The
   gate's own record is unaffected (separate system). Leave as is?
