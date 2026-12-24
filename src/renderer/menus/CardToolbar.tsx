import { useContext, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStoreApi } from '@xyflow/react'
import { CardMenu, type CardMenuItem } from '../card-title'
import { CardGroups, Context, GridBar, Maximize, OffGrid } from '../cards/context'
import { canUnload, unloadCard, unloaded } from '../unload'
import { useContextMenu, type MenuEntry } from './ContextMenu'
import { FLEXIBLE, hasRoom } from './header-room'

const useMaximizable = (id: string) => { const maximize = useContext(Maximize), off = useContext(OffGrid); return maximize && !off.has(id) ? maximize : null }
type End = { label: 'Fechar' | 'Remover'; run(): void; confirm?: boolean }
// bar: only in the grid's bar, for an action the kind's own menu entries already have.
type Action = { label: string; title: string; run(): void; bar?: boolean }
type Event = { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }
// active: the only selected card. own: the kind's own entries, first in the "⋯" menu (a right click may give others).
// onOptions: the kind's own Opções (a component card opens its dialog), instead of the options modal.
// duplicable: false for a card main owns whole (a File: its association is main's, never copied by the renderer).
type CardActions = { id: string; title: string; active: boolean; end: End; onRename(): void; onOptions?(): void; actions?: Action[]; duplicable?: boolean; own?(): MenuEntry[] | Promise<MenuEntry[]> }
const entries = (items: CardMenuItem[]): MenuEntry[] => items.map(item => ({ label: item.label, note: item.hint, disabled: item.disabled, onSelect: item.onSelect, ...(item.children ? { children: async () => entries(item.children!()) } : {}) }))
const DUPLICATE = 'Cria um card igual ao lado (sem a sessão do agente)'

// A card's actions, everywhere they show: the right-click menu (show, like the Maestri's node menu: a right click also
// makes it the active card, as a first click), the active card's header (actions) and, in the grid, the bottom bar's
// toolbar (inside element). element goes in the card's root, outside its header, whose double click is not the menus'.
export function useCardMenu({ id, title, active, end, onRename, onOptions, actions = [], duplicable = true, own }: CardActions): { show(event: Event, own?: MenuEntry[]): void; element: ReactNode; actions: ReactNode } {
  const context = useContext(Context)
  const store = useStoreApi()
  const maximize = useMaximizable(id), groups = useContext(CardGroups), bar = useContext(GridBar)
  const { open, close, anchor, element } = useContextMenu()
  const options = () => onOptions ? onOptions() : context.options(id)
  const linkEntries = () => { const links = entries(context.links(id)); return links.length ? links : [{ label: 'Nenhum outro card neste projeto', disabled: true }] }
  // The kind's own entries, then every card's. links: also Conectar and Grupo, which a header with room shows itself.
  const items = (first: MenuEntry[], links: boolean): MenuEntry[] => {
    const connections = context.connections?.(id) ?? []
    return [
      ...first, ...(first.length ? ['separator' as const] : []),
      ...(maximize ? [{ label: maximize.maximized === id ? 'Restaurar' : 'Maximizar', onSelect: () => maximize.toggle(id) }] : []),
      { label: 'Renomear', onSelect: onRename },
      { label: 'Opções…', onSelect: options },
      ...actions.filter(action => !action.bar).map(action => ({ label: action.label, hint: action.title, onSelect: action.run })),
      ...(duplicable ? [{ label: 'Duplicar', hint: DUPLICATE, onSelect: () => void context.duplicate?.(id) }] : []),
      ...(!canUnload(store.getState().nodeLookup.get(id)?.type) ? [] : unloaded.all().has(id) ? [{ label: 'Recarregar', onSelect: () => unloaded.load(id) }] : [{ label: 'Descarregar', hint: 'Encerra a página para poupar memória; o que foi digitado nela e não salvo se perde', onSelect: () => void unloadCard(context.workspace, id, 'click').then(reason => { if (reason) context.error(`${title} continua carregado: ${reason}.`) }, error => context.error(String(error))) }]),
      'separator',
      ...(links ? [{ label: 'Conectar', children: async () => linkEntries() }] : []),
      { label: 'Conexões', disabled: !connections.length, children: async () => entries(connections) },
      ...(links && groups ? [{ label: 'Grupo', children: async () => entries(groups(id)) }] : [])
    ]
  }
  const show = (event: Event, first: MenuEntry[] = []) => {
    store.getState().addSelectedNodes([id])
    open(event, `Menu de ${title}`, [...items(first, true), 'separator',
      end.confirm ? { label: end.label, danger: true, children: [{ label: 'Confirmar remoção', danger: true, onSelect: end.run }] } : { label: end.label, danger: true, onSelect: end.run }])
  }
  // A header button's menu, under it; pressing the button again closes it.
  const under = (event: MouseEvent<HTMLElement>, label: string, list: () => MenuEntry[] | Promise<MenuEntry[]>) => {
    const button = event.currentTarget
    if (anchor === button) return close()
    const place = (rows: MenuEntry[]) => { if (button.isConnected) open(button, label, rows) }
    const rows = list()
    if (Array.isArray(rows)) place(rows); else void rows.then(place)
  }
  const header = active && !bar && <HeaderActions id={id} title={title} opened={anchor}
    connect={event => under(event, 'Conectar', linkEntries)}
    group={groups ? event => under(event, 'Grupo', () => entries(groups(id))) : undefined}
    more={(event, links) => under(event, `Menu de ${title}`, () => {
      const first = own?.() ?? []
      return Array.isArray(first) ? items(first, links) : first.catch(() => []).then(rows => items(rows, links))
    })}
    end={end} onEnd={event => end.confirm
      ? under(event, 'Confirmar remoção', () => [{ label: 'Manter' }, { label: 'Confirmar remoção', danger: true, onSelect: end.run }])
      : end.run()}/>
  return { show, actions: header, element: <>{element}{active && bar && createPortal(<GridToolbar id={id} title={title} end={end} onRename={onRename} options={options} actions={actions} duplicable={duplicable}/>, bar)}</> }
}

// Esc on a card's action (its menu closed) leaves the focus on the card's node; the canvas then ends the selection.
const focusNode = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)?.focus()

// The active card's actions, at the right of its header: Conectar (dragging from a handle onto a card still works),
// Grupo, "⋯" with the rest and the card's end (a running terminal closes, an ended one is removed, the others ask first).
// With no room for them Conectar and Grupo go into "⋯". nokey: the keys stay the buttons' own (React Flow's node would
// move the card on an arrow).
function HeaderActions({ id, title, opened, connect, group, more, end, onEnd }: { id: string; title: string; opened: HTMLElement | null; connect(event: MouseEvent<HTMLElement>): void; group?(event: MouseEvent<HTMLElement>): void; more(event: MouseEvent<HTMLElement>, links: boolean): void; end: End; onEnd(event: MouseEvent<HTMLElement>): void }) {
  const maximize = useMaximizable(id)
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(true)
  // Always measured as with the labels shown (tight comes off meanwhile, before any paint), so the answer never depends
  // on the last one. offsetWidth is not scaled by the canvas's zoom.
  const measure = () => {
    const own = box.current, header = own?.parentElement
    if (!own || !header?.clientWidth) return
    own.classList.remove('tight')
    const style = getComputedStyle(header)
    const others = ([...header.children] as HTMLElement[]).filter(child => child !== own).map(child => {
      const flexible = Object.keys(FLEXIBLE).find(name => child.classList.contains(name))
      return flexible ? Math.min(child instanceof HTMLInputElement ? Infinity : child.scrollWidth, FLEXIBLE[flexible]) : child.offsetWidth
    })
    const fits = hasRoom(header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), parseFloat(style.columnGap) || 0, others, own.offsetWidth)
    own.classList.toggle('tight', !fits)
    setRoom(fits)
  }
  const latest = useRef(measure)
  latest.current = measure
  // After every render (the title, the state or a button of the card's own may have changed) and when the card resizes.
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => latest.current())
    observer.observe(box.current!.parentElement!)
    return () => observer.disconnect()
  }, [])
  // These buttons appear under the pointer when a click on the header activates the card: the second click of a double
  // click that began on the header is still the header's (maximizar), and never closes the card.
  const pressed = useRef(false)
  const opens = (name: string) => ({ 'data-menu': name, 'aria-haspopup': 'menu' as const, 'aria-expanded': opened?.dataset.menu === name })
  return <div ref={box} className={`card-actions nodrag nokey${room ? '' : ' tight'}`} role="toolbar" aria-label={`Ações de ${title}`}
    onClickCapture={event => { if (event.detail > 1) event.stopPropagation(); else pressed.current = true }}
    onDoubleClick={event => { event.stopPropagation(); if (!pressed.current) maximize?.toggle(id) }}
    onKeyDown={event => { if (event.key === 'Escape') focusNode(id) }}>
    <span className="card-actions-labels">
      <button type="button" title="Liga a outro card (ou arraste de uma alça até ele)" {...opens('connect')} onClick={connect}>Conectar</button>
      {group && <button type="button" title="Põe o card num grupo ou tira dele" {...opens('group')} onClick={group}>Grupo</button>}
    </span>
    <button type="button" aria-label="Mais ações" title="Mais ações" {...opens('more')} onClick={event => more(event, !room)}>⋯</button>
    <button type="button" className="card-end" aria-label={end.label} title={end.label === 'Fechar' ? 'Fechar (encerra o terminal; o card fica)' : 'Remover o card'} {...(end.confirm ? opens('end') : {})} onClick={onEnd}>✕</button>
  </div>
}

// G4: in the grid the active card's actions live in the bottom bar, all as buttons; the menus open upwards.
function GridToolbar({ id, title, end, onRename, options, actions, duplicable }: { id: string; title: string; end: End; onRename(): void; options(): void; actions: Action[]; duplicable: boolean }) {
  const context = useContext(Context)
  const [confirming, setConfirming] = useState(false)
  const maximize = useMaximizable(id)
  const links = context.links(id), connections = context.connections?.(id)
  return <div className="card-toolbar nodrag nokey" role="toolbar" aria-label={`Ações de ${title}`}
    onKeyDown={event => { if (event.key === 'Escape' && !(event.target as Element).closest('[role=menu]')) focusNode(id) }}>
    <CardMenu label="Conectar" name="Conectar" hint="Liga a outro card" items={links.length ? links : [{ label: 'Nenhum outro card neste projeto', disabled: true }]}/>
    {/* The edges carry no label (5.34): Conexões lists the card's connections, each with Remover conexão. */}
    {connections && <CardMenu label="Conexões" name="Conexões" hint="As conexões deste card" items={connections.length ? connections : [{ label: 'Nenhuma conexão', disabled: true }]}/>}
    {maximize && <button aria-pressed={maximize.maximized === id} onClick={() => maximize.toggle(id)}>{maximize.maximized === id ? 'Restaurar' : 'Maximizar'}</button>}
    <button onClick={onRename}>Renomear</button>
    <button onClick={options}>Opções</button>
    {actions.map(action => <button key={action.label} title={action.title} onClick={action.run}>{action.label}</button>)}
    {duplicable && <button title={DUPLICATE} onClick={() => void context.duplicate?.(id)}>Duplicar</button>}
    {confirming
      ? <><button onClick={() => { setConfirming(false); end.run() }}>Confirmar remoção</button><button onClick={() => setConfirming(false)}>Manter</button></>
      : <button onClick={() => end.confirm ? setConfirming(true) : end.run()}>{end.label}</button>}
  </div>
}
