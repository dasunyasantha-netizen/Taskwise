// The phone's Back button (handbook STD-34, PK-000009). In the Pickiti Android app Back is the
// browser's Back, so every step a person takes needs an entry in the browser history:
//
// 1. Layers: an open sheet, dialog, menu or in-page step has one entry. Back closes the top one
//    only; the page under it stays. An entry left by a layer closed with its own button is stepped
//    over, so no press does nothing. onBack may return false to stay open (typed text: ask first).
// 2. Pages keep the entries the app's own router makes. A page opened from a layer takes over
//    the layer's entry.
// 3. Way out: under the first screen of a visit sits one entry. Back onto it opens Pickiti (the
//    address of the Back to Pickiti button), never the sign-in or /sso/ page below it that would
//    send the person straight back in.
//
// Only marks and random ids go into the history state: no code, token, phone number or name.

type Win = {
  history: { readonly state: any; readonly length: number; pushState(s: any, t: string, u?: string): void; replaceState(s: any, t: string, u?: string): void; back(): void };
  location: { href: string; origin: string; replace(url: string): void };
  addEventListener(t: 'popstate', fn: (e?: Event) => void): void;
};
type Layer = { id: string; onBack: () => boolean | void; placed: boolean };

/** Never leave a sign-in code in the history. */
export function withoutCode(href: string): string {
  if (!/[?&](launch_code|token|syswise_token)=/.test(href)) return href;
  const at = new URL(href);
  for (const key of ['launch_code', 'token', 'syswise_token']) at.searchParams.delete(key);
  return at.href;
}

/** A new visit gets the way out; a reload, a Back/Forward visit or a page opened inside the app has it already. */
export function isFreshVisit(v: { state: any; navigation?: string; referrer: string; inside: string; length: number }): boolean {
  if (v.state?.pkIn || v.navigation === 'reload' || v.navigation === 'back_forward') return false;
  return !(v.length > 1 && v.referrer.startsWith(v.inside));
}

export function createBackNav(w: Win) {
  const layers: Layer[] = [];
  const run = Math.random().toString(36).slice(2, 8); // a reload must not mistake old entries for its own
  let seq = 0;
  let started = false;
  let on: string | undefined; // the layer whose entry we are on
  let moving: 'press' | 'tidy' | null = null; // our own history.back() is on its way
  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  const waiting: (() => void)[] = [];
  let launcherUrl = () => '';

  const here = () => w.history.state?.pkLayer as string | undefined;
  const closed = (id?: string) => Boolean(id) && !layers.some((l) => l.id === id);
  const page = () => { const { pkLayer: _, ...rest } = w.history.state ?? {}; return rest; };
  const place = (l: Layer, replace = false) => {
    l.placed = true;
    on = l.id;
    const state = { ...page(), pkLayer: l.id };
    if (replace) w.history.replaceState(state, ''); else w.history.pushState(state, '');
  };
  const arrived = () => { moving = null; clearTimeout(moveTimer); while (waiting.length && !moving) waiting.shift()!(); };
  const back = (why: 'press' | 'tidy') => {
    moving = why;
    moveTimer = setTimeout(arrived, 1000); // nothing to go back to
    w.history.back();
  };

  /** Give every open layer its entry. The entry of a closed layer is taken over by the next one. */
  const settle = () => {
    if (!started || moving) return;
    let next = layers.findIndex((l) => l.id === on) + 1;
    if (closed(on)) {
      next = layers.findIndex((l) => !l.placed);
      if (next < 0) return;
      place(layers[next++], true);
    }
    for (const l of layers.slice(next)) place(l);
  };

  // A layer closed by its own button leaves its entry where it is: taking it away at once would race
  // with a page that is just opening. It is stepped over when Back reaches it.
  const onPop = (e?: Event) => {
    if (w.history.state?.pkExit) { e?.stopImmediatePropagation(); w.location.replace(launcherUrl()); return; }
    const was = on;
    const why = moving;
    on = here();
    if (why) arrived();
    if (moving) return; // a waiting step moved on
    if (why !== 'tidy') {
      if (closed(was)) { back('press'); return; } // we stood on a closed layer: this press has done nothing yet
      const top = layers[layers.length - 1];
      if (top && top.id !== on) top.onBack();
    }
    if (closed(on)) back('tidy');
    else setTimeout(settle, 0); // a layer that stayed open (it asked first) gets its entry back
  };

  return {
    /** Once, when the signed-in app shows. */
    start(url: () => string, fresh: boolean) {
      launcherUrl = url;
      if (started) return;
      started = true;
      const push = w.history.pushState.bind(w.history);
      w.history.pushState = (state: any, title: string, to?: string) => { push(state, title, to); on = state?.pkLayer; }; // pages opened by any router
      w.addEventListener('popstate', onPop);
      if (w.history.state?.pkExit) { w.location.replace(url()); return; }
      on = here();
      if (fresh) {
        const state = page();
        const at = withoutCode(w.location.href);
        w.history.replaceState({ ...state, pkExit: 1 }, '', at);
        w.history.pushState({ ...state, pkIn: 1 }, '', at);
        on = undefined;
      }
      settle();
    },
    /** A sheet, dialog, menu or in-page step opened. Returns the function to call when it has closed. */
    open(onBack: () => boolean | void): () => void {
      const layer: Layer = { id: `${run}${++seq}`, onBack, placed: false };
      layers.push(layer);
      if (moving) waiting.push(settle); else settle();
      return () => {
        const at = layers.indexOf(layer);
        if (at >= 0) layers.splice(at, 1);
      };
    },
    /** For the app's own router: go to a page. */
    page(url: string, replace = false) {
      const move = () => {
        if (replace && here()) { waiting.unshift(move); back('tidy'); return; } // the page itself, not the layer over it
        if (replace) { w.history.replaceState({ ...w.history.state, pkIn: 1 }, '', url); return; }
        if (here()) w.history.replaceState({ pkIn: 1 }, '', url); // opened from a layer: no step back into it
        else w.history.pushState({ pkIn: 1 }, '', url);
        on = undefined;
      };
      if (moving) waiting.push(move); else move();
    },
    /** Run when no history step of ours is on its way. */
    whenStill(fn: () => void) { if (moving) waiting.push(fn); else fn(); },
  };
}

export const backNav = typeof window === 'undefined' ? null : createBackNav(window as unknown as Win);

/** Start for this browser tab. `base` is the app's address, e.g. "/book/". wayOut false: a public page, Back just leaves. */
export function startBackNav(launcherUrl: () => string, base: string, wayOut = true) {
  const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  backNav?.start(launcherUrl, wayOut && isFreshVisit({
    state: window.history.state, navigation: nav?.type, referrer: document.referrer, inside: window.location.origin + base, length: window.history.length,
  }));
}
