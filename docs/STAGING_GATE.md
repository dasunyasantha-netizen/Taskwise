# Staging gate in TaskWise

On staging, TaskWise must never message a real person who isn't on the team list. SysWise
owns the gate, the allow-list and the outbox page. This page only says how TaskWise is
connected. For everything else (the four conditions for a real send, the allow-list, the
outbox page, how to turn all sending off) read SysWise's `docs/STAGING_GATE.md`.

## Settings (server)

| Setting | Values | What it does |
|---|---|---|
| `PICKITI_ENV` | `production` (default when unset), `staging`, `local` | Only `staging` turns the gate on. Any other value stops the server from starting. |
| `SYSWISE_BASE_URL` | the SysWise address | Already used for sign-in. On staging, also where the gate is asked. |
| `SYSWISE_TASKWISE_SERVICE_KEY` | TaskWise's service key | Already used for sign-in. Sent as `X-Service-Key` to the gate. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | web push keys | Required on production and local, as before. Optional on staging. |

The server also refuses to start when `WEBAUTHN_ORIGIN`, `WEBAUTHN_RP_ID`,
`SYSWISE_BASE_URL`, `LETTER_OAUTH_CALLBACK`, `LETTER_FRONTEND_URL`, `VITE_API_URL`,
`VITE_SYSWISE_FRONTEND_URL` or the CORS origins name a host with a `staging` label (for
example `staging.example.test`) while `PICKITI_ENV` is not `staging`. Production's hosts,
`localhost` and IP addresses never trigger it. Code: `server/src/helpers/pickitiEnv.ts`,
called at the top of `server/src/index.ts`.

## What is gated

TaskWise sends one kind of message itself: **browser web push**
(`server/src/helpers/push.ts`, `sendPushToActor`). Every task and project notice goes
through it. On production and local it works exactly as before; the gate is never asked.

On staging, for each push:

1. Each saved browser subscription knows which SysWise account saved it
   (`PushSubscription.syswiseUserId`, set when someone turns on notifications). A
   TaskWise position can have several holders, so this is per person, not per position.
2. The gate (`server/src/helpers/stagingGate.ts`) is asked **once per person** with
   `channel: "push"` and that `user_id`, the title as `subject` and the text as `body`.
3. Only a clear `send` answer sends, to that person's browsers; the result is reported
   back. Anything else holds: `hold`, no answer within 3 seconds, a connection error, any
   status other than 200, a reply that isn't valid, or a missing `SYSWISE_BASE_URL` or
   service key.
4. A subscription with no known owner (not saved again since this change, or from an old
   password session) is held without asking: the gate can't check who it would reach.
5. Without VAPID keys the server still starts. Browsers can't subscribe then, so the gate
   is asked once for each SysWise account that holds the position (from
   `MigrationRoleContact`) as well as each subscription owner. The message shows in the
   outbox, but nothing is sent even on `send`; the result is reported as
   `provider_not_configured`.

A held push looks like success to TaskWise: the in-app notification is saved as usual and
the action carries on. TaskWise keeps no push log of its own.

**Not gated here:** the copy of each notice for the Pickiti phone app
(`sendToPickitiApp`, `POST /api/notifications/taskwise/` on SysWise). SysWise sends those
and gates them itself. Google Drive calls (letters, YSO certificates) don't message a
person and are not gated.

A test (`server/src/tests/noMessageBypass.test.ts`) fails if any other file imports a mail,
SMS or push library or calls a provider host directly.

## Test a push on staging

1. Make sure your SysWise account's verified phone or email is on the allow-list and the
   switch on `/manage/staging` is on (SysWise's document says how).
2. Open TaskWise from Pickiti on staging, signed in as yourself, and turn on notifications
   when it asks. Each time the dashboard opens with notifications allowed, the browser's
   subscription is saved again with the account signed in now, so a subscription saved
   before this change gets its owner on your next visit.
3. As another user, do something that notifies your position (assign it a task).
4. Open `/manage/staging` on SysWise staging: the push is listed with its decision. If it
   was `send`, it also arrives in your browser.

## Tests

```bash
cd server
npm run test:staging-gate   # no-bypass guard + staging gate tests (throwaway local database)
```
