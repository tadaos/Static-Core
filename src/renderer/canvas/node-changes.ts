import { applyNodeChanges, type NodeChange } from '@xyflow/react'
import type { CanvasNode, Layout } from '../../../packages/protocol'
import { wholePosition } from './snap'

// React Flow's changes on the layout's cards. Positions stay whole (snap.ts): a dragged card never rests on a fraction
// of a pixel. The selection is the canvas's own, never the layout's.
export function changeNodes(layout: Layout, changes: NodeChange[]): Layout {
  const kept = changes.filter(change => change.type !== 'select').map(change => change.type === 'position' && change.position ? { ...change, position: wholePosition(change.position) } : change)
  return kept.length ? { ...layout, nodes: applyNodeChanges(kept, layout.nodes) as CanvasNode[] } : layout
}
// One frame of a drag or a resize (a resize from the left or the top moves the card too): React Flow says when each
// ends (dragging or resizing false). inResize: a card is being resized, so its size measured again is a frame too; any
// other time a measured size is saved at once, which is how main learns that this view has a card it added (keep-files).
export function passingChanges(changes: NodeChange[], inResize = false): boolean {
  const resizing = changes.some(change => change.type === 'dimensions' && change.resizing === true)
  return changes.every(change => change.type === 'select' || (change.type === 'position' ? change.dragging === true || resizing
    : change.type === 'dimensions' && (change.resizing === true || (inResize && change.resizing === undefined))))
}

// A card made for a cell of the grid: the first of the kind asked for that was not there. Another kind is somebody
// else's (a note an agent made while the form of an agent card was open).
export type CellIntent = { cell: string; kind: string; known: ReadonlySet<string> }
export const cardFor = (wanted: CellIntent, nodes: readonly CanvasNode[]) => nodes.find(node => !wanted.known.has(node.id) && node.type === wanted.kind.split(':')[0])

// The nodes as React Flow gets them, each the same object as before while nothing in it changed: it draws again only the
// cards whose object is another.
type Shown = { id: string }
const flat = (a: object, b: object) => { const x = Object.entries(a); return x.length === Object.keys(b).length && x.every(([key, value]) => Object.is(value, (b as Record<string, unknown>)[key])) }
const NESTED = ['position', 'domAttributes']
function same(a: Shown, b: Shown) {
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every(key => key in y && (Object.is(x[key], y[key]) || (NESTED.includes(key) && !!x[key] && !!y[key] && flat(x[key] as object, y[key] as object))))
}
export function reuseNodes<T extends Shown>(before: readonly T[], next: T[]): T[] {
  const known = new Map(before.map(node => [node.id, node]))
  return next.map(node => { const old = known.get(node.id); return old && same(old, node) ? old : node })
}
