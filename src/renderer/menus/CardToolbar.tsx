import { useContext, useState } from 'react'
import { NodeToolbar, Position, useStoreApi } from '@xyflow/react'
import { CardMenu, type CardMenuItem } from '../card-title'
import { createPortal } from 'react-dom'
import { CardGroups, Context, GridBar, Maximize, OffGrid } from '../cards/context'
import { canUnload, unloadCard, unloaded } from '../unload'
import { useContextMenu, type MenuEntry } from './ContextMenu'

const useMaximizable = (id: string) => { const maximize = useContext(Maximize), off = useContext(OffGrid); return maximize && !off.has(id) ? maximize : null }
type End ={ label: 'Fechar' | 'Remover'; run(): void; confirm?: boolean }
const entries = (items: CardMenuItem[]): MenuEntry[] => items.map(item => ({ label: item.label, hint: item.hint, disabled: item.disabled, onSelect: item.onSelect, ...(item.children ? { children: async () => entries(item.children!()) } : {}) }))
// The card's right-click menu (like the Maestri's node menu): its kind's own entries first (a terminal's clipboard),
// then what its floating menu offers, the end last. A right click also makes it the active card, as a first click.
// onOptions: the kind's own Opções (a component card opens its dialog), instead of the options modal.
// duplicable: false for a card main owns whole (a File: its association is main's, never copied by the renderer).
export function useCardMenu({ id, title, end, onRename, onOptions, actions = [], duplicable = true }: { id: string; title: string; end: End; onRename(): void; onOptions?(): void; actions?: { label: string; title: string; run(): void }[]; duplicable?: boolean }) {
  const context = useContext(Context)
  const store = useStoreApi()
  const maximize = useMaximizable(id), groups = useContext(CardGroups)
  const { open, element } = useContextMenu()
  const show = (event: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, own: MenuEntry[] = []) => {
    store.getState().addSelectedNodes([id])
    const connections = context.connections?.(id) ?? []
    open(event, `Menu de ${title}`, [
      ...own, ...(own.length ? ['separator' as const] : []),
      ...(maximize ? [{ label: maximize.maximized === id ? 'Restaurar' : 'Maximizar', onSelect: () => maximize.toggle(id) }] : []),
      { label: 'Renomear', onSelect: onRename },
      { label: 'Opções…', onSelect: () => onOptions ? onOptions() : context.options(id) },
      ...actions.map(action => ({ label: action.label, hint: action.title, onSelect: action.run })),
      ...(duplicable ? [{ label: 'Duplicar', hint: 'Cria um card igual ao lado (sem a sessão do agente)', onSelect: () => void context.duplicate?.(id) }] : []),
      ...(!canUnload(store.getState().nodeLookup.get(id)?.type) ? [] : unloaded.all().has(id) ? [{ label: 'Recarregar', onSelect: () => unloaded.load(id) }] : [{ label: 'Descarregar', hint: 'Encerra a página para poupar memória; o que foi digitado nela e não salvo se perde', onSelect: () => void unloadCard(context.workspace, id, 'click').then(reason => { if (reason) context.error(`${title} continua carregado: ${reason}.`) }, error => context.error(String(error))) }]),
      'separator',
      { label: 'Conectar', children: async () => { const links = entries(context.links(id)); return links.length ? links : [{ label: 'Nenhum outro card neste projeto', disabled: true }] } },
      { label: 'Conexões', disabled: !connections.length, children: async () => entries(connections) },
      ...(groups ? [{ label: 'Grupo', children: async () => entries(groups(id)) }] : []),
      'separator',
      end.confirm ? { label: end.label, danger: true, children: [{ label: 'Confirmar remoção', danger: true, onSelect: end.run }] } : { label: end.label, danger: true, onSelect: end.run }
    ])
  }
  return { show, element }
}

// The active card's floating menu (A2b), the actions the old bar and the "⋯" menu had: Conectar (the cards it can be
// linked to; dragging from a handle onto a card still works), Renomear, Opções (the modal of A1b) and the card's end:
// a running terminal closes, an ended one is removed, a note asks first. nokey: its keys stay its own (React Flow's
// node would move the card on an arrow and deselect it on the Escape that closes Conectar).
// dev: the development-only actions (a delivery fixture's capture), in a menu of their own when there are any.
// actions: the kind's own (a terminal's Limpar); Duplicar is every card's (§6). Esc leaves the menu with the focus on
// the card's node (the canvas then ends the selection as before).
export function CardToolbar({ id, title, active, end, onRename, onOptions, dev = [], actions = [], duplicable = true }: { id: string; title: string; active: boolean; end: End; onRename(): void; onOptions?(): void; dev?: CardMenuItem[]; actions?: { label: string; title: string; run(): void }[]; duplicable?: boolean }) {
  const context = useContext(Context)
  const [confirming, setConfirming] = useState(false)
  // Maximizar (plano-maximizar-card): null outside the canvas; in the grid only a card in a slot rises.
  const maximize = useMaximizable(id)
  const bar = useContext(GridBar)
  const links = active ? context.links(id) : []
  // The edges carry no label (5.34): Conexões lists the card's connections, each with Remover conexão, in both views.
  const connections = active ? context.connections?.(id) ?? [] : null
  const toolbar = <div className="card-toolbar nodrag nokey" role="toolbar" aria-label={`Ações de ${title}`}
      onKeyDown={event => { if (event.key === 'Escape' && !(event.target as Element).closest('[role=menu]')) document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)?.focus() }}>
      <CardMenu label="Conectar" name="Conectar" hint={context.grid ? 'Liga a outro card' : 'Liga a outro card (ou arraste de uma alça até ele)'} items={links.length ? links : [{ label: 'Nenhum outro card neste projeto', disabled: true }]}/>
      {connections && <CardMenu label="Conexões" name="Conexões" hint="As conexões deste card" items={connections.length ? connections : [{ label: 'Nenhuma conexão', disabled: true }]}/>}
      {maximize && <button aria-pressed={maximize.maximized === id} onClick={() => maximize.toggle(id)}>{maximize.maximized === id ? 'Restaurar' : 'Maximizar'}</button>}
      <button onClick={onRename}>Renomear</button>
      <button onClick={() => onOptions ? onOptions() : context.options(id)}>Opções</button>
      {actions.map(action => <button key={action.label} title={action.title} onClick={action.run}>{action.label}</button>)}
      {duplicable && <button title="Cria um card igual ao lado (sem a sessão do agente)" onClick={() => void context.duplicate?.(id)}>Duplicar</button>}
      {dev.length > 0 && <CardMenu label="Dev" name="Dev" hint="Ações de desenvolvimento" items={dev}/>}
      {confirming
        ? <><button onClick={() => { setConfirming(false); end.run() }}>Confirmar remoção</button><button onClick={() => setConfirming(false)}>Manter</button></>
        : <button onClick={() => end.confirm ? setConfirming(true) : end.run()}>{end.label}</button>}
    </div>
  // G4: in the grid the menu lives in the bottom bar (no band reserved above the cells).
  if (bar) return active ? createPortal(toolbar, bar) : null
  return <NodeToolbar isVisible={active} position={Position.Top} align="start" offset={8}>{toolbar}</NodeToolbar>
}
