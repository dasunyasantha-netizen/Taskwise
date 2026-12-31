export type LaunchSource = 'pickiti' | 'syswise';

const SOURCE_STORAGE_KEY = 'taskwise_launch_source';
const ORIGIN_STORAGE_KEY = 'taskwise_launcher_origin';

/**
 * The staging launcher (pickiti-launcher-protocol launcher_origin.same_origin_only).
 * Accepted ONLY when this page itself is on exactly this origin, so a page on the live
 * site never accepts staging. Full-origin compare: never by wildcard, suffix or "contains".
 */
export const STAGING_LAUNCHER_ORIGIN = 'https://staging.syswise.lk';

function currentPageOrigin(): string | undefined {
  return typeof window !== 'undefined' ? window.location?.origin : undefined;
}

export function safeLauncherOrigin(
  value: string | null | undefined,
  pageOrigin: string | null | undefined = currentPageOrigin(),
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const production =
      url.protocol === 'https:' &&
      (url.hostname === 'syswise.lk' || url.hostname === 'www.syswise.lk');
    const local =
      url.protocol === 'http:' &&
      url.port === '3100' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    const staging =
      url.origin === STAGING_LAUNCHER_ORIGIN && pageOrigin === STAGING_LAUNCHER_ORIGIN;
    return production || local || staging ? url.origin : null;
  } catch {
    return null;
  }
}

export function captureLauncherOrigin(search = window.location.search): string | null {
  const explicit = safeLauncherOrigin(new URLSearchParams(search).get('launcher_origin'));
  if (explicit) {
    try {
      localStorage.setItem(ORIGIN_STORAGE_KEY, explicit);
    } catch {
      // The current navigation can still return correctly without persistence.
    }
    return explicit;
  }
  return currentLauncherOrigin();
}

export function currentLauncherOrigin(): string | null {
  try {
    return safeLauncherOrigin(localStorage.getItem(ORIGIN_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function captureLaunchSource(search = window.location.search): LaunchSource {
  // Capture both protocol fields together before an app removes its SSO query string.
  captureLauncherOrigin(search);

  const explicit = new URLSearchParams(search).get('source');
  const source: LaunchSource =
    explicit === 'pickiti'
      ? 'pickiti'
      : explicit === 'syswise'
        ? 'syswise'
        : currentLaunchSource();
  if (explicit === 'pickiti' || explicit === 'syswise') {
    try {
      localStorage.setItem(SOURCE_STORAGE_KEY, source);
    } catch {
      // Storage may be unavailable; this page still uses the explicit value.
    }
  }
  return source;
}

export function currentLaunchSource(): LaunchSource {
  try {
    return localStorage.getItem(SOURCE_STORAGE_KEY) === 'pickiti' ? 'pickiti' : 'syswise';
  } catch {
    return 'syswise';
  }
}

export function launcherName(source: LaunchSource = currentLaunchSource()): 'Pickiti' | 'SysWise' {
  return source === 'pickiti' ? 'Pickiti' : 'SysWise';
}

export function launcherHomeUrl(source: LaunchSource = currentLaunchSource()): string {
  const local =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const fallbackOrigin = local ? 'http://localhost:3100' : window.location.origin;
  const origin = currentLauncherOrigin() || fallbackOrigin;
  return `${origin}${source === 'pickiti' ? '/pickiti' : '/apps'}`;
}

/** Back through the Syswise hand-off with `switch=1`: the company list, including "Start your own company". */
export function switchCompanyUrl(source: LaunchSource = currentLaunchSource()): string {
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  const origin = currentLauncherOrigin() || (local ? (import.meta.env.VITE_SYSWISE_FRONTEND_URL || 'http://localhost:3100') : window.location.origin)
  return `${origin}/sso/taskwise?source=${source}&switch=1`
}

/** This company in the Accountants app. */
export function accountsUrl(companyId: string): string {
  return `${new URL(switchCompanyUrl()).origin}/sso/accountants?open_app=taskwise&open_company=${encodeURIComponent(companyId)}`
}

/** The shared identity site also owns logout, so separate local app origins can clear its session. */
export function sharedIdentityUrl(action: 'login' | 'logout', source: LaunchSource = currentLaunchSource()): string {
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  const origin = currentLauncherOrigin() || (local ? (import.meta.env.VITE_SYSWISE_FRONTEND_URL || 'http://localhost:3100') : window.location.origin)
  const next = `/sso/taskwise?source=${source}`
  const target = new URL(action === 'logout' ? '/auth/logout' : source === 'pickiti' ? '/pickiti/login' : '/auth/login', origin)
  target.searchParams.set('next', next)
  if (action === 'logout') target.searchParams.set('source', source)
  return target.toString()
}

const HANDOFF_STORAGE_KEY = 'taskwise_last_handoff';

/** The Syswise hand-off page: it reuses a live Pickiti session without a
 *  password and shows the Pickiti login only when Pickiti is signed out. */
export function taskwiseHandoffUrl(): string {
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  const origin = currentLauncherOrigin() || (local ? (import.meta.env.VITE_SYSWISE_FRONTEND_URL || 'http://localhost:3100') : window.location.origin)
  return new URL('/sso/taskwise?source=pickiti', origin).toString()
}

/** Where to send someone whose TaskWise session ended. A second bounce within
 *  a minute means TaskWise keeps refusing the new session, so stop at the
 *  Pickiti login page instead of looping through the hand-off. */
let reconnectTarget: string | null = null

export function reconnectUrl(): string {
  // Several handlers can notice the same expired session at once; decide once per page.
  if (reconnectTarget) return reconnectTarget
  let recent = false
  try {
    recent = Date.now() - Number(sessionStorage.getItem(HANDOFF_STORAGE_KEY) || 0) < 60_000
    sessionStorage.setItem(HANDOFF_STORAGE_KEY, String(Date.now()))
  } catch {
    // Without storage, fall back to the login page, which cannot loop.
    recent = true
  }
  reconnectTarget = recent ? sharedIdentityUrl('login', 'pickiti') : taskwiseHandoffUrl()
  return reconnectTarget
}
