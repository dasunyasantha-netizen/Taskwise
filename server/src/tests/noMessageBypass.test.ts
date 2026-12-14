/**
 * Guard for the staging gate (docs/STAGING_GATE.md): every message TaskWise sends itself
 * must go through server/src/helpers/push.ts, where the gate sits. This fails when any
 * other file in the repo uses a mail, SMS or push library, or calls a provider host,
 * directly. No database, no network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
// The one gated sender. Add a new sender here only together with its gate.
const GATED = new Set(['server/src/helpers/push.ts'])
// Tests that mock the push library (they never reach a provider), and this guard itself.
const MOCKS = new Set(['server/src/tests/stagingGate.test.ts', 'server/src/tests/noMessageBypass.test.ts', 'server/src/tests/pushHolders.test.ts'])

const LIBRARIES = ['web-push', 'nodemailer', 'twilio', 'firebase-admin', 'firebase/messaging', '@sendgrid/mail', '@sendgrid/client',
  'mailgun.js', 'mailgun-js', 'postmark', 'resend', '@aws-sdk/client-ses', '@aws-sdk/client-sesv2', '@aws-sdk/client-sns',
  '@aws-sdk/client-pinpoint', 'node-apn', '@parse/node-apn', 'apn', 'node-gcm', 'node-pushnotifications', 'onesignal-node',
  '@onesignal/node-onesignal', 'emailjs', 'smtp-client', 'sib-api-v3-sdk', '@getbrevo/brevo', 'vonage', '@vonage/server-sdk', 'messagebird',
  'plivo', 'africastalking', 'textlk-node']
const HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'web.push.apple.com',
  'api.push.apple.com', 'api.sandbox.push.apple.com', 'gmail.googleapis.com', 'smtp.gmail.com', 'smtp-relay.gmail.com', 'api.sendgrid.com',
  'api.twilio.com', 'graph.facebook.com', 'api.mailgun.net', 'api.resend.com', 'api.postmarkapp.com', 'onesignal.com', 'text.lk', 'textit.biz',
  'notify.lk', 'api.brevo.com', 'api.sendinblue.com', 'rest.nexmo.com', 'api.nexmo.com', 'email.us-east-1.amazonaws.com']
const CALLS = [/\bsendNotification\s*\(/, /\bsetVapidDetails\s*\(/, /\bcreateTransport\s*\(/, /\bsendMail\s*\(/, /\bsmtp:\/\//i]

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const LIBRARY_USE = new RegExp(`(?:\\bfrom\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s*\\(\\s*|^\\s*import\\s+)['"\`](?:${LIBRARIES.map(escape).join('|')})(?:['"\`/])`, 'm')
const HOST_USE = new RegExp(`(?<![\\w.-])(?:${HOSTS.map(escape).join('|')})(?![\\w-])`, 'i')

/** Why this text would send without the gate, or '' when it is fine. */
export function bypassIn(text: string): string {
  const lib = text.match(LIBRARY_USE); if (lib) return `uses a messaging library (${lib[0].trim()})`
  const host = text.match(HOST_USE); if (host) return `calls a provider host (${host[0]})`
  for (const call of CALLS) { const m = text.match(call); if (m) return `calls ${m[0].trim()}` }
  return ''
}

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.ai-workspace', 'test-results', 'playwright-report', '.cache', 'dev-dist'])
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
function* files(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) yield* files(path.join(dir, entry.name)) }
    else if (CODE.test(entry.name)) yield path.join(dir, entry.name)
  }
}

let passed = 0
const test = (name: string, run: () => void) => { run(); console.log('PASS ' + name); passed++ }

test('the guard recognises a direct send', () => {
  for (const text of ["import webpush from 'web-push'", "const nodemailer = require('nodemailer')", "await import('twilio')",
    "import { getMessaging } from 'firebase-admin/messaging'", "fetch('https://fcm.googleapis.com/v1/projects/x/messages:send')",
    "const url = 'https://api.twilio.com/2010-04-01'", 'webpush.sendNotification(sub, payload)', 'transport = createTransport({})',
    "fetch(`https://graph.facebook.com/v19.0/${id}/messages`)"]) assert.notEqual(bypassIn(text), '', text)
  for (const text of ["import prisma from '../prisma'", "fetch('https://www.googleapis.com/drive/v3/files')", "const web = 'web-pushy'",
    "self.registration.showNotification(title)", "'https://syswise.lk/api/notifications/taskwise/'", 'context.lk']) assert.equal(bypassIn(text), '', text)
})

test('no file outside the gated sender sends a message directly', () => {
  const offenders: string[] = []
  let scanned = 0
  for (const file of files(ROOT)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (GATED.has(rel) || MOCKS.has(rel)) continue
    scanned++
    const why = bypassIn(fs.readFileSync(file, 'utf8'))
    if (why) offenders.push(`${rel}: ${why}`)
  }
  assert.ok(scanned > 100, `only ${scanned} files scanned`)
  assert.deepEqual(offenders, [], 'Send through server/src/helpers/push.ts (staging gate), or gate the new sender:\n' + offenders.join('\n'))
})

test('the gated sender asks the staging gate', () => {
  const text = fs.readFileSync(path.join(ROOT, 'server/src/helpers/push.ts'), 'utf8')
  assert.match(text, /askStagingGate\(/); assert.match(text, /reportStagingResult\(/)
  assert.equal(text.match(/webpush\.sendNotification\(/g)?.length, 1, 'one provider call, inside deliver()')
})

test('no messaging library is installed besides web-push', () => {
  for (const pkg of ['package.json', 'server/package.json']) {
    const json = JSON.parse(fs.readFileSync(path.join(ROOT, pkg), 'utf8'))
    const deps = Object.keys({ ...json.dependencies, ...json.devDependencies })
    const found = deps.filter(d => d !== 'web-push' && LIBRARIES.includes(d))
    assert.deepEqual(found, [], `${pkg} adds a messaging library: gate it and list it here`)
  }
})

console.log(`\n${passed} no-bypass tests passed`)
