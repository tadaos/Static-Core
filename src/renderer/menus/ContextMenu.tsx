import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

// The right-click menus (like the Maestri's: the canvas's Adicionar, each card's own actions). An entry runs its action
// and closes the menu; one with children opens them beside it (hover, click or →). Esc, a click outside, the wheel or
// another right click close it; ↑ ↓ move, Enter runs, ← goes back. Separators group the entries.
export type MenuEntry = { label: string; hint?: string; disabled?: boolean; danger?: boolean; onSelect?(): void; children?: MenuEntry[] | (() => Promise<MenuEntry[]>) } | 'separator'
export type MenuAt = { x: number; y: number; label: string; items: MenuEntry[] }

export function useContextMenu() {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const open = useCallback((event: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, label: string, items: MenuEntry[]) => {
    event.preventDefault(); event.stopPropagation()
    setMenu({ x: event.clientX, y: event.clientY, label, items })
  }, [])
  const element = menu && <ContextMenu {...menu} onClose={() => setMenu(null)}/>
  return { open, element, isOpen: menu !== null }
}

function List({ x, y, label, items, onClose, onBack, depth, flip }: MenuAt & { onClose(): void; onBack?(): void; depth: number; flip?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: x, top: y })
  const [sub, setSub] = useState<{ index: number; items: MenuEntry[]; x: number; y: number; flip: number } | null>(null)
  // Kept inside the window: left of the point (a submenu: left of its parent, flip) and up when it would cross an edge.
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect(), width = window.innerWidth, height = window.innerHeight
    const left = x + box.width > width - 4 ? Math.max(4, (flip ?? x) - box.width) : x
    setPlace({ left, top: y + box.height > height - 4 ? Math.max(4, height - box.height - 4) : y })
  }, [x, y, flip])
  // A right click also activates the card, which takes the focus for its terminal or note: the menu takes it back after.
  useEffect(() => {
    if (sub) return
    const first = () => ref.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus()
    first(); const frame = requestAnimationFrame(first)
    return () => cancelAnimationFrame(frame)
  }, [sub === null])
  const expand = async (index: number, entry: Exclude<MenuEntry, 'separator'>, target: HTMLElement, focus = false) => {
    if (!entry.children) return setSub(null)
    const box = target.getBoundingClientRect()
    const children = typeof entry.children === 'function' ? await entry.children() : entry.children
    setSub({ index, items: children.length ? children : [{ label: 'Nada aqui', disabled: true }], x: box.right + 2, y: box.top - 4, flip: ref.current!.getBoundingClientRect().left - 2 })
    if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(`.context-menu[data-depth="${depth + 1}"] [role=menuitem]:not(:disabled)`)?.focus())
  }
  const run = (entry: Exclude<MenuEntry, 'separator'>, index: number, target: HTMLElement) => {
    if (entry.disabled) return
    if (entry.children) return void expand(index, entry, target, true)
    onClose(); entry.onSelect?.()
  }
  const keys = (event: React.KeyboardEvent) => {
    const buttons = [...ref.current!.querySelectorAll<HTMLElement>(':scope > [role=menuitem]:not(:disabled)')]
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); buttons[(at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus() }
    else if (event.key === 'ArrowLeft' && onBack) { event.preventDefault(); event.stopPropagation(); onBack() }
    else if (event.key === 'ArrowRight' && at >= 0) { event.preventDefault(); buttons[at].click() }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
    else if (event.key === 'Tab') event.preventDefault()
  }
  return <>
    <div ref={ref} className="context-menu" role="menu" aria-label={label} data-depth={depth} style={{ left: place.left, top: place.top }} onKeyDown={keys} onContextMenu={event => event.preventDefault()}>
      {items.map((entry, index) => entry === 'separator'
        ? <hr key={index} role="separator"/>
        : <button key={index} role="menuitem" type="button" disabled={entry.disabled} title={entry.hint} className={`${entry.danger ? 'danger' : ''}${sub?.index === index ? ' open' : ''}`} aria-haspopup={entry.children ? 'menu' : undefined} aria-expanded={entry.children ? sub?.index === index : undefined}
          onMouseEnter={event => { if (entry.children && !entry.disabled) void expand(index, entry, event.currentTarget); else if (sub) setSub(null) }}
          onClick={event => run(entry, index, event.currentTarget)}>
          <span>{entry.label}</span>{entry.children && <span aria-hidden className="context-menu-more">›</span>}
        </button>)}
    </div>
    {sub && <List x={sub.x} y={sub.y} flip={sub.flip} label={(items[sub.index] as { label: string }).label} items={sub.items} depth={depth + 1} onClose={onClose}
      onBack={() => { const index = sub.index; setSub(null); requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLElement>(':scope > [role=menuitem]')[items.slice(0, index).filter(entry => entry !== 'separator').length]?.focus()) }}/>}
  </>
}

export function ContextMenu({ onClose, ...menu }: MenuAt & { onClose(): void }): ReactNode {
  const restore = useRef(document.activeElement as HTMLElement | null)
  const close = useCallback(() => { onClose(); restore.current?.focus?.() }, [onClose])
  useEffect(() => {
    const outside = (event: Event) => { if (!(event.target instanceof Element) || !event.target.closest('.context-menu')) onClose() }
    // Esc closes it wherever the focus is (it never reaches the card or the canvas behind).
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !(event.target instanceof Element && event.target.closest('.context-menu'))) { event.preventDefault(); event.stopPropagation(); close() } }
    window.addEventListener('pointerdown', outside, true); window.addEventListener('wheel', outside, true); window.addEventListener('blur', onClose); window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('wheel', outside, true); window.removeEventListener('blur', onClose); window.removeEventListener('keydown', escape, true) }
  }, [onClose, close])
  return createPortal(<List {...menu} depth={0} onClose={close}/>, document.body)
}
