# Applications (recruitment forms with a public link)

REC1, December 2026. Feature key `recruitment_applications`.

A company's Director/Chairman creates **applications** (recruitment forms), shares each one as a
**public link**, and anyone can fill it in and send it **without signing in** (like a Google Form).
Each application has a dashboard with counts per status, a list of submissions, a detail view
with files, status changes with history, bulk status change and a CSV export.

The first built-in template is **Freelancer registration (Sri Lanka)** (10 sections, eligibility
stop in Section 1, one application per NIC, CV/certificate uploads, PDPA consent).

## Turning it on for a company

1. Sign in as the System Administrator and open **Company Features**.
2. Find the company and switch on **Applications (recruitment forms)**.
3. The company's Director/Chairman (and its extra chairman holders, who sign in as the director
   alias) now see **Applications** in the left menu (phone: **More → Applications**).

Nothing else is needed: no migration step per company, no settings. Switching the feature off
hides the menu, the owner API answers 403, and every public link of that company answers the same
404 as an unknown link. The data stays and comes back if the feature is switched on again.

Personnel do not see Applications in REC1. Support Access (superuser view-as) works as elsewhere:
reading is allowed, viewing does not clear the owner's "new" badges, and any change made during
Support Access is written to the audit log as `IMPERSONATION_ACTION` (the existing rule).

## What the owner can do

* **Applications list**: one card per application with the counts (Submitted, Ready for next
  stage, Selected, Rejected) and a "*n* new" badge for submissions since that manager last opened it.
  **Create application** → blank, or from the template (fills `[Company Name]` with the company's
  display name).
* **Builder**: sections (title, description, add, delete, move up/down) and questions of these
  types: short answer, paragraph, multiple choice, checkboxes, dropdown, date, number, email,
  Sri Lankan mobile, Sri Lankan NIC, file upload (most files, largest file ≤ 10 MB, PDF and/or
  images), consent checkbox. Each question: required, help text, optional custom pattern
  (advanced; checked for safety), "must be unique", and "show in the submissions list as"
  name / phone / email / extra detail (guessed from the types, can be changed). Multiple-choice
  options can be set to **End the form here** with a message. Duplicate, delete (confirm),
  **Preview as applicant** (nothing is sent; uploads are off in the preview).
  Editing an application that already has submissions is allowed: every submission keeps a
  snapshot of the questions as they were when it was sent, and removing a question never deletes
  stored answers.
* **Dashboard**: public link with **Copy link**, **Share** (the phone's share sheet, where the
  browser has one), **QR code** (made in the browser, PNG download), **Create a new link** (old
  link stops at once). Cards: Submitted (all), Waiting for review, Ready for next stage, Selected,
  Rejected; tapping a card filters the list. List: reference, name, phone, extra detail,
  submitted time, status; search (name, phone, email, reference, NIC); newest first; 25 per page.
  NIC and date of birth are **masked** in the list.
* **Submission detail** (sheet on phone, side panel on desktop): every answer by section, files
  with **View** (PDF/images inline) and **Download**, status buttons with an optional note, and
  the history (received, status changes with notes, file views and downloads).
* **Bulk**: tick submissions → pick a status → confirm.
* **Export CSV**: Excel-friendly (UTF-8 with BOM), one row per submission, one column per question
  (current questions first, then questions that were removed later), files as file names. Cells
  starting with `=`, `+`, `-`, `@` (or tab / carriage return) are prefixed with `'` so Excel never
  runs them as formulas. The export follows the card filter that is selected.
* **Delete**: type the title to confirm. Soft delete: the public link stops at once; submissions
  and files are kept for **30 days** (in case of a mistake, restorable by a database admin) and
  then purged for good by the hourly cleanup.

The application itself has no Draft/Open/Closed status (decided by the owner): to stop taking
applications, delete it or create a new link and don't share it.

## Public form (no sign-in)

URL: `https://syswise.lk/taskwise/apply/<token>` (local: `/apply/<token>`). `App.tsx` renders this
page before any SSO, session or launcher code, so it works for a signed-in Pickiti user without
touching their session and never sends the TaskWise token.

* Company display name (and logo if the company has one), title, description.
* **One section per step** with "Section *x* of *y*" and a progress bar, Back / Next, required
  marks, inline messages; the first wrong answer gets the focus.
* Answers are kept in `sessionStorage` for that tab, so a refresh does not lose them. Files are
  not kept: the page says so, and after a reload it asks to choose them again.
* **End the form here**: when an applicant picks such an option, the message is shown and
  **nothing is stored** (the server refuses to store it too).
* **Must be unique**: a second submission with the same NIC (old 9+V and new 12-digit formats
  are treated as the same number), email or mobile on that form gets "An application with this
  NIC number has already been received." Values are compared as a keyed hash per form, so nothing
  tells whether another form or company has the number.
* After sending: thank-you screen with the **reference number** (e.g. `APP-7K3Q9X`, copy button)
  and the form's thank-you message. No email/SMS/WhatsApp is sent to the applicant.
* Page chrome in English, Sinhala and Tamil (switch at the top, remembered on that device); the
  question text stays as the owner wrote it. Light/dark, Pickiti home link, `/pickiti/display.js`
  as on every page, works at 360/390 px and at 200 % text; the header is not sticky so the form
  keeps the space above the phone keyboard.
* Applicant text is always shown as text (React text nodes; no HTML from applicants anywhere,
  including the owner pages and the export).

## Public API

Mounted before the global JSON parser, so its own small limits apply.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/public/applications/:token` | – | Form for display (no owner-only hints). |
| GET | `/api/public/applications/:token/logo` | – | Company logo, if any. |
| POST | `/api/public/applications/:token/files?q=<questionId>&name=<file name>` | raw bytes, one file | Returns `{ id, secret, name, size, mime }` (201). |
| POST | `/api/public/applications/:token/submit` | JSON ≤ 256 KB `{ answers, website }` | Returns `{ reference, closingMessage }`, or `{ stopped, message }` for an end-here choice; 400 with per-question `errors`; 409 with `duplicate` for a repeated unique answer. |

Unknown, malformed, regenerated or deleted tokens, a company without the feature and a company
that is not ACTIVE all answer the **same 404**.

## Limits and abuse protection

| What | Limit |
|---|---|
| Public token | 32 random bytes, base64url (256 bits); "Create a new link" replaces it |
| File types | PDF, JPEG, PNG, WebP, decided by the **first bytes** (not the name or the browser's type); everything else (EXE, HTML, SVG, …) refused with 415 |
| File size | ≤ 10 MB per file (or the question's lower limit); one file per request |
| Files per question | the question's "most files" (≤ 10) |
| All files in one submission | ≤ 60 MB |
| Upload secret | each upload returns a random secret; only `sha256(secret)` is stored; a file can be attached once, to one submission of the same form and question |
| Pending uploads | files not attached to a submission are deleted after 24 h: lazily on each upload and by the hourly cleanup timer |
| Throttle per IP (10 min) | 300 form views, 120 uploads, 20 submits; plus 300 MB of pending uploads per IP per day |
| Honeypot | hidden `website` field: if filled, the reply looks normal but nothing is stored |
| Text | short answers 500 characters, paragraphs 5000; form size caps (30 sections, 300 questions) |

No CAPTCHA or other outside service is used. The client IP is the **last** `X-Forwarded-For`
entry (nginx `$proxy_add_x_forwarded_for`); only an HMAC of it is stored.

**Production check before go-live**: the nginx `location` that proxies `/taskwise-api/` must allow
uploads of 10 MB (`client_max_body_size 11m;` or more) and must send
`X-Forwarded-For $proxy_add_x_forwarded_for`. This config is not in this repository.

## Data model (add-only migration `20261220120000_recruitment_applications`)

* `RecruitmentForm`: workspace, company, title, description, thank-you message, `schema` (JSON:
  sections → questions → options, each with a stable id), `publicToken` (unique), templateKey,
  created by (type, id, name), created/updated/deleted times.
* `RecruitmentFormView`: per manager (actor + named holder) and form, when they last looked
  (drives the "new" badges).
* `RecruitmentResponse`: form, workspace, `reference` (unique), status
  (`SUBMITTED` = waiting for review, `NEXT_STAGE`, `SELECTED`, `REJECTED`), `answers` (JSON keyed
  by question id), `schemaSnapshot`, list columns copied at submit (name, phone, email, extra),
  `ipHash`, short user agent, submitted / status-changed times.
* `RecruitmentUniqueValue`: one row per "must be unique" answer, `HMAC(formId, questionId,
  normalised value)`, unique per form and question (so two parallel submissions can't both win).
* `RecruitmentResponseEvent`: history: `STATUS_CHANGED` (from, to, note), `FILE_VIEWED`,
  `FILE_DOWNLOADED`, `EXPORTED`, with the actor.
* `RecruitmentFile`: form, response (null until submit), question, original name (cleaned), mime
  detected from the bytes, size, sha256, `bytes` (in PostgreSQL, like letter attachments),
  `uploadSecretHash`, ipHash.

The hashes use `RECRUITMENT_HASH_SECRET` if set, otherwise `JWT_SECRET` (already set in every
environment). If you ever set `RECRUITMENT_HASH_SECRET` later, "must be unique" checks restart
for submissions received before the change.

## Owner API (`/api/applications`, Director/Chairman + feature)

`GET /` list with counts and new-badge counts · `POST /` create (`{ templateKey }` or
`{ title, description, closingMessage, schema }`) · `GET /:id` · `PUT /:id` · `DELETE /:id`
(`{ confirmTitle }`) · `POST /:id/regenerate-link` · `GET /:id/responses?status&q&page&pageSize`
· `POST /:id/responses/status` (`{ ids, status, note }`) · `GET /:id/responses/:rid` ·
`GET /:id/responses/:rid/files/:fid?mode=view|download` · `GET /:id/export?status`.

Another company's ids answer 404. File responses send `X-Content-Type-Options: nosniff`, a
strict CSP and `Content-Disposition: attachment` (inline only for PDF/images with `mode=view`).

## Audit

Written to `AuditLog` (and to the event table where it belongs to a submission): application
created, edited, deleted, link regenerated, status changed (single and bulk), file viewed,
file downloaded, CSV exported. No applicant answers are written to logs.

## Privacy (Sri Lanka PDPA)

* Visible only to the owning company's Director/Chairman holders (and superuser Support Access).
  Company A can never read company B's forms, submissions, files or export (server tests).
* Files are never served from a public URL; every file request needs the owner's session.
* Lists mask NIC and date of birth; the detail view shows the full answers to the owner.
* The raw IP is never stored (HMAC only); the user agent is cut to 160 characters.
* Applicants are not team members: they do not count towards plan seats (Free plan: 3).
* Deleted applications are purged with all submissions, files and history after 30 days.
* The template asks for consent under the Personal Data Protection Act; the consent tick is
  checked again by the server.

## Tests

* Server: `cd server && npm run test:recruitment` (throwaway database
  `taskwise_recruitment_test`, dropped and re-created each run; 35 tests).
* Screens: start the local demo API (throwaway database `taskwise_recruitment_demo`, sample
  data only) with `cd server && npx tsx src/scripts/recruitmentDemo.ts`, then
  `npm run build && npx playwright test --config playwright.applications.config.ts` (7 tests;
  screenshots in `docs/solo_reports/REC1/`).

---

## Owner guide

TaskWise has no in-app user guide yet, so the owner guide lives here (English, Sinhala, Tamil).

### English

**Applications** lets you collect applications through a link, without the applicants needing an account.

1. Open **Applications** in the menu (phone: **More → Applications**).
2. Tap **Create application**. Choose **Freelancer registration (Sri Lanka)** for a ready form, or **Blank application**.
3. Change anything you like: titles, questions, options. Use **Preview as applicant** to see what applicants will see. Tap **Save application**.
4. On the application page, **Copy link** or **Share** it (WhatsApp, email, social media), or show the **QR code** on a poster.
5. As applications arrive, the cards show how many are **Waiting for review**, **Ready for next stage**, **Selected** and **Rejected**. Tap a card to see only those.
6. Tap an applicant to see all answers and files. Choose a status (you can add a note). Every change is kept in the history.
7. To change many at once, tick them and choose a status.
8. **Export CSV** opens in Excel.
9. **Create a new link** if the old one was shared too widely: the old link stops working at once.
10. **Delete** stops the link at once. Submissions are kept for 30 days and then deleted for good.

Applicants' personal data is protected by law (PDPA). Only download or export what you need, and do not forward it outside the company.

### සිංහල

**අයදුම්පත්** මගින් අයදුම්කරුවන්ට ගිණුමක් නොමැතිව සබැඳියක් හරහා අයදුම්පත් එකතු කළ හැක.

1. මෙනුවේ **අයදුම්පත්** විවෘත කරන්න (දුරකථනය: **More → අයදුම්පත්**).
2. **අයදුම්පතක් සාදන්න** ඔබන්න. සූදානම් පෝරමයක් සඳහා **නිදහස් සේවක ලියාපදිංචිය (ශ්‍රී ලංකාව)** හෝ **හිස් අයදුම්පත** තෝරන්න.
3. මාතෘකා, ප්‍රශ්න, විකල්ප ඕනෑම දෙයක් වෙනස් කරන්න. අයදුම්කරුවන්ට පෙනෙන ආකාරය බැලීමට **අයදුම්කරුවෙකු ලෙස පෙරදසුන** භාවිත කරන්න. **අයදුම්පත සුරකින්න** ඔබන්න.
4. අයදුම්පත් පිටුවේ **සබැඳිය පිටපත් කරන්න** හෝ **බෙදාගන්න** (WhatsApp, විද්‍යුත් තැපෑල, සමාජ මාධ්‍ය), නැතහොත් **QR කේතය** පෝස්ටරයක පෙන්වන්න.
5. අයදුම්පත් ලැබෙන විට, **සමාලෝචනය බලාපොරොත්තුවෙන්**, **ඊළඟ අදියරට සූදානම්**, **තෝරාගත්** සහ **ප්‍රතික්ෂේපිත** ගණන් කාඩ්පත්වල පෙනේ. ඒවා පමණක් බැලීමට කාඩ්පතක් ඔබන්න.
6. සියලු පිළිතුරු සහ ගොනු බැලීමට අයදුම්කරුවෙකු ඔබන්න. තත්ත්වයක් තෝරන්න (සටහනක් එක් කළ හැක). සෑම වෙනසක්ම ඉතිහාසයේ තබා ගනී.
7. බොහෝ ඒවා එකවර වෙනස් කිරීමට, ඒවා සලකුණු කර තත්ත්වයක් තෝරන්න.
8. **CSV ලෙස අපනයනය** Excel හි විවෘත වේ.
9. පැරණි සබැඳිය ඕනෑවට වඩා බෙදා ඇත්නම් **නව සබැඳියක් සාදන්න**: පැරණි සබැඳිය වහාම ක්‍රියා විරහිත වේ.
10. **මකන්න** සබැඳිය වහාම නවත්වයි. ලැබුණු අයදුම්පත් දින 30ක් තබා පසුව සදහටම මකා දැමේ.

අයදුම්කරුවන්ගේ පුද්ගලික දත්ත නීතියෙන් (PDPA) ආරක්ෂා වේ. ඔබට අවශ්‍ය දේ පමණක් බාගන්න හෝ අපනයනය කරන්න, සහ එය ආයතනයෙන් පිටතට යොමු නොකරන්න.

### தமிழ்

**விண்ணப்பங்கள்** மூலம் விண்ணப்பதாரர்களுக்குக் கணக்கு இல்லாமலேயே ஓர் இணைப்பு வழியாக விண்ணப்பங்களைச் சேகரிக்கலாம்.

1. மெனுவில் **விண்ணப்பங்கள்** திறக்கவும் (கைபேசி: **More → விண்ணப்பங்கள்**).
2. **விண்ணப்பம் உருவாக்கு** என்பதைத் தட்டவும். தயாரான படிவத்திற்கு **சுயாதீனப் பணியாளர் பதிவு (இலங்கை)** அல்லது **வெற்று விண்ணப்பம்** தெரிவுசெய்யவும்.
3. தலைப்புகள், கேள்விகள், விருப்பங்கள் எதையும் மாற்றலாம். விண்ணப்பதாரர்கள் காண்பதைப் பார்க்க **விண்ணப்பதாரராக முன்னோட்டம்** பயன்படுத்தவும். **விண்ணப்பத்தைச் சேமி** தட்டவும்.
4. விண்ணப்பப் பக்கத்தில் **இணைப்பை நகலெடு** அல்லது **பகிர்** (WhatsApp, மின்னஞ்சல், சமூக ஊடகம்), அல்லது **QR குறியீடு** சுவரொட்டியில் காட்டவும்.
5. விண்ணப்பங்கள் வரும்போது, **பரிசீலனைக்குக் காத்திருக்கிறது**, **அடுத்த கட்டத்திற்குத் தயார்**, **தெரிவுசெய்யப்பட்டது**, **நிராகரிக்கப்பட்டது** எண்ணிக்கைகள் அட்டைகளில் தெரியும். அவற்றை மட்டும் பார்க்க ஓர் அட்டையைத் தட்டவும்.
6. எல்லாப் பதில்களையும் கோப்புகளையும் பார்க்க ஒரு விண்ணப்பதாரரைத் தட்டவும். நிலையைத் தெரிவுசெய்யவும் (குறிப்பு சேர்க்கலாம்). ஒவ்வொரு மாற்றமும் வரலாற்றில் வைக்கப்படும்.
7. பலவற்றை ஒரே நேரத்தில் மாற்ற, அவற்றைக் குறியிட்டு நிலையைத் தெரிவுசெய்யவும்.
8. **CSV ஏற்றுமதி** Excel இல் திறக்கும்.
9. பழைய இணைப்பு அதிகமாகப் பகிரப்பட்டிருந்தால் **புதிய இணைப்பை உருவாக்கு**: பழைய இணைப்பு உடனே செயலிழக்கும்.
10. **நீக்கு** இணைப்பை உடனே நிறுத்தும். பெறப்பட்ட விண்ணப்பங்கள் 30 நாட்கள் வைக்கப்பட்டுப் பின்னர் நிரந்தரமாக நீக்கப்படும்.

விண்ணப்பதாரர்களின் தனிப்பட்ட தரவு சட்டத்தால் (PDPA) பாதுகாக்கப்படுகிறது. தேவையானதை மட்டும் பதிவிறக்கவும் அல்லது ஏற்றுமதி செய்யவும்; அதை நிறுவனத்திற்கு வெளியே அனுப்ப வேண்டாம்.
