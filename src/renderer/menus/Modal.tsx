import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

const FOCUSABLE = 'input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled])'
// The dialogs open now, the topmost last: a dialog over another one takes Esc alone.
const open: symbol[] = []
// A modal form: Tab stays inside it, Esc closes it, and the focus goes back to where it was when it closes.
export function Modal({ label, onClose, onSubmit, children }: { label: string; onClose(): void; onSubmit(): void; children: ReactNode }) {
  const form = useRef<HTMLFormElement>(null)
  const close = useRef(onClose); close.current = onClose
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!form.current?.contains(document.activeElement)) form.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    const self = Symbol(label); open.push(self)
    // Esc closes it also when the focus left it (a button disabled while busy drops the focus to the body); taken
    // before anything else sees it, so it does not also deactivate the card behind.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || open[open.length - 1] !== self || form.current?.contains(document.activeElement)) return
      event.stopPropagation(); close.current()
    }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true); open.splice(open.indexOf(self), 1); previous?.focus() }
  }, [])
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); return }
    if (event.key !== 'Tab' || !form.current) return
    const items = [...form.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = items[0], last = items[items.length - 1], inside = form.current.contains(document.activeElement)
    if (!first) return
    if (event.shiftKey && (document.activeElement === first || !inside)) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && (document.activeElement === last || !inside)) { event.preventDefault(); first.focus() }
  }
  // A click on the backdrop does not take the focus out of the dialog.
  return <div className="modal-backdrop" onKeyDown={keyDown} onMouseDown={event => { if (event.target === event.currentTarget) event.preventDefault() }}>
    <form ref={form} role="dialog" aria-modal="true" aria-label={label} className="modal" onSubmit={event => { event.preventDefault(); onSubmit() }}>
      <h2>{label}</h2>
      {children}
    </form>
  </div>
}
