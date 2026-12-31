import { useEffect, useRef } from 'react'
import { useBackLayer } from '../../lib/useBackLayer'
import { useConfirm } from '../ConfirmDialog'

/**
 * Put this inside a hand-made pop-up: the phone's Back button closes that pop-up only (handbook STD-34).
 * When text typed in it is still there unsent, it asks first and keeps the text on "Cancel" or Back.
 */
export function OverlayBack({ onBack }: { onBack: () => boolean | void }) {
  const mark = useRef<HTMLSpanElement>(null)
  const { confirm, dialog } = useConfirm()
  // Each text box the person typed in, with what it held before.
  const typed = useRef(new Map<HTMLInputElement | HTMLTextAreaElement, string>())

  useEffect(() => {
    const box = mark.current?.parentElement
    if (!box) return
    const field = (e: Event) => {
      const el = e.target as HTMLInputElement
      return el.matches?.('textarea, input:not([type=search]):not([type=checkbox]):not([type=radio]):not([type=file])') && !el.closest('[data-no-ask]') ? el : null
    }
    const before = new WeakMap<Element, string>()
    const onFocus = (e: Event) => { const el = field(e); if (el && !before.has(el)) before.set(el, el.value) }
    const onInput = (e: Event) => { const el = field(e); if (el && !typed.current.has(el)) typed.current.set(el, before.get(el) ?? '') }
    box.addEventListener('focusin', onFocus)
    box.addEventListener('input', onInput)
    return () => { box.removeEventListener('focusin', onFocus); box.removeEventListener('input', onInput) }
  }, [])

  useBackLayer(true, () => {
    const unsent = [...typed.current].some(([el, was]) => el.isConnected && el.value.trim() !== '' && el.value !== was)
    if (!unsent) return onBack()
    void confirm({ title: 'Leave without saving?', message: 'What you typed will be lost.', confirmLabel: 'Leave', tone: 'danger' })
      .then(ok => { if (ok) onBack() })
    return false
  })

  // The question is drawn on <body>; its clicks must not reach the pop-up's own "click outside to close".
  return <span ref={mark} hidden onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>{dialog}</span>
}
