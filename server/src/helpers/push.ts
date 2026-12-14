import webpush from 'web-push'
import prisma from '../prisma'
import { isStaging } from './pickitiEnv'
import { askStagingGate, reportStagingResult, HELD_STATUS } from './stagingGate'
import { currentHolders, savedByHolder } from './pushOwners'

// The only place in TaskWise that sends a browser push (a test fails if another file
// imports web-push). On staging every push goes through the staging gate first.
// On every environment a push goes only to browsers saved by a current holder of the
// position (pushOwners.ts); on staging the gate is then asked about those people.

// Production and local start exactly as before: missing VAPID keys stop the server.
// Staging may run without a push account: messages still reach the gate's outbox.
const VAPID_READY = configureVapid()

function configureVapid(): boolean {
  if (isStaging() && !(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)) {
    console.warn('[staging-gate] VAPID keys are not set: web push is not set up on this staging server')
    return false
  }
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL || 'mailto:admin@taskwise.app',
    process.env.VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!
  )
  return true
}

type Subscription = { endpoint: string; p256dh: string; auth: string; syswiseUserId?: number | null }

async function deliver(sub: Subscription, payload: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload
    )
    return { ok: true }
  } catch (err: unknown) {
    // Remove expired/invalid subscriptions
    const status = (err as { statusCode?: number }).statusCode
    if (status === 410 || status === 404) {
      await prisma.pushSubscription.deleteMany({ where: { endpoint: sub.endpoint } })
    }
    return { ok: false, error: status ? `push service answered ${status}` : 'push service error' }
  }
}

export async function sendPushToActor(
  actorId: string,
  actorType: string,
  title: string,
  message: string
) {
  try {
    // If the holders can't be read, nothing is sent (the catch below); the action carries on.
    const { target, holders } = await currentHolders(actorId, actorType)
    const subs = (await prisma.pushSubscription.findMany({ where: target }))
      .filter(sub => savedByHolder(sub, holders))
    const payload = JSON.stringify({ title, body: message, icon: '/taskwise/icon-192.png' })
    if (isStaging()) await sendThroughStagingGate(subs, payload, title, message, VAPID_READY ? [] : holders)
    else await Promise.allSettled(subs.map(sub => deliver(sub, payload)))
  } catch { /* silent — push is best-effort */ }
  void sendToPickitiApp(actorId, actorType, title, message)
}

export type StagingPushOutcome = 'sent' | 'failed' | typeof HELD_STATUS | 'provider_not_configured'

/**
 * Staging only. A position can have several holders, so each subscription is tied to the
 * SysWise account that saved it. The gate is asked once per person; a subscription whose
 * owner is not known is held without asking (the gate can't check who it would reach).
 * `holders` (only without VAPID keys) are asked too, though they have no subscription:
 * browsers can't subscribe without a key, so the position's SysWise holders are asked
 * instead and the message still shows in the outbox. Nothing is ever sent in that mode.
 * Every outcome counts as handled, so the feature carries on.
 */
export async function sendThroughStagingGate(
  subs: Subscription[], payload: string, title: string, message: string, holders: number[] = []
): Promise<StagingPushOutcome[]> {
  const byPerson = new Map<number, Subscription[]>(holders.map(id => [id, []]))
  let unknownOwner = 0
  for (const sub of subs) {
    if (typeof sub.syswiseUserId === 'number' && Number.isSafeInteger(sub.syswiseUserId)) {
      byPerson.set(sub.syswiseUserId, [...(byPerson.get(sub.syswiseUserId) ?? []), sub])
    } else unknownOwner++
  }
  if (unknownOwner) console.warn(`[staging-gate] held push to ${unknownOwner} subscription(s) with no known SysWise owner`)
  const outcomes: StagingPushOutcome[] = Array(unknownOwner).fill(HELD_STATUS)
  await Promise.all([...byPerson].map(async ([userId, own]) => {
    const gate = await askStagingGate({ channel: 'push', user_id: userId, subject: title, body: message })
    if (gate.decision !== 'send' || gate.id === null) { outcomes.push(HELD_STATUS); return }
    if (!VAPID_READY) {
      await reportStagingResult(gate.id, false, 'provider_not_configured: web push (VAPID keys) is not set up on staging')
      outcomes.push('provider_not_configured'); return
    }
    const results = await Promise.all(own.map(sub => deliver(sub, payload)))
    const failed = results.find(r => !r.ok)
    await reportStagingResult(gate.id, !failed, failed?.error)
    outcomes.push(failed ? 'failed' : 'sent')
  }))
  return outcomes
}

/**
 * The same notice on the Pickiti phone app: SysWise knows which accounts hold this
 * position and sends to their phones (only those that turned notifications on).
 * Not gated here: SysWise's notification API goes through SysWise's own staging gate.
 */
async function sendToPickitiApp(actorId: string, actorType: string, title: string, message: string) {
  const base = process.env.SYSWISE_BASE_URL?.replace(/\/$/, '')
  const key = process.env.SYSWISE_TASKWISE_SERVICE_KEY
  if (!base || !key || !['director', 'personnel'].includes(actorType)) return
  try {
    await fetch(`${base}/api/notifications/taskwise/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': key },
      body: JSON.stringify({ actorType, actorId, title, body: message }),
      signal: AbortSignal.timeout(10000),
    })
  } catch { /* best-effort, like web push */ }
}
