/**
 * Pickiti rule: sheets, pop-ups and search results must stay ABOVE the phone keyboard.
 *
 * Mobile browsers (Chrome on Android, Safari on iPhone) open the keyboard over the page without
 * shrinking fixed overlays, so a search sheet's results end up hidden behind the keyboard.
 * This tracks how much of the window the keyboard covers (visualViewport) and, while a text field
 * inside a fixed overlay has focus, lifts that overlay's bottom edge above the keyboard and caps
 * the panel holding the field to the visible height (its own scroll area then fits).
 *
 * Framework-free: works for any markup (Tailwind `fixed inset-0`, `.modal-overlay`, inline styles).
 * Inside the Pickiti Android app the shell already shrinks the page, so the measured cover is 0
 * and nothing changes. Also exposes `--pk-kb` and `html.pk-kb-open` for app-specific CSS.
 *
 * Pair with `interactive-widget=resizes-content` in the viewport meta tag.
 * Source of truth: pickiti-app-kit/sdk/client/keyboardSafe.ts — copy, don't fork.
 */

type Saved = { el: HTMLElement; bottom: string; maxHeight: string; overflowY: string };

const NON_TEXT_INPUTS = new Set([
    'checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden',
]);

function isTextField(el: Element | null): el is HTMLElement {
    if (!el) return false;
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(el.type);
    return (el as HTMLElement).isContentEditable === true;
}

function nearestFixed(el: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = el.parentElement;
    while (node && node !== document.body) {
        if (getComputedStyle(node).position === 'fixed') return node;
        node = node.parentElement;
    }
    return null;
}

export function installKeyboardSafe(): void {
    if (typeof window === 'undefined') return;
    const w = window as Window & { __pkKeyboardSafe?: boolean };
    if (w.__pkKeyboardSafe) return;
    w.__pkKeyboardSafe = true;

    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let saved: Saved[] = [];
    let lastInset = -1;
    let lastTarget: HTMLElement | null = null;

    const save = (el: HTMLElement) =>
        saved.push({ el, bottom: el.style.bottom, maxHeight: el.style.maxHeight, overflowY: el.style.overflowY });

    const restore = () => {
        for (const s of saved) {
            s.el.style.bottom = s.bottom;
            s.el.style.maxHeight = s.maxHeight;
            s.el.style.overflowY = s.overflowY;
        }
        saved = [];
        lastTarget = null;
    };

    const lift = (fixed: HTMLElement, field: HTMLElement, inset: number) => {
        if (lastTarget !== fixed) {
            restore();
            save(fixed);
            lastTarget = fixed;
        }
        fixed.style.bottom = `${inset}px`;
        const top = Math.max(0, fixed.getBoundingClientRect().top);
        const visible = Math.max(120, window.innerHeight - inset - top);
        fixed.style.maxHeight = `${visible}px`;
        if (getComputedStyle(fixed).overflowY === 'visible') fixed.style.overflowY = 'auto';

        // The panel inside a full-screen backdrop (e.g. max-h-[85vh]) must fit the shrunk backdrop.
        let panel: HTMLElement | null = field;
        while (panel && panel.parentElement !== fixed) panel = panel.parentElement;
        if (panel && panel !== field) {
            save(panel);
            panel.style.maxHeight = '100%';
        }
    };

    const update = () => {
        const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        // Ignore small differences (toolbars collapsing, pinch-zoom rounding).
        const inset = covered > 80 ? covered : 0;
        if (inset !== lastInset) {
            lastInset = inset;
            root.style.setProperty('--pk-kb', `${inset}px`);
            root.classList.toggle('pk-kb-open', inset > 0);
        }
        const active = document.activeElement;
        const fixed = inset > 0 && isTextField(active) ? nearestFixed(active) : null;
        if (fixed && isTextField(active)) lift(fixed, active, inset);
        else if (saved.length) restore();
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusout', () => window.setTimeout(update, 50));
    document.addEventListener('focusin', (e) => {
        const el = e.target as Element | null;
        if (!isTextField(el)) return;
        // Once the keyboard has finished opening, lift the overlay and show the field itself.
        window.setTimeout(() => {
            update();
            if (document.activeElement === el) el.scrollIntoView({ block: 'nearest' });
        }, 350);
    });

    update();
}
