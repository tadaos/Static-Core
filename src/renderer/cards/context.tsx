import { createContext, useContext, type ReactNode } from 'react'
import { Handle, Position, useConnection } from '@xyflow/react'
import type { AutoResumeProgress } from '../../../packages/protocol'
import type { ComponentCardNodeSummary } from '../../../packages/protocol/components'
import type { CardMenuItem } from '../card-title'

// links: the cards this one can be connected to (L4.3, Conectar); options: opens the card's options modal (A1b);
// autoResume: the card's item in the boot's auto-resume (§6.5), and its cancel; capture: this run may collect a
// delivery fixture (dev only); visible: its workspace is the one on screen (A4: a hidden one is not polled); settled:
// the layout saves sent so far have landed (main knows a card just drawn). grid: the workspace shows the grid (B1),
// where the edges are not drawn. connections: the card's connections for its menu, in both views (edges carry no
// label).
// switchComponent (C1): a component card to its factory original or a copy of it (rejects with main's code).
export type CardContext = { switchComponent?: (id: string, componentId: string) => Promise<void>; cardSummary?: (id: string) => ComponentCardNodeSummary | undefined; duplicate?: (id: string) => Promise<void>; capture?: boolean; visible?: boolean; settled?: () => Promise<void>; grid?: boolean; connections?: (id: string) => CardMenuItem[]; workspace: string; noteSaved: (id: string, text: string, revision: number) => void; rename: (id: string, title: string) => void; reopen: (id: string, resume: boolean) => Promise<void>; remove: (id: string) => Promise<void>; error: (message: string) => void; links: (id: string) => CardMenuItem[]; options: (id: string) => void; autoResume: (id: string) => AutoResumeProgress | undefined; cancelAutoResume: (id: string) => Promise<void> }
export const Context = createContext<CardContext>({ workspace: '', noteSaved() {}, rename() {}, async reopen() {}, async remove() {}, error() {}, links: () => [], options() {}, autoResume: () => undefined, async cancelAutoResume() {} })
// An inactive card's body is covered (A2a): the first click activates the card instead of reaching the terminal or the
// note, and the wheel over it moves the canvas.
// The cards the grid keeps off it (B1): mounted but not on screen, so they are neither visible nor active.
export const OffGrid = createContext<ReadonlySet<string>>(new Set())
// A card is on screen when its workspace is and, in the grid, it has a slot.
export function useVisible(id: string) { return useContext(Context).visible !== false && !useContext(OffGrid).has(id) }
export function Shield({ active }: { active: boolean }) { return active ? null : <div className="card-shield" aria-hidden="true"/> }

// The React Flow side of a card, used only by the node wrappers: a card body renders the same outside the canvas.
// While a connection is being dragged, every other card is a drop target, not only its small handles (onConnectEnd).
export const useDropTarget = (id: string) => useConnection(connection => connection.inProgress && connection.fromNode.id !== id)
export function Ports() { return <><Handle type="target" position={Position.Left}/><Handle type="source" position={Position.Right}/></> }
// What a card body receives from its wrapper: the handles go where the body places them.
// active: the card is the canvas's selection (A2a); a body outside the canvas is always active.
export type CardBodyProps = { id: string; data: Record<string, unknown>; dropTarget: boolean; ports?: ReactNode; active?: boolean }
