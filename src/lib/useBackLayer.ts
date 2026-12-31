import { useEffect, useRef, useState, type RefObject } from 'react';
import { backNav } from './backNav';

/** While `open`, the phone's Back button calls onBack instead of leaving the page. Return false to stay open. */
export function useBackLayer(open: boolean, onBack: () => boolean | void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => (open ? backNav?.open(() => latest.current()) : undefined), [open]);
}

/** The same for a part drawn inline: render it while that part is open. */
export function BackLayer({ onBack }: { onBack: () => boolean | void }): null {
  useBackLayer(true, onBack);
  return null;
}

/** Whether the person typed something in this part (a search box does not count). */
export function useTyped(box: RefObject<HTMLElement | null>, open = true): RefObject<boolean> {
  const typed = useRef(false);
  useEffect(() => {
    const node = box.current;
    typed.current = false;
    if (!open || !node) return;
    const on = (e: Event) => {
      const el = e.target as HTMLInputElement;
      if (el.matches('textarea, input:not([type=search]):not([type=checkbox]):not([type=radio]):not([type=file])') && !el.closest('[data-no-ask]')) typed.current = true;
    };
    node.addEventListener('input', on);
    return () => node.removeEventListener('input', on);
  }, [open]);
  return typed;
}

/** A page with unsaved work: while `dirty`, Back asks first. Show the question while `asking`. */
export function usePageGuard(dirty: boolean): { asking: boolean; stay: () => void; leave: () => void } {
  const [asking, setAsking] = useState(false);
  const [left, setLeft] = useState(false);
  useBackLayer(dirty && !left, () => { setAsking(true); return false; });
  return { asking, stay: () => setAsking(false), leave: () => { setAsking(false); setLeft(true); setTimeout(() => window.history.back(), 50); } };
}
