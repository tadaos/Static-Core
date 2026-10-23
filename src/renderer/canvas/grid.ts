import type { CanvasNode, GridSplit, Layout } from '../../../packages/protocol'

// The grid's quadrants (B1, plano §4.6), as fractions of the area left for them: each split lists its cells in slot order.
type Cell = { x: number; y: number; width: number; height: number }
const half = 1 / 2, third = 1 / 3
export const SPLITS: Record<GridSplit, { label: string; cells: Cell[] }> = {
  '2x2': { label: '2×2', cells: [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({ x: x * half, y: y * half, width: half, height: half })) },
  '3x3': { label: '3×3', cells: Array.from({ length: 9 }, (_, slot) => ({ x: (slot % 3) * third, y: Math.floor(slot / 3) * third, width: third, height: third })) },
  '1+2': { label: '1+2', cells: [{ x: 0, y: 0, width: half, height: 1 }, { x: half, y: 0, width: half, height: half }, { x: half, y: half, width: half, height: half }] },
  '2+1': { label: '2+1', cells: [{ x: 0, y: 0, width: half, height: half }, { x: 0, y: half, width: half, height: half }, { x: half, y: 0, width: half, height: 1 }] }
}
export const DEFAULT_SPLIT: GridSplit = '2x2'
export const splitOf = (layout: Layout): GridSplit => layout.view?.split ?? DEFAULT_SPLIT

// data.grid: the card's slot; out, a card the user took off the grid, which keeps its slot as the preferred one.
type Grid = { slot: number; out?: true }
export function gridOf(node: CanvasNode): Grid | undefined {
  const grid = node.data.grid as Partial<Grid> | undefined
  return grid && Number.isInteger(grid.slot) && grid.slot! >= 0 ? { slot: grid.slot!, ...(grid.out === true ? { out: true } : {}) } : undefined
}

// Where each card goes in a grid of `count` slots: the cards in the grid keep theirs (the first one when two share it);
// a card taken off returns to its preferred slot when it is free; the others (no slot, a slot this split lacks, a
// shared one) take the next free slot, in the layout's order, and the cards off the grid last. Whatever does not fit is
// off the grid (`off`, in the layout's order).
export function gridPlacement(nodes: CanvasNode[], count: number): { slots: Record<string, number>; off: string[] } {
  const slots: Record<string, number> = {}, taken = new Set<number>()
  const claim = (node: CanvasNode, slot: number) => { slots[node.id] = slot; taken.add(slot) }
  const inGrid = nodes.filter(node => !gridOf(node)?.out), out = nodes.filter(node => gridOf(node)?.out)
  for (const node of inGrid) { const slot = gridOf(node)?.slot; if (slot !== undefined && slot < count && !taken.has(slot)) claim(node, slot) }
  for (const node of out) { const slot = gridOf(node)!.slot; if (slot < count && !taken.has(slot)) claim(node, slot) }
  for (const node of [...inGrid, ...out]) {
    if (node.id in slots) continue
    const slot = Array.from({ length: count }, (_, index) => index).find(index => !taken.has(index))
    if (slot !== undefined) claim(node, slot)
  }
  return { slots, off: nodes.filter(node => !(node.id in slots)).map(node => node.id) }
}

// The layout with the placement saved (persisted slots): null when nothing changes. A card off the grid keeps its data.
export function withSlots(layout: Layout, count: number): Layout | null {
  const { slots } = gridPlacement(layout.nodes, count)
  let changed = false
  const nodes = layout.nodes.map(node => {
    const slot = slots[node.id], grid = gridOf(node)
    if (slot === undefined || (grid?.slot === slot && !grid.out)) return node
    changed = true
    return { ...node, data: { ...node.data, grid: { slot } } }
  })
  return changed ? { ...layout, nodes } : null
}

// A card from the off-grid list goes into `slot` (the active card's, or the last one); the card there leaves the grid
// keeping that slot as its preferred one.
export function placeInGrid(layout: Layout, nodeId: string, slot: number, count: number): Layout {
  const { slots } = gridPlacement(layout.nodes, count)
  const nodes = layout.nodes.map(node => {
    if (node.id === nodeId) return { ...node, data: { ...node.data, grid: { slot } } }
    if (slots[node.id] === slot) return { ...node, data: { ...node.data, grid: { slot, out: true } } }
    return node
  })
  return { ...layout, nodes }
}

// The cell of each slot in pixels of the area (inside the gutter), for the nodes shown at zoom 1.
export function cellRect(split: GridSplit, slot: number, area: { x: number; y: number; width: number; height: number }, gap = 8): Cell {
  const cell = SPLITS[split].cells[slot]
  return { x: area.x + cell.x * area.width + gap / 2, y: area.y + cell.y * area.height + gap / 2, width: Math.max(1, cell.width * area.width - gap), height: Math.max(1, cell.height * area.height - gap) }
}
