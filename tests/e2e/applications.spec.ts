/**
 * REC1 Applications e2e. Runs against the real API on a throwaway database with sample data only:
 *   1) cd server && npx tsx src/scripts/recruitmentDemo.ts        (keep it running; port 4300)
 *   2) npm run build && npx playwright test --config playwright.applications.config.ts
 * Screenshots for the report go to docs/solo_reports/REC1/.
 */
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'

const demo = JSON.parse(fs.readFileSync('.cache/recruitment-demo.json', 'utf8'))
const API = 'http://127.0.0.1:4300/api'
const SHOTS = 'docs/solo_reports/REC1'
fs.mkdirSync(SHOTS, { recursive: true })
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

const shot = (page: Page, name: string, fullPage = true) => page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 72, fullPage })
async function owner(method: string, route: string, body?: unknown) {
  const r = await fetch(API + route, { method, headers: { Authorization: `Bearer ${demo.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() }
}
const counts = async () => (await owner('GET', `/applications/${demo.formId}/responses?pageSize=5&markSeen=0`)).data.counts
async function signIn(page: Page, opts: { dark?: boolean } = {}) {
  await page.addInitScript(([d, dark]) => {
    localStorage.setItem('taskwise_token', d.token); localStorage.setItem('taskwise_user', JSON.stringify(d.user))
    if (dark) localStorage.setItem('tw_theme', 'dark')
  }, [demo, !!opts.dark] as const)
}
async function openApplications(page: Page) {
  await page.goto('/taskwise/?legacy=1')
  const width = page.viewportSize()!.width
  if (width < 768) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('button', { name: 'Applications', exact: true }).last().click()
  } else await page.getByRole('button', { name: 'Applications', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: 'Applications', exact: true })).toBeVisible()
}
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const bigText = (page: Page) => page.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%' }) })

/** Answers for every non-file question, as the template's public schema asks for them. */
async function answersFor(nic: string) {
  const form = await (await fetch(`${API}/public/applications/${demo.publicToken}`)).json()
  const answers: Record<string, unknown> = {}
  for (const q of form.schema.sections.flatMap((s: any) => s.questions)) {
    if (!q.required || q.type === 'file') continue
    switch (q.type) {
      case 'choice': answers[q.id] = (q.options.find((o: any) => !o.endMessage && o.label === 'Yes') || q.options.find((o: any) => !o.endMessage)).id; break
      case 'dropdown': answers[q.id] = q.options[1].id; break
      case 'checkboxes': answers[q.id] = [q.options[0].id]; break
      case 'lk_nic': answers[q.id] = nic; break
      case 'date': answers[q.id] = '1997-03-08'; break
      case 'email': answers[q.id] = 'e2e.sample@example.test'; break
      case 'lk_mobile': answers[q.id] = '0711234599'; break
      case 'number': answers[q.id] = '2020'; break
      case 'consent': answers[q.id] = true; break
      default: answers[q.id] = q.label.startsWith('Full name') ? 'Sample E2E Applicant' : 'Sample answer (made-up).'
    }
  }
  return { form, answers }
}

test.describe.configure({ mode: 'serial' })

test('public form: eligibility "No" ends the form and stores nothing (390 px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const before = (await counts()).total
  await page.goto(`/taskwise/apply/${demo.publicToken}`)
  await expect(page.getByText('Section 1 of 10')).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  await shot(page, 'public-390-section1')
  // Next without answers: inline required messages.
  await page.getByRole('button', { name: /Next/ }).click()
  await expect(page.getByText('This question is required').first()).toBeVisible()
  await expect(page.getByText('Please check the highlighted answers.')).toBeVisible()
  await shot(page, 'public-390-validation', false)
  const groups = page.getByRole('radiogroup')
  for (let i = 0; i < 4; i++) await groups.nth(i).getByText(i === 1 ? 'No' : 'Yes', { exact: true }).click()
  await page.getByRole('button', { name: /Next/ }).click()
  await expect(page.getByText('Nothing has been sent.')).toBeVisible()
  await expect(page.getByText(/Thank you for your interest/)).toBeVisible()
  await shot(page, 'public-390-eligibility-stop')
  expect((await counts()).total).toBe(before)
})

test('public form: full application with a file upload, then thank-you with a reference (390 px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const before = await counts()
  // Made-up NIC, different each run (one application per NIC per form).
  const nic = `1998${String(1 + Math.floor(Math.random() * 365)).padStart(3, '0')}0${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`
  const { form, answers } = await answersFor(nic)
  await page.addInitScript(([key, value]) => { if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value) },
    [`tw_apply_${demo.publicToken}`, JSON.stringify({ answers, step: 0, version: form.version, hadFiles: false })] as const)
  await page.goto(`/taskwise/apply/${demo.publicToken}`)
  let uploaded = false
  for (let step = 1; step <= 10; step++) {
    await expect(page.getByText(`Section ${step} of 10`)).toBeVisible()
    const files = page.locator('input[type=file]')
    for (let i = 0; i < await files.count(); i++) {
      await files.nth(i).setInputFiles({ name: `sample-cv-${i + 1}.pdf`, mimeType: 'application/pdf', buffer: PDF })
      await expect(page.getByText(`sample-cv-${i + 1}.pdf`)).toBeVisible()
      if (!uploaded) { uploaded = true; await shot(page, 'public-390-file-upload') }
    }
    if (step === 3) { await shot(page, 'public-390-section3') }
    await page.getByRole('button', { name: step === 10 ? /Submit/ : /Next/ }).click()
  }
  expect(uploaded).toBe(true)
  await expect(page.getByText('Application sent')).toBeVisible()
  const reference = (await page.locator('[data-reference]').innerText()).trim()
  expect(reference).toMatch(/^APP-[A-Z0-9]{5,}$/)
  await shot(page, 'public-390-thank-you')
  const after = await counts()
  expect(after.total).toBe(before.total + 1)
  expect(after.SUBMITTED).toBe(before.SUBMITTED + 1)
})

test('public form in Sinhala and Tamil, 200% text, dark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await bigText(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(`/taskwise/apply/${demo.publicToken}`)
  await page.getByRole('button', { name: 'සිංහල' }).click()
  await expect(page.getByText('කොටස 1 / 10')).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  await shot(page, 'public-390-si-200pct-dark', false)
  await page.getByRole('radiogroup').first().evaluate(el => el.scrollIntoView({ block: 'center' }))
  expect(await noHorizontalScroll(page)).toBe(true)
  await shot(page, 'public-390-si-200pct-dark-questions', false)
  await page.getByRole('button', { name: 'தமிழ்' }).click()
  await expect(page.getByText('பிரிவு 1 / 10')).toBeVisible()
  await shot(page, 'public-390-ta-200pct-dark', false)
  await page.getByRole('button', { name: 'EN' }).click()
})

for (const width of [390, 1440]) {
  test(`owner pages at ${width} px: list, dashboard, detail, QR, builder, preview`, async ({ page }) => {
    const bad: string[] = []
    page.on('response', r => { if (r.status() >= 400 && !r.url().includes('/pickiti/')) bad.push(`${r.status()} ${new URL(r.url()).pathname}`) })
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    await signIn(page)
    await openApplications(page)
    await expect(page.getByText(/Freelancer Registration – Sample Youth Services/).first()).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
    await shot(page, `owner-${width}-list`)

    await page.getByText(/Freelancer Registration – Sample Youth Services/).first().click()
    await expect(page.getByText('Waiting for review').first()).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
    await shot(page, `owner-${width}-dashboard`)

    // Applicant text is shown as text, never as HTML.
    const hostile = page.getByText('<b>Sample</b> <img src=x onerror=alert(1)> Tester').first()
    await expect(hostile).toBeVisible()
    expect(await page.locator('img[src="x"], b:text-is("Sample")').count()).toBe(0)
    await hostile.click()
    const panel = page.getByRole('dialog', { name: 'Application details' })
    await expect(panel.getByText('Full name (as in NIC)')).toBeVisible()
    expect(await page.locator('img[src="x"]').count()).toBe(0)
    await shot(page, `owner-${width}-detail`, false)
    await panel.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('button', { name: /QR code/ }).click()
    await expect(page.getByRole('img', { name: 'QR code for the application link' })).toBeVisible()
    await page.waitForTimeout(500) // let the dialog finish fading in
    await shot(page, `owner-${width}-qr`, false)
    await page.getByRole('dialog', { name: 'QR code' }).getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('button', { name: /Edit/ }).first().click()
    await expect(page.getByText('Edit application')).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
    await shot(page, `owner-${width}-builder`, false)
    const nicQuestion = page.getByRole('button', { name: /NIC number/ }).first()
    await nicQuestion.click()
    await expect(page.getByText('Must be unique (one application per answer)')).toBeVisible()
    await nicQuestion.scrollIntoViewIfNeeded()
    await shot(page, `owner-${width}-builder-question`, false)
    const eligibility = page.getByRole('button', { name: /I am a Sri Lankan citizen/ }).first()
    await eligibility.click()
    await expect(page.getByText('End the form here when this is chosen').first()).toBeVisible()
    await page.getByText('End the form here when this is chosen').nth(1).evaluate(el => el.scrollIntoView({ block: 'center' }))
    await shot(page, `owner-${width}-builder-end-here`, false)
    await page.getByRole('button', { name: /Preview as applicant/ }).first().click()
    await expect(page.getByText('Section 1 of 10')).toBeVisible()
    await shot(page, `owner-${width}-preview`, false)
    fs.writeFileSync(`.cache/rec1/bad-${width}.txt`, bad.join('\n'))
  })
}

test('status change updates the cards and history; bulk change; CSV export', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await signIn(page)
  await openApplications(page)
  // Start from a known state when the suite is re-run on the same demo database.
  const kumari = (await owner('GET', `/applications/${demo.formId}/responses?q=Kumari&markSeen=0`)).data.items[0]
  if (kumari.status !== 'SUBMITTED') await owner('POST', `/applications/${demo.formId}/responses/status`, { ids: [kumari.id], status: 'SUBMITTED' })
  await page.getByText(/Freelancer Registration – Sample Youth Services/).first().click()
  const before = await counts()
  await page.getByText('Kumari Sample Silva').first().click()
  const panel = page.getByRole('dialog', { name: 'Application details' })
  const note = `Sample note: invite to interview (${Date.now() % 100000}).`
  await panel.getByPlaceholder('Note (optional)').fill(note)
  await panel.getByRole('button', { name: 'Ready for next stage', exact: true }).click()
  await expect(panel.getByText(note)).toBeVisible()
  await expect(panel.getByPlaceholder('Note (optional)')).toHaveValue('')
  await shot(page, 'owner-1440-status-history', false)
  const after = await counts()
  expect(after.NEXT_STAGE).toBe(before.NEXT_STAGE + 1)
  expect(after.SUBMITTED).toBe(before.SUBMITTED - 1)
  await panel.getByRole('button', { name: 'Close', exact: true }).click()

  // Card filter + bulk change back.
  await page.getByRole('button', { name: /Ready for next stage/ }).first().click()
  await expect(page.getByText('Kumari Sample Silva')).toBeVisible()
  await page.getByLabel('Select all on this page').check()
  await shot(page, 'owner-1440-bulk-select', false)
  await page.locator('[data-bulk]').getByRole('button', { name: 'Waiting for review', exact: true }).click()
  await page.getByRole('button', { name: 'Change status', exact: true }).click()
  await expect.poll(async () => (await counts()).NEXT_STAGE).toBe(0)

  // Export (follows the card filter: back to all).
  await page.getByRole('button', { name: /Submitted/ }).first().click()
  await expect(page.getByText('Nimal Sample Perera')).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /Export CSV/ }).click()
  const file = await download
  const path = `${SHOTS}/../../../.cache/rec1/export.csv`
  await file.saveAs(path)
  const bytes = fs.readFileSync(path)
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  const text = bytes.toString('utf8')
  expect(text).toContain('"Reference"')
  expect(text).toContain('<b>Sample</b> <img src=x onerror=alert(1)> Tester')
  expect(text.trim().split('\n').length).toBeGreaterThanOrEqual(8)
})

test('owner dashboard at 200% text, dark (390 px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await bigText(page)
  await signIn(page, { dark: true })
  await openApplications(page)
  await page.getByText(/Freelancer Registration – Sample Youth Services/).first().click()
  await expect(page.getByText('Waiting for review').first()).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  await shot(page, 'owner-390-dashboard-200pct-dark', false)
  await page.getByText('Ayesha Sample Fernando').first().click()
  const detail = page.getByRole('dialog', { name: 'Application details' })
  await expect(detail).toBeVisible()
  // Status buttons stay inside the panel at 200% text.
  const noteBox = (await detail.getByPlaceholder('Note (optional)').boundingBox())!
  for (const b of await detail.getByRole('button', { name: /Waiting for review|Ready for next stage|Selected|Rejected/ }).all()) {
    const box = (await b.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(noteBox.x + noteBox.width + 1)
  }
  await shot(page, 'owner-390-detail-200pct-dark', false)
})
