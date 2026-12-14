# SS3 (TaskWise): staging must not point at the live site

Branch `dennis/fixed-addresses`, commit `b3adb73` (plus this report). Not pushed.

## What changed

| Change | File(s) |
|---|---|
| `display.js` loads from the page's own origin: `<script src="/pickiti/display.js">`. The built `dist/index.html` has exactly that address: no `/taskwise/` prefix, not bundled (Vite's "can't be bundled without type=module" message is the expected "left as is" notice). | `index.html` |
| Dev server forwards `/pickiti/display.js` to SysWise on `http://localhost:3100` (same one-line proxy as the App Kit template). `vite preview` (used by the e2e suites) inherits it. With SysWise stopped the script gets a quick 500 and the app opens as normal (checked: index 200; no app code uses display.js globals). With something on :3100 the file is forwarded (checked with a stand-in server). | `vite.config.ts` |
| No CSP exists. The service worker only precaches TaskWise's own build files, so it never names or caches `display.js`: no change needed. | `public/sw.js` (unchanged) |
| Back to Pickiti: `safeLauncherOrigin(value, pageOrigin = window.location.origin)` also accepts `https://staging.syswise.lk`, only when the page's own origin is exactly that (full-origin compare). Live and local rules are unchanged. A staging origin stored on staging is ignored by a live page, because the stored value is checked again on read. The fallbacks already used `window.location.origin` off localhost, so a staging page with nothing stored returns to staging. | `src/services/launchSource.ts` |
| Launcher protocol contract copied from SysWise's SS3 branch. Its git blob `f72584d` is identical to the one in `20261214_ss3_syswise`. The TaskWise check script now checks `same_origin_only` and the staging comparison in `launchSource.ts`, the same way SysWise's does. | `.syswise/api-contracts/pickiti-launcher-protocol.v1.json`, `.syswise/scripts/check-launcher-protocol-contract.mjs` |
| Support Access "Company Role Testing" link (Open / Copy / Share): a staging page now uses staging's own `/taskwise/?legacy=1&testing=1`. Everywhere else, local dev included, it still uses the live link, as before. | `src/components/ImpersonationPage.tsx` |
| Guard test: fails on a fixed `https://syswise.lk` / `www` / `//syswise.lk` in runtime code (frontend, server, HTML, configs, scripts). It skips only tests, docs, `*.md`, `.env.example`, `package-lock.json` and `.ai-workspace/`. The allow-list is explicit (file + allowed line + reason), and a stale entry also fails. It has 9 entries: canonical link, JSON-LD, the CORS allow-list, 2 env defaults, the testing link, the contract allow-list, an App Brain doc note and a deploy-script echo. | `server/src/tests/liveAddressGuard.test.ts` |
| Launcher unit test (8 cases): a live page refuses staging; a staging page accepts it; on live, staging and local pages, these are all refused: `https://staging.syswise.lk.evil.com`, `https://evil-staging.syswise.lk`, `http://staging.syswise.lk`, `:8443`, `:444`, `www.staging…` and `staging…@evil.com`; plus the stored-origin and fallback cases. | `tests/unit/launchSource.test.ts` (kept outside `server/src` so the server's `tsc` rootDir is untouched) |
| `npm test` (server, the repo's normal command) now ends with `npm run test:live-address`, which runs the guard, the launcher test and the contract check. | `server/package.json` |
| One paragraph of docs. | `PICKITI_INTEGRATION.md` |

`letterDrive.ts`: `callbackUrl()` returns `process.env.LETTER_OAUTH_CALLBACK` when it is set, so the environment can override it. No change made.

Production is unchanged. On `https://syswise.lk/taskwise/`, `/pickiti/display.js` resolves to the same URL as before. Live pages accept the same launcher origins. The testing link and the CORS list are the same.

## Results (logs in `.ai-workspace/solo/`)

| Check | Result |
|---|---|
| `npm run test:live-address` | guard 7 passed (230 files scanned, 11 allow-listed hits); launchSource 8 passed; contract OK |
| Guard catches the old address (put the old `display.js` tag back in `index.html`, then restored it) | fails as expected on `index.html:13` |
| `npm test` (server, local throwaway `taskwise_test` DB) | companyHelpers, taskFilters, deduction passed; companyOnboarding **80 passed, 2 failed (pre-existing, see below)**. The chain stops there, so I ran the rest one by one: fourLevelHierarchy 33, accountDeletion all, selfServeCompany 7, noMessageBypass 4, stagingGate 39, pushHolders 26 passed |
| Type check frontend / server | 0 errors / 0 errors |
| `npm run build` | OK; `dist/index.html` checked as above |
| Playwright letters | 9 passed |
| Playwright support | 6 passed, **1 failed (pre-existing)** |
| Playwright roles | **4 failed (pre-existing)** |

## Known failures that were there before

- `companyOnboarding.test.ts`: "Support access rejects a normal session token as step-up verification" (`403 == 401`) and "Passkey-verified support access is cross-company…" (`403 == 200`). These are the same 2 that SS2 reported. This change touches no server runtime code, so it cannot cause them.
- Playwright support: "shared logout during support clears the administrator backup". Playwright roles: the 4 `fixedRoles.spec.ts` tests. I ran both suites again on the unchanged base commit `d02c917` in a temporary worktree (since removed). The same 1 and the same 4 failed there.

## Environment-overridable defaults still pointing at `https://syswise.lk` (check staging's `.env`)

| Variable | Default | Where |
|---|---|---|
| `LETTER_OAUTH_CALLBACK` | `https://syswise.lk/taskwise-api/api/letters/drive/callback` | `server/src/helpers/letterDrive.ts:7` |
| `LETTER_FRONTEND_URL` | `https://syswise.lk/taskwise/` | `server/src/routes/letterRoutes.ts:205` |

These have no live default in code, but staging must set them to staging values: `SYSWISE_BASE_URL` (no default), `WEBAUTHN_ORIGIN` / `WEBAUTHN_RP_ID` (default localhost; sign-in rules, report only). `.env.production` has only `VITE_API_URL=/taskwise-api/api`, which is relative and therefore fine.

## Notes and questions

- The server CORS list (`server/src/index.ts`) is still a fixed list (`localhost:3500`, `localhost:3100`, `https://syswise.lk`). The order did not ask for TaskWise CORS to change. On staging the app and its API share one origin, so staging needs no CORS entry. I left it unchanged and allow-listed it in the guard.
- I installed the Playwright headless Chromium build 1243 into the user's Playwright cache, because the worktree's Playwright version needed it. Nothing else outside the worktree was changed.
- No questions for the owner.
