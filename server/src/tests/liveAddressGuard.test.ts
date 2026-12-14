/**
 * SS3 guard: staging must not point at the live site.
 *
 * Fails when runtime code (frontend, server, HTML, scripts, configs) calls, loads or
 * redirects to a fixed `https://syswise.lk` (or `https://www.syswise.lk`) address. Runtime
 * code should use the page's own origin, a relative path, or a default that an environment
 * variable overrides.
 *
 * Not scanned (by kind): tests, docs (`docs/`, `*.md`), `.env.example`, `package-lock.json`
 * and `.ai-workspace/` (uncommitted agent notes). Everything else that names the live
 * address must be listed in ALLOWED with its file, the lines it may appear on and the
 * reason. Stale entries fail too, so the list stays exact. No database, no network.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

export const LIVE_ADDRESS = /(?:https?:)?\/\/(?:www\.)?syswise\.lk(?![\w-])/i
const SCANNED_EXTENSIONS = /\.(?:[cm]?[jt]sx?|json|html?|conf|sh|ya?ml|webmanifest|xml|txt|sql|prisma)$/i

/** Kinds of file the order allows wholesale: tests, docs, .env.example. */
export function isExcluded(file: string): boolean {
  const f = file.replace(/\\/g, '/')
  return (
    /(^|\/)tests?\//.test(f) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) ||
    /(^|\/)docs\//.test(f) ||
    /\.md$/i.test(f) ||
    /(^|\/)\.env\.example$/.test(f) ||
    /(^|\/)package-lock\.json$/.test(f) ||
    /^\.ai-workspace\//.test(f)
  )
}

interface Allowed { file: string; line: RegExp; reason: string }

export const ALLOWED: Allowed[] = [
  { file: 'index.html', line: /rel="canonical"/, reason: 'canonical link (SEO): the published address, not a request' },
  { file: 'index.html', line: /"@type":"SoftwareApplication"/, reason: 'JSON-LD url (SEO): the published address, not a request' },
  { file: 'server/src/index.ts', line: /^\s*'https:\/\/syswise\.lk',$/, reason: 'CORS origin allow-list (staging is same-origin and needs no entry)' },
  {
    file: 'server/src/helpers/letterDrive.ts',
    line: /^\s*'https:\/\/syswise\.lk\/taskwise-api\/api\/letters\/drive\/callback'$/,
    reason: 'default overridden by LETTER_OAUTH_CALLBACK (the line before reads the variable)',
  },
  {
    file: 'server/src/routes/letterRoutes.ts',
    line: /process\.env\.LETTER_FRONTEND_URL \|\| 'https:\/\/syswise\.lk\/taskwise\/'/,
    reason: 'default overridden by LETTER_FRONTEND_URL',
  },
  {
    file: 'src/components/ImpersonationPage.tsx',
    line: /^const testingOrigin = window\.location\.origin === STAGING_LAUNCHER_ORIGIN \? STAGING_LAUNCHER_ORIGIN : 'https:\/\/syswise\.lk'$/,
    reason: 'role-testing invitation link: a staging page uses its own origin; elsewhere the live testing company as before',
  },
  {
    file: '.syswise/api-contracts/pickiti-launcher-protocol.v1.json',
    line: /^\s*"https:\/\/(www\.)?syswise\.lk",$|"same_origin_only_notes":/,
    reason: 'launcher protocol contract: origin allow-list and its notes',
  },
  { file: '.syswise/dependencies.json', line: /"notes": "Taskwise CORS allows/, reason: 'App Brain documentation note describing the CORS allow-list' },
  { file: 'deploy.sh', line: /echo -e .*URL\s*:/, reason: 'deploy script message' },
]

export interface Hit { file: string; lineNumber: number; text: string }

export function findHits(file: string, content: string): Hit[] {
  const hits: Hit[] = []
  content.split(/\r?\n/).forEach((text, index) => {
    if (LIVE_ADDRESS.test(text)) hits.push({ file, lineNumber: index + 1, text: text.trim() })
  })
  return hits
}

export function allowedBy(hit: Hit, allowed: Allowed[] = ALLOWED): Allowed | undefined {
  return allowed.find(entry => entry.file === hit.file && entry.line.test(hit.text))
}

function repoFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return out.split('\0').filter(Boolean)
}

let passed = 0
const test = (name: string, run: () => void) => { run(); console.log('PASS ' + name); passed++ }

test('the guard detects fixed live addresses, not e-mail addresses, staging or relative paths', () => {
  for (const text of ["fetch('https://syswise.lk/api/x')", '<script src="https://syswise.lk/pickiti/display.js"></script>',
    "location.href = 'https://www.syswise.lk/pickiti'", "src='//syswise.lk/x.js'", 'http://syswise.lk/taskwise/']) assert.ok(LIVE_ADDRESS.test(text), text)
  for (const text of ['syswise.lk@gmail.com', 'https://staging.syswise.lk/pickiti', '<script src="/pickiti/display.js"></script>',
    'Platform: syswise.lk/taskwise']) assert.ok(!LIVE_ADDRESS.test(text), text)
})

test('a new runtime use is not covered by an existing entry', () => {
  assert.equal(allowedBy({ file: 'index.html', lineNumber: 12, text: '<script src="https://syswise.lk/pickiti/display.js"></script>' }), undefined)
  assert.equal(allowedBy({ file: 'src/services/launchSource.ts', lineNumber: 1, text: "const origin = 'https://syswise.lk'" }), undefined)
  assert.equal(allowedBy({ file: 'server/src/index.ts', lineNumber: 1, text: "res.redirect('https://syswise.lk/taskwise/')" }), undefined)
})

test('only tests, docs and .env.example are excluded', () => {
  for (const f of ['server/src/tests/stagingGate.test.ts', 'tests/e2e/fixedRoles.spec.ts', 'tests/unit/launchSource.test.ts', 'docs/a.json', 'README.md', '.env.example', 'server/.env.example'])
    assert.ok(isExcluded(f), f)
  for (const f of ['index.html', 'src/services/launchSource.ts', 'server/src/index.ts', 'vite.config.ts', 'public/sw.js', 'deploy.sh'])
    assert.ok(!isExcluded(f), f)
})

const files = repoFiles().filter(f => SCANNED_EXTENSIONS.test(f) && !isExcluded(f))
const hits = files.flatMap(file => {
  let content: string
  try { content = fs.readFileSync(path.join(ROOT, file), 'utf8') } catch { return [] } // deleted in the working tree
  return findHits(file, content)
})

test('scans the runtime code', () => {
  for (const f of ['index.html', 'src/services/launchSource.ts', 'server/src/index.ts', 'vite.config.ts', 'public/sw.js']) assert.ok(files.includes(f), f)
  assert.ok(files.length > 100, String(files.length))
})

test('every live address in runtime code is allow-listed with a reason', () => {
  const unexpected = hits.filter(hit => !allowedBy(hit)).map(hit => `${hit.file}:${hit.lineNumber}: ${hit.text}`)
  assert.deepEqual(unexpected, [], 'use the page origin, a relative path, or an env-overridable default')
})

test('every allow-list entry is still needed and has a reason', () => {
  const stale = ALLOWED.filter(entry => !hits.some(hit => allowedBy(hit, [entry]))).map(entry => `${entry.file} ${entry.line}`)
  assert.deepEqual(stale, [])
  for (const entry of ALLOWED) assert.ok(entry.reason.length > 10, entry.file)
})

test('display.js is loaded from the page origin', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  assert.match(html, /<script src="\/pickiti\/display\.js"><\/script>/)
})

console.log(`liveAddressGuard: ${passed} passed (${files.length} files scanned, ${hits.length} allow-listed hits)`)
