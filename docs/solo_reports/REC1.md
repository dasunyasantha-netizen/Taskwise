# REC1: TaskWise "Applications" (recruitment forms with a public link)

Branch `dennis/recruitment-applications` (from `origin/main` d9816be). Commits `bf3bc5a`,
`77645d2`, `e60574c`, `8ba0302`, `da1d4ca`, `498c406`, plus this report. Not pushed, not
merged, not deployed. No real company was created and the feature is on nowhere real.

**Before go-live, Claude needs to check one production setting that is not in this repo:** the
nginx `location` for `/taskwise-api/` must allow 10 MB uploads (`client_max_body_size 11m;` or
more) and must send `X-Forwarded-For $proxy_add_x_forwarded_for` (the per-IP throttle trusts only
the last entry). Without the first, file uploads over nginx's default 1 MB fail with 413.

## What was built

| Part | Where |
|---|---|
| Feature key `recruitment_applications`, catalog name "Applications (recruitment forms)" | `server/src/helpers/features.ts` |
| Data model (add-only migration `20261220120000_recruitment_applications`) | `server/prisma/schema.prisma`, `server/prisma/migrations/…` |
| Validation, NIC normalising, keyed hashes, magic-byte check, tokens/references, CSV | `server/src/helpers/recruitment.ts` |
| Freelancer Registration template (10 sections, `[Company Name]` filled) | `server/src/helpers/recruitmentTemplates.ts` |
| Public API + owner API + hourly cleanup | `server/src/controllers/recruitmentController.ts`, `server/src/routes/recruitmentRoutes.ts`, `server/src/index.ts` |
| Public form page `/taskwise/apply/<token>` (rendered before any SSO/session code) | `src/App.tsx`, `src/components/applications/PublicApplicationPage.tsx`, `ApplicationForm.tsx` |
| Owner pages: list, builder (+ preview), dashboard (share box, QR, cards, list, detail, bulk, export, delete) | `src/components/applications/*` |
| Menu entry **Applications** (clipboard icon), sidebar and phone "More", only with the feature | `src/components/DirectorDashboard.tsx` |
| Page chrome in Sinhala and Tamil (198 strings, 0 missing) | `src/i18n/applications.ts`, merged in `src/i18n/Language.tsx` |
| Server tests (35) | `server/src/tests/recruitment.test.ts` (`npm run test:recruitment`, also in `npm test`) |
| Local demo API (throwaway DB, sample data) + screen tests (7) | `server/src/scripts/recruitmentDemo.ts`, `tests/e2e/applications.spec.ts`, `playwright.applications.config.ts` |
| Docs + owner guide (en/si/ta) | `docs/recruitment-applications.md` |

New dependency: `qrcode-generator` 2.0.4 (MIT, runs in the browser; no QR web service).

### Decisions and differences from the suggested shape

* **Two extra tables.** `RecruitmentUniqueValue` holds the "must be unique" hashes with a
  database unique index per form and question, so two applications with the same NIC sent at the
  same moment can't both be stored (a column on the response could not guarantee that).
  `RecruitmentFormView` remembers, per manager (director alias + named holder), when they last
  opened each application: that drives the "*n* new" badges.
* **Hashes are keyed** (HMAC with `RECRUITMENT_HASH_SECRET`, else `JWT_SECRET`) and include the
  form id, so a NIC can't be matched across forms or companies, and IPs are never stored raw.
* **Owner API without the feature answers 403** (the existing `requireFeature` convention);
  another company's form/submission/file ids answer **404**. The public link answers the same
  404 for unknown, regenerated, deleted, feature-off and non-ACTIVE companies.
* **Pending uploads** (not attached to a sent application) are deleted after 24 h both lazily on
  every upload and by an hourly timer. **Deleted applications** stop at once and are purged with
  all submissions, files and history after 30 days (restorable by a DB admin until then).
* **Export follows the selected card** (all, or one status). Removed questions appear as extra
  columns marked "(removed)", so no stored answer is lost from the export.
* **Support Access**: reads work; viewing never clears the owner's "new" badges; changes are
  allowed and audited as elsewhere (`IMPERSONATION_ACTION`), i.e. the existing rule is unchanged.
* The public page header is **not sticky** so that, with the phone keyboard open or at 200 %
  text, the space goes to the form. Sheets and dialogs use the existing global keyboard-safe
  helper (`src/lib/keyboardSafe.ts`, installed in `main.tsx` before the app renders).
* No in-app user guide exists in TaskWise, so the owner guide (en/si/ta) is in
  `docs/recruitment-applications.md`.

## Results

### New tests

* **Server, 35/35 pass** (throwaway DB `taskwise_recruitment_test`, dropped and re-created each
  run): feature catalog; owner API refused without the feature / without a token; template fills
  the company name (10 sections, unique ids); token 256-bit URL-safe (2000 tokens, all 64
  characters seen); public form hides owner-only fields; unknown/malformed token same 404;
  server re-validation (required, NIC, mobile, email, option ids, checkboxes, consent, date,
  number, custom pattern); unsafe patterns refused; eligibility "No" stores nothing; valid
  submission with reference and list columns; one per NIC (old and new formats match); magic
  bytes (renamed .exe, HTML, SVG refused; PDF/JPEG/PNG/WebP accepted); 10 MB and per-question
  size; file count; 60 MB total; upload secret (wrong secret, other form, reuse) refused; pending
  expiry 24 h; honeypot; throttle; 256 KB body cap; counts, new badge, masked NIC, search; status
  changes update counts + history + audit; file view/download headers and logging; **company B
  can't read or change company A's forms, submissions, files or export**; CSV BOM and formula
  safety; editing keeps old snapshots; regenerated link; feature off / company not ACTIVE → 404;
  Support Access doesn't clear badges; **Free-plan seat count unchanged by applicants**; delete
  needs the exact title, link stops, purge after 30 days; NIC helpers.
  Log: `.ai-workspace/solo/full-run/recruitment.log` (not committed).
* **Screens (Playwright), 7/7 pass** against the real API on the throwaway demo DB:
  eligibility stop (nothing stored, count unchanged); full 10-section application with a PDF
  upload → `APP-xxxxx` and counts +1; Sinhala and Tamil at 200 % text in dark (no sideways
  scroll); owner list, dashboard, detail, QR, builder, preview at 390 and 1440 px; a submitted
  name `<b>Sample</b> <img src=x onerror=alert(1)> Tester` shows as plain text and no `<img
  src=x>` or `<b>` element exists (list, detail); status change updates cards and history, note
  field cleared; card filter + bulk change; CSV has the BOM and all rows; owner dashboard and
  detail at 200 % text in dark (status buttons stay inside the panel).

### Full run (this branch)

| Suite | Result |
|---|---|
| companyHelpers, taskFilters, deduction, accountDeletion | pass |
| fourLevelHierarchy | 33 passed |
| selfServeCompany | 7 passed |
| noMessageBypass | 4 passed |
| stagingGate | 39 passed |
| pushHolders | 26 passed |
| **recruitment (new)** | **35 passed, 0 failed** |
| liveAddressGuard / launchSource / launcher contract | 7 / 8 passed / ok |
| supportAccess | 15 passed |
| fixedRoles | 20 passed |
| identityMigration | 16 passed |
| ysoRules | 29 passed |
| letters (build + integration) | 21 passed |
| server `tsc --noEmit`, frontend `tsc && vite build` | clean |
| e2e letters | 9 passed |
| **e2e applications (new)** | **7 passed** |
| companyOnboarding | 80 passed, **2 failed** (known on main) |
| ysoIntegration | **fails 401 vs 403** (known on main) |
| e2e support | 6 passed, **1 failed** (known on main) |
| e2e roles | **4 failed** (known on main) |

Known failures, left alone as asked, all the same on `origin/main`:
companyOnboarding "Support access rejects a normal session token as step-up verification" and
"Passkey-verified support access is cross-company, audited, and immediately revocable";
ysoIntegration `401 !== 403`; e2e support "shared logout during support clears the administrator
backup"; e2e roles "one Chairman role displays management access…", "Director creates another
role…", "assignment form uses country selection…", "Director adds, lists and removes a named
holder…". I re-ran the support and roles e2e on a temporary `origin/main` worktree: the same 1
and 4 tests fail there (`.ai-workspace/solo/full-run/main-e2e-*.log`).
Not run: `testSandbox.test.ts` (writes to the local dev DB; not part of `npm test`).

## Screenshots (`docs/solo_reports/REC1/`, sample data only)

Public form, phone 390 px: `public-390-section1.jpg`, `public-390-validation.jpg`,
`public-390-eligibility-stop.jpg`, `public-390-section3.jpg`, `public-390-file-upload.jpg`,
`public-390-thank-you.jpg`, `public-390-si-200pct-dark.jpg`,
`public-390-si-200pct-dark-questions.jpg`, `public-390-ta-200pct-dark.jpg`.

Owner, phone 390 px: `owner-390-list.jpg`, `owner-390-dashboard.jpg`, `owner-390-detail.jpg`,
`owner-390-qr.jpg`, `owner-390-builder.jpg`, `owner-390-builder-question.jpg`,
`owner-390-builder-end-here.jpg`, `owner-390-preview.jpg`, `owner-390-dashboard-200pct-dark.jpg`,
`owner-390-detail-200pct-dark.jpg`.

Owner, desktop 1440 px: `owner-1440-list.jpg`, `owner-1440-dashboard.jpg`,
`owner-1440-detail.jpg`, `owner-1440-qr.jpg`, `owner-1440-builder.jpg`,
`owner-1440-builder-question.jpg`, `owner-1440-builder-end-here.jpg`, `owner-1440-preview.jpg`,
`owner-1440-status-history.jpg`, `owner-1440-bulk-select.jpg`.

The export is a file, not a screen: the e2e test checks its bytes (BOM, header, every row).
The **Share** button appears only where the browser has the Web Share API (phones), so it is not
in the headless screenshots.

## Open points

1. **nginx** (above): `client_max_body_size` ≥ 11m and `X-Forwarded-For` for `/taskwise-api/`.
2. Server messages that contain numbers (e.g. "Each file must be 4 MB or smaller" for a
   question with its own limit) are translated only for the default 10 MB / 60 MB values; the
   browser checks the same rules first in the applicant's language, so applicants normally never
   see them.
3. `RECRUITMENT_HASH_SECRET` is optional. If it is set later, "must be unique" checks restart for
   applications received before the change (documented).

## Deploy steps for Claude (owner-only)

1. Merge, then on the server `npx prisma migrate deploy` (add-only migration).
2. Confirm the nginx settings above.
3. Create **Sri Lanka Youth Services Private Limited** (chairman Ruwan Hewasinghe), then in
   **Company Features** switch on **Applications (recruitment forms)** for that company only.
4. Sign in as its chairman → **Applications → Create application → From template**; open the
   link on a phone and send one test application with made-up data, then delete it (or delete the
   whole test form: it is purged after 30 days).

## Recommended next

* A short check with the company on the template wording and the four statuses before sharing
  the first link widely.
* Later phases (not in REC1): personnel access with view-only rights, more than one stage,
  messages to applicants (would go through the staging gate).
