/**
 * Which environment is this server? Same rules as SysWise's staging_gate/envcheck.py.
 *
 *   PICKITI_ENV = production (default when unset) | staging | local
 *
 * Only `staging` turns the staging gate on (see helpers/stagingGate.ts). Two mistakes
 * stop the server from starting:
 *  - an unknown PICKITI_ENV value (a typo must never silently mean "production"), and
 *  - one of this server's public hosts, URLs or origins has a `staging` label while
 *    PICKITI_ENV is not `staging` (the staging server started without the setting).
 */

export const PRODUCTION = 'production'
export const STAGING = 'staging'
export const LOCAL = 'local'
export const ENVIRONMENTS = [PRODUCTION, STAGING, LOCAL] as const
export type PickitiEnv = typeof ENVIRONMENTS[number]

// The environment variables that hold this server's public hosts, URLs and origins
// (and the SysWise address it talks to). Checked for a `staging` host label at start-up.
export const PUBLIC_URL_ENV_VARS = [
  'SYSWISE_BASE_URL',
  'WEBAUTHN_ORIGIN',
  'WEBAUTHN_RP_ID',
  'LETTER_OAUTH_CALLBACK',
  'LETTER_FRONTEND_URL',
  'VITE_API_URL',
  'VITE_SYSWISE_FRONTEND_URL',
] as const

// A DNS label that marks a staging host: exactly "staging", or "staging" joined to other
// text by a hyphen or followed by digits (staging-api, api-staging, staging2).
const STAGING_LABEL = /^(staging(\d+)?(-.*)?|.*-staging(\d+)?)$/

export class EnvironmentRefusal extends Error {}

/** The PICKITI_ENV value, defaulting to production. Unknown values refuse to start. */
export function resolveEnv(raw: string | undefined | null): PickitiEnv {
  const value = (raw ?? '').trim().toLowerCase()
  if (!value) return PRODUCTION
  if (!(ENVIRONMENTS as readonly string[]).includes(value)) {
    throw new EnvironmentRefusal(
      `PICKITI_ENV=${JSON.stringify(raw)} is not a known environment. Use one of: ` +
      `${ENVIRONMENTS.join(', ')} (unset means production). The server will not start.`)
  }
  return value as PickitiEnv
}

export function pickitiEnv(env: NodeJS.ProcessEnv = process.env): PickitiEnv {
  return resolveEnv(env.PICKITI_ENV)
}

export function isStaging(env: NodeJS.ProcessEnv = process.env): boolean {
  return pickitiEnv(env) === STAGING
}

/** The bare host name in a host, origin or URL ('' when there is none). */
export function hostOf(entry: string): string {
  entry = (entry || '').trim()
  if (!entry) return ''
  let host: string
  if (entry.includes('://')) {
    host = entry.split('://', 2)[1].split(/[/?#]/, 1)[0]
    host = host.slice(host.lastIndexOf('@') + 1)
    if (host.startsWith('[')) return ''  // IPv6 literal
    host = host.split(':', 1)[0]
  } else {
    host = entry.split('/', 1)[0]
    if (host.startsWith('[')) return ''  // IPv6 literal
    if ((host.match(/:/g) || []).length === 1) host = host.slice(0, host.lastIndexOf(':'))
  }
  return host.trim().replace(/^\.+|\.+$/g, '').replace(/^\*+/, '').replace(/^\.+|\.+$/g, '').toLowerCase()
}

export function isStagingHost(entry: string): boolean {
  const host = hostOf(entry)
  if (!host || /^[0-9.]+$/.test(host) || host.includes(':')) return false  // empty, IPv4 or IPv6
  return host.split('.').some(label => label !== '' && STAGING_LABEL.test(label))
}

export function splitValues(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.flatMap(splitValues)
  return String(value).split(/[,\s]+/).map(part => part.trim()).filter(Boolean)
}

/** [source name, entry] for every entry that names a staging host. */
export function stagingHostsFound(sources: Record<string, unknown>): Array<[string, string]> {
  const found: Array<[string, string]> = []
  for (const [name, value] of Object.entries(sources)) {
    for (const entry of splitValues(value)) if (isStagingHost(entry)) found.push([name, entry])
  }
  return found
}

/** Refuse to start when a staging host is configured on a non-staging server. */
export function checkEnvironment(env: PickitiEnv, sources: Record<string, unknown>): void {
  if (env === STAGING) return
  const found = stagingHostsFound(sources)
  if (found.length) {
    const listed = found.slice(0, 5).map(([name, entry]) => `${name}=${entry}`).join(', ')
    throw new EnvironmentRefusal(
      `This server is configured with a staging host (${listed}) but PICKITI_ENV is ` +
      `'${env}'. Set PICKITI_ENV=staging on the staging server so no real person can be ` +
      'messaged, or remove the staging host. The server will not start.')
  }
}

/** Called once at start-up (src/startupCheck.ts). Throws EnvironmentRefusal. */
export function assertSafeEnvironment(env: NodeJS.ProcessEnv = process.env, extraSources: Record<string, unknown> = {}): PickitiEnv {
  const resolved = pickitiEnv(env)
  const sources: Record<string, unknown> = { ...extraSources }
  for (const name of PUBLIC_URL_ENV_VARS) sources[name] = env[name]
  checkEnvironment(resolved, sources)
  return resolved
}
