import { expect, test, type Page } from '@playwright/test'

type Role = { contactId: string; companyId: string; companyName: string; roleName: string; plan?: string }
const role = (contactId: string, companyId: string, companyName: string, roleName: string, plan?: string): Role =>
  ({ contactId, companyId, companyName, roleName, plan })
const WORKS = ['Admin & Finance', 'Admin Officer', 'Director', 'Field Unit', 'Field Unit', 'Sales Lead']
  .map((name, i) => role(`w${i}`, 'works', 'Sample Test Works', name, 'trial'))
const TILES = role('t1', 'tiles', 'Lanka Tiles', 'Director', 'free')

/** Opens the chooser; returns the roles the page asked to open. */
async function chooser(page: Page, roles: Role[], query = '') {
  const picked: string[] = []
  await page.route('**/auth/syswise/**', async route => {
    if (route.request().url().endsWith('/exchange')) return route.fulfill({ json: { selectionToken: 's', roles, phone: '0700000000', canStartCompany: true, trialMonths: 3, freeSeats: 3 } })
    picked.push(route.request().postDataJSON().contactId)
    return route.fulfill({ status: 403, json: { error: 'Stopped by the test.' } })
  })
  await page.goto(`/taskwise/?launch_code=${'a'.repeat(40)}${query}`)
  return picked
}

test('a company with several roles unfolds to its roles; a role opens', async ({ page }) => {
  const picked = await chooser(page, [...WORKS, TILES])
  const card = page.getByRole('button', { name: /Sample Test Works/ })
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  await expect(card).toContainText('6 roles')
  await expect(page.getByText('Sales Lead')).toHaveCount(0)
  await card.click()
  await expect(card).toHaveAttribute('aria-expanded', 'true')
  const list = page.getByRole('list', { name: 'Roles in Sample Test Works' })
  await expect(list.getByRole('button')).toHaveCount(6)
  expect(picked).toEqual([])
  await list.getByRole('button', { name: 'Field Unit' }).nth(1).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(picked).toEqual(['w4'])
  await card.click()
  await expect(list).toHaveCount(0)
})

test('a company with one role opens straight from its card', async ({ page }) => {
  const picked = await chooser(page, [...WORKS, TILES])
  const card = page.getByRole('button', { name: /Lanka Tiles/ })
  await expect(card).toContainText('Director')
  expect(await card.getAttribute('aria-expanded')).toBeNull()
  await card.click()
  await expect.poll(() => picked).toEqual(['t1'])
})

test('opening one company closes the other', async ({ page }) => {
  await chooser(page, [...WORKS, TILES, { ...TILES, contactId: 't2', roleName: 'Accountant' }])
  await page.getByRole('button', { name: /Sample Test Works/ }).click()
  await page.getByRole('button', { name: /Lanka Tiles/ }).click()
  await expect(page.getByRole('list', { name: 'Roles in Lanka Tiles' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Roles in Sample Test Works' })).toHaveCount(0)
})

test('a person\'s only company starts open and can be closed', async ({ page }) => {
  await chooser(page, WORKS)
  const card = page.getByRole('button', { name: /Sample Test Works/ })
  await expect(card).toHaveAttribute('aria-expanded', 'true')
  await card.click()
  await expect(card).toHaveAttribute('aria-expanded', 'false')
})

test('an only role still opens by itself, and stays a choice when switching', async ({ page }) => {
  const picked = await chooser(page, [TILES])
  await expect.poll(() => picked).toEqual(['t1'])
  const again = await chooser(page, [TILES], '&switch=1')
  await expect(page.getByRole('button', { name: /Lanka Tiles/ })).toBeVisible()
  expect(again).toEqual([])
})

// A card on the Pickiti Business page opens TaskWise with ?company=<id> (handbook STD-33).
test('the company tapped on the Business page opens: straight in with one role, unfolded with several', async ({ page }) => {
  const one = await chooser(page, [...WORKS, TILES], '&company=tiles')
  await expect.poll(() => one).toEqual(['t1'])

  const several = await chooser(page, [TILES, ...WORKS], '&company=works')
  await expect(page.getByRole('list', { name: 'Roles in Sample Test Works' }).getByRole('button')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /Sample Test Works|Lanka Tiles/ }).first()).toContainText('Sample Test Works')
  expect(several).toEqual([])

  // Not theirs, or "Switch company": the normal list, nothing opens by itself.
  const other = await chooser(page, [...WORKS, TILES], '&company=someone-elses')
  await expect(page.getByRole('button', { name: /Lanka Tiles/ })).toBeVisible()
  await expect(page.getByRole('list', { name: /^Roles in/ })).toHaveCount(0)
  expect(other).toEqual([])
  const switching = await chooser(page, [...WORKS, TILES], '&switch=1&company=tiles')
  await expect(page.getByRole('button', { name: /Lanka Tiles/ })).toBeVisible()
  expect(switching).toEqual([])
})

for (const width of [320, 390, 1280]) test(`fits at ${width}, light and dark, with a long name`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await chooser(page, [...WORKS, TILES, role('l1', 'long', 'Sri Jayawardenepura Kotte Staff Welfare Cooperative Society Limited', 'Branch Manager')])
    await page.getByRole('button', { name: /Sample Test Works/ }).click()
    await expect(page.getByRole('list', { name: 'Roles in Sample Test Works' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    await page.screenshot({ path: info.outputPath(`${width}-${colorScheme}.png`), fullPage: true })
  }
})
