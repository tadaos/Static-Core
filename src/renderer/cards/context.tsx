import { createContext, useContext, type ReactNode } from 'react'
import { Handle, Position, useConnection } from '@xyflow/react'
import type { AutoResumeProgress, LinkTag } from '../../../packages/protocol'
import type { ComponentActionProposal, ComponentCardNodeSummary } from '../../../packages/protocol/components'
import type { ConversationPatch } from '../../../packages/protocol/conversations'
import type { CardMenuItem } from '../card-title'
import { ignoresDoubleClick } from '../canvas/maximize'

// links: the cards this one can be connected to (L4.3, Conectar); options: opens the card's options modal (A1b);
// autoResume: the card's item in the boot's auto-resume (§6.5), and its cancel; capture: this run may collect a
// delivery fixture (dev only); visible: its workspace is the one on screen (A4: a hidden one is not polled); settled:
// the layout saves sent so far have landed (main knows a card just drawn). grid: the workspace shows the grid (B1),
// where the edges are drawn by its own layer (G5). connections: the card's connections for its menu, in both views (edges carry no
// label).
// configureAgent: how the conversation an agent card shows runs (contrato 6.10). remove: an agent
// card with a conversation working or waiting asks the person first (CloseAgentCard); with options it does not ask:
// interrupt true stops those first, false lets them go on without a card.
// switchComponent (C1): a component card to its factory original or a copy of it (rejects with main's code).
export type CardContext = { actionFor?: (id: string) => ComponentActionProposal | undefined; decideAction?: (proposal: ComponentActionProposal, approve: boolean) => Promise<unknown>; switchComponent?: (id: string, componentId: string) => Promise<void>; cardSummary?: (id: string) => ComponentCardNodeSummary | undefined; duplicate?: (id: string) => Promise<void>; capture?: boolean; visible?: boolean; settled?: () => Promise<void>; grid?: boolean; connections?: (id: string) => CardMenuItem[]; workspace: string; noteSaved: (id: string, text: string, revision: number) => void; setNoteMode?: (id: string, mode: 'read' | 'edit') => void; configureAgent?: (id: string, patch: ConversationPatch) => void; rename: (id: string, title: string) => void; reopen: (id: string, resume: boolean) => Promise<void>; remove: (id: string, options?: { interrupt?: boolean }) => Promise<void>; error: (message: string) => void; links: (id: string) => CardMenuItem[]; options: (id: string) => void; autoResume: (id: string) => AutoResumeProgress | undefined; cancelAutoResume: (id: string) => Promise<void> }
export const Context = createContext<CardContext>({ workspace: '', noteSaved() {}, rename() {}, async reopen() {}, async remove() {}, error() {}, links: () => [], options() {}, autoResume: () => undefined, async cancelAutoResume() {} })
// An inactive card's body is covered (A2a): the first click activates the card instead of reaching the terminal or the
// note, and the wheel over it moves the canvas.
// The cards the grid keeps off it (B1): mounted but not on screen, so they are neither visible nor active.
export const OffGrid = createContext<ReadonlySet<string>>(new Set())
// G4: in the grid the active card's actions live in the bottom bar; this is where they go (null outside the grid).
export const GridBar = createContext<HTMLElement | null>(null)
// A card is on screen when its workspace is and, in the grid, it has a slot.
export function useVisible(id: string) { return useContext(Context).visible !== false && !useContext(OffGrid).has(id) }
// 6.9: a card's Grupo entries for its menu (join, leave, new); null where groups are not shown (the grid, maximized).
export const CardGroups = createContext<((id: string) => CardMenuItem[]) | null>(null)
// Maximizar (plano-maximizar-card): the canvas's maximized card and its toggle; null outside the canvas, where the
// header neither toggles nor shows the button.
export const Maximize = createContext<{ maximized: string | null; toggle(id: string): void } | null>(null)
// A card's header: its double click (not on its controls) and its ⤢ button toggle this card. `nopan` keeps the native
// dblclick from React Flow's double-click zoom (d3 listens below React's root, so stopPropagation alone is too late);
// the header stays a drag handle (React Flow drags by noDragClassName only).
// G5: in the grid (not maximized) a card's header names the cards it is connected to; null elsewhere.
export const GridTags = createContext<((id: string) => LinkTag[]) | null>(null)
function Tags({ id }: { id: string }) {
  const tags = useContext(GridTags)?.(id) ?? []
  return tags.length ? <span className="link-tags" aria-label="Conexões">{tags.map(tag => <small key={tag.text} className="link-tag" title={tag.title}>{tag.text}</small>)}</span> : null
}
export function CardHeader({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const maximize = useContext(Maximize)
  if (!maximize) return <header>{children}</header>
  const on = maximize.maximized === id
  return <header className="nopan" onDoubleClick={event => { if (ignoresDoubleClick(event.target)) return; event.stopPropagation(); maximize.toggle(id) }}>{children}<Tags id={id}/>
    <button className="card-maximize nodrag" aria-pressed={on} aria-label={`${on ? 'Restaurar' : 'Maximizar'} ${title}`} title={on ? 'Restaurar (duplo clique no cabeçalho)' : 'Maximizar (duplo clique no cabeçalho)'} onClick={() => maximize.toggle(id)}>⤢</button></header>
}
export function Shield({ active }: { active: boolean }) { return active ? null : <div className="card-shield" aria-hidden="true"/> }

// The React Flow side of a card, used only by the node wrappers: a card body renders the same outside the canvas.
// While a connection is being dragged, every other card is a drop target, not only its small handles (onConnectEnd).
export const useDropTarget = (id: string) => useConnection(connection => connection.inProgress && connection.fromNode.id !== id)
export function Ports() { return <><Handle type="target" position={Position.Left}/><Handle type="source" position={Position.Right}/></> }
// What a card body receives from its wrapper: the handles go where the body places them.
// active: the card is the canvas's selection (A2a); a body outside the canvas is always active.
export type CardBodyProps = { id: string; data: Record<string, unknown>; dropTarget: boolean; ports?: ReactNode; active?: boolean }
