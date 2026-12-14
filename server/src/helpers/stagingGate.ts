/**
 * Staging gate client. On staging (PICKITI_ENV=staging) every message TaskWise sends
 * itself is first offered to SysWise: POST /api/staging/outbound/. It is sent only when
 * the answer is `send`; anything else (slow, failed, odd answer, settings missing) means
 * hold. Contract: syswise-local/docs/STAGING_GATE.md. On production and local this module
 * is never called.
 *
 * Never log the message text or the service key.
 */

export type GateChannel = 'sms' | 'whatsapp' | 'email' | 'push'
export type GateAnswer = { id: number | null; decision: 'send' | 'hold'; reason: string }
export type GateMessage = {
  channel: GateChannel
  to?: string | string[]
  user_id?: number
  subject?: string
  body: string
}

/** What a sender reports when the gate held its message. The app treats it as success. */
export const HELD_STATUS = 'held_on_staging'
export const GATE_TIMEOUT_MS = 3000
const MAX_SUBJECT = 300
const MAX_BODY = 20_000
const MAX_ERROR = 500

const hold = (reason = 'gate_error'): GateAnswer => ({ id: null, decision: 'hold', reason })

function gateSettings(): { base: string; key: string } | null {
  const base = (process.env.SYSWISE_BASE_URL || '').trim().replace(/\/+$/, '')
  const key = (process.env.SYSWISE_TASKWISE_SERVICE_KEY || '').trim()
  return base && key ? { base, key } : null
}

/** POST to SysWise with a hard 3-second limit on the whole exchange, body included. */
async function postJson(url: string, key: string, payload: unknown): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, GATE_TIMEOUT_MS)
  })
  const exchange = (async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': key },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const text = await response.text()
    let body: unknown = null
    try { body = JSON.parse(text) } catch { body = null }
    return { status: response.status, body }
  })()
  exchange.catch(() => {})  // a late failure after the time-out must not go unhandled
  try {
    return await Promise.race([exchange, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Ask the gate before sending. Resolves to `send` only on a clear, valid yes. */
export async function askStagingGate(message: GateMessage): Promise<GateAnswer> {
  const settings = gateSettings()
  if (!settings) {
    console.warn(`[staging-gate] held ${message.channel}: SYSWISE_BASE_URL or SYSWISE_TASKWISE_SERVICE_KEY is not set`)
    return hold()
  }
  const payload: Record<string, unknown> = {
    channel: message.channel,
    subject: (message.subject ?? '').slice(0, MAX_SUBJECT),
    body: message.body.slice(0, MAX_BODY),
  }
  if (message.user_id !== undefined) payload.user_id = message.user_id
  else payload.to = message.to
  try {
    const { status, body } = await postJson(`${settings.base}/api/staging/outbound/`, settings.key, payload)
    if (status !== 200 || !body || typeof body !== 'object') {
      console.warn(`[staging-gate] held ${message.channel}: gate answered ${status}`)
      return hold()
    }
    const answer = body as { id?: unknown; decision?: unknown; reason?: unknown }
    const id = Number.isSafeInteger(answer.id) ? answer.id as number : null
    const reason = typeof answer.reason === 'string' && answer.reason ? answer.reason : 'gate_error'
    if (answer.decision === 'send' && id !== null) return { id, decision: 'send', reason }
    return { id, decision: 'hold', reason }
  } catch (err) {
    console.warn(`[staging-gate] held ${message.channel}: ${(err as Error)?.message === 'timeout' ? 'no answer within 3 seconds' : 'gate not reachable'}`)
    return hold()
  }
}

/** Tell the gate what the provider said about a message it allowed. Never throws. */
export async function reportStagingResult(id: number, ok: boolean, error = ''): Promise<void> {
  const settings = gateSettings()
  if (!settings) return
  try {
    await postJson(`${settings.base}/api/staging/outbound/${id}/result/`, settings.key,
      ok ? { ok: true } : { ok: false, error: error.slice(0, MAX_ERROR) })
  } catch { /* the message is already sent or not; a lost report only affects the outbox */ }
}
