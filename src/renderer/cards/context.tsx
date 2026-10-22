import { createContext, type ReactNode } from 'react'
import { Handle, Position, useConnection } from '@xyflow/react'
import type { CardMenuItem } from '../card-title'

export type CardContext = { workspace: string; noteSaved: (id: string, text: string, revision: number) => void; rename: (id: string, title: string) => void; reopen: (id: string, resume: boolean) => Promise<void>; remove: (id: string) => Promise<void>; error: (message: string) => void; links: (id: string) => CardMenuItem[] }
export const Context = createContext<CardContext>({ workspace: '', noteSaved() {}, rename() {}, async reopen() {}, async remove() {}, error() {}, links: () => [] })
// Shared by every card: rename, and "Ligar a…" (L4.3), which connects without dragging between handles.
export const cardMenu = (context: CardContext, id: string, rename: (editing: boolean) => void): CardMenuItem[] =>
  [{ label: 'Renomear', onSelect: () => rename(true) }, { label: 'Ligar a…', children: () => context.links(id) }]

// The React Flow side of a card, used only by the node wrappers: a card body renders the same outside the canvas.
// While a connection is being dragged, every other card is a drop target, not only its small handles (onConnectEnd).
export const useDropTarget = (id: string) => useConnection(connection => connection.inProgress && connection.fromNode.id !== id)
export function Ports() { return <><Handle type="target" position={Position.Left}/><Handle type="source" position={Position.Right}/></> }
// What a card body receives from its wrapper: the handles go where the body places them.
export type CardBodyProps = { id: string; data: Record<string, unknown>; dropTarget: boolean; ports?: ReactNode }
