/**
 * SS3: the "Back to Pickiti" launcher origin (src/services/launchSource.ts).
 * Staging is accepted only on a page whose own origin is exactly https://staging.syswise.lk;
 * a live page never accepts it, and look-alikes are refused everywhere.
 * Pure: no browser, no network. Run from server/: npx tsx ../tests/unit/launchSource.test.ts
 */
import assert from 'node:assert/strict'
import {
  STAGING_LAUNCHER_ORIGIN,
  captureLauncherOrigin,
  currentLauncherOrigin,
  launcherHomeUrl,
  safeLauncherOrigin,
  switchCompanyUrl,
  taskwiseHandoffUrl,
} from '../../src/services/launchSource'

const LIVE = 'https://syswise.lk'
const STAGING = 'https://staging.syswise.lk'
const LOOK_ALIKES = [
  'https://staging.syswise.lk.evil.com',
  'https://evil-staging.syswise.lk',
  'http://staging.syswise.lk',
  'https://staging.syswise.lk:8443',
  'https://staging.syswise.lk:444',
  'https://www.staging.syswise.lk',
  'https://staging.syswise.lk@evil.com',
]

let passed = 0
const test = (name: string, run: () => void) => { run(); console.log('PASS ' + name); passed++ }

/** A minimal page: window.location plus localStorage. */
function onPage(origin: string, run: () => void) {
  const url = new URL(origin)
  const store = new Map<string, string>()
  const g = globalThis as Record<string, unknown>
  const saved = { window: Object.getOwnPropertyDescriptor(g, 'window'), localStorage: Object.getOwnPropertyDescriptor(g, 'localStorage') }
  Object.defineProperty(g, 'window', { configurable: true, value: { location: { origin: url.origin, hostname: url.hostname, search: '' } } })
  Object.defineProperty(g, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    },
  })
  try { run() } finally {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(g, key, desc); else delete g[key]
    }
  }
}

test('the staging constant is the bare staging origin', () => {
  assert.equal(STAGING_LAUNCHER_ORIGIN, STAGING)
})

test('a live page refuses staging; live and local stay accepted as before', () => {
  for (const page of [LIVE, 'https://www.syswise.lk', 'http://localhost:3500', undefined]) {
    assert.equal(safeLauncherOrigin(STAGING, page), null, String(page))
    assert.equal(safeLauncherOrigin(LIVE, page), LIVE)
    assert.equal(safeLauncherOrigin('https://www.syswise.lk', page), 'https://www.syswise.lk')
    assert.equal(safeLauncherOrigin('http://localhost:3100', page), 'http://localhost:3100')
    assert.equal(safeLauncherOrigin('http://127.0.0.1:3100', page), 'http://127.0.0.1:3100')
  }
})

test('a staging page accepts staging (bare or with the default port)', () => {
  assert.equal(safeLauncherOrigin(STAGING, STAGING), STAGING)
  assert.equal(safeLauncherOrigin('https://staging.syswise.lk:443', STAGING), STAGING)
})

test('look-alikes are refused on live, staging and local pages', () => {
  for (const page of [LIVE, STAGING, 'http://localhost:3500']) {
    for (const value of LOOK_ALIKES) assert.equal(safeLauncherOrigin(value, page), null, `${value} on ${page}`)
  }
  // Only the exact staging page origin unlocks staging.
  for (const page of LOOK_ALIKES) assert.equal(safeLauncherOrigin(STAGING, page), null, `page ${page}`)
})

test('unchanged refusals: other hosts, http live, other local ports, junk', () => {
  for (const page of [LIVE, STAGING]) {
    for (const value of ['http://syswise.lk', 'https://evil.com', 'https://syswise.lk.evil.com', 'http://localhost:3000', 'not a url', '', null, undefined]) {
      assert.equal(safeLauncherOrigin(value, page), null, String(value))
    }
  }
})

test('the default page origin is window.location.origin', () => {
  onPage(STAGING, () => assert.equal(safeLauncherOrigin(STAGING), STAGING))
  onPage(LIVE, () => assert.equal(safeLauncherOrigin(STAGING), null))
})

test('a staging launcher_origin stored on staging is ignored by a live page', () => {
  onPage(STAGING, () => {
    assert.equal(captureLauncherOrigin(`?launcher_origin=${encodeURIComponent(STAGING)}`), STAGING)
    assert.equal(currentLauncherOrigin(), STAGING)
    assert.equal(launcherHomeUrl('pickiti'), `${STAGING}/pickiti`)
  })
  onPage(LIVE, () => {
    localStorage.setItem('taskwise_launcher_origin', STAGING)
    assert.equal(currentLauncherOrigin(), null)
    assert.equal(captureLauncherOrigin(`?launcher_origin=${encodeURIComponent(STAGING)}`), null)
    assert.equal(launcherHomeUrl('pickiti'), `${LIVE}/pickiti`)
  })
})

test('with nothing stored, a staging page falls back to its own origin; live stays live', () => {
  onPage(STAGING, () => {
    assert.equal(launcherHomeUrl('syswise'), `${STAGING}/apps`)
    assert.equal(switchCompanyUrl('pickiti'), `${STAGING}/sso/taskwise?source=pickiti&switch=1`)
    assert.equal(taskwiseHandoffUrl(), `${STAGING}/sso/taskwise?source=pickiti`)
  })
  onPage(LIVE, () => {
    assert.equal(launcherHomeUrl('pickiti'), `${LIVE}/pickiti`)
    assert.equal(taskwiseHandoffUrl(), `${LIVE}/sso/taskwise?source=pickiti`)
  })
})

console.log(`launchSource: ${passed} passed`)
