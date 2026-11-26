import { z } from 'zod'
import type { CanvasNode, Layout } from './index'

// Grid mode in a tree (plano-modo-grade G1, spec §7): a cell holds at most one card; a split lays its children side by
// side ('h') or stacked ('v') with its own weights (sum 1). `out` lists the cards taken off the grid on purpose. Pure
// and immutable: shared by main (validates and reconciles every save) and the renderer (renders and edits).
export type Cell = { kind: 'cell'; id: string; nodeId: string | null }
export type Split = { kind: 'split'; axis: 'h' | 'v'; children: Tree[]; weights: number[] }
export type Tree = Cell | Split
// rev: main's revision of the grid (+1 on each accepted change); a save with another rev does not replace it. A grid
// from before it reads as 0.
export type Grid = { version: 1; rev: number; root: Tree; out: string[] }
export type Side = 'l' | 'r' | 't' | 'b'
export type Rect = { x: number; y: number; width: number; height: number }
export const GRID_MAX_DEPTH = 16, GRID_MAX_CELLS = 100, GRID_MIN_WEIGHT = 0.08

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type NewId = () => string
const randomId: NewId = () => globalThis.crypto.randomUUID()
const unit = (weights: number[]) => { const sum = weights.reduce((a, b) => a + b, 0); return weights.map(weight => weight / sum) }
// Weights as received stay in a sane range (no overflow in a sum, no underflow in a share); every weight a tree ends
// with is finite and positive, or it is refused (input) or the change is not made (operations).
// One rule for input and for every operation: what counts is the share (after unit and normalize), never the raw
// weight. A tree whose normalized shares are all >= GRID_MIN_SHARE is valid, stays valid through JSON and reads back the
// same.
export const GRID_MIN_SHARE = 1e-4
const sound = (weights: number[]) => weights.every(weight => Number.isFinite(weight) && weight >= GRID_MIN_SHARE * (1 - 1e-9))
export const validTree = (tree: Tree): boolean => tree.kind === 'cell' || (sound(tree.weights) && tree.children.every(validTree))
const guarded = (before: Tree, after: Tree) => validTree(after) ? after : before
export const emptyCell = (id: NewId = randomId, nodeId: string | null = null): Cell => ({ kind: 'cell', id: id(), nodeId })

// Parse with the budget checked before each recursion: depth, cells left, 2+ children, finite positive weights.
function parseTree(value: unknown, depth: number, budget: { left: number; ids: Set<string> }): Tree {
  if (depth > GRID_MAX_DEPTH) throw new Error('grade profunda demais')
  if (!value || typeof value !== 'object') throw new Error('nó da grade inválido')
  const node = value as Record<string, unknown>
  if (node.kind === 'cell') {
    if (budget.left < 1) throw new Error('células demais na grade')
    budget.left--
    if (typeof node.id !== 'string' || !UUID.test(node.id) || budget.ids.has(node.id)) throw new Error('id de célula inválido')
    budget.ids.add(node.id)
    if (node.nodeId !== null && (typeof node.nodeId !== 'string' || !UUID.test(node.nodeId))) throw new Error('card da célula inválido')
    return { kind: 'cell', id: node.id, nodeId: node.nodeId }
  }
  if (node.kind !== 'split' || (node.axis !== 'h' && node.axis !== 'v')) throw new Error('divisão da grade inválida')
  const { children, weights } = node
  if (!Array.isArray(children) || children.length < 2 || children.length > budget.left) throw new Error('filhos da divisão inválidos')
  if (!Array.isArray(weights) || weights.length !== children.length || !weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0)) throw new Error('pesos da divisão inválidos')
  const shares = unit(weights as number[])
  if (!shares.every(Number.isFinite)) throw new Error('pesos da divisão inválidos')
  return { kind: 'split', axis: node.axis, children: children.map(child => parseTree(child, depth + 1, budget)), weights: shares }
}
export const GridSchema = z.object({
  version: z.literal(1),
  rev: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  root: z.unknown().transform((value, ctx): Tree => {
    // Parsed, then normalized: the tree kept is the normalized one, valid only when all its shares are.
    try {
      const tree = shape(parseTree(value, 0, { left: GRID_MAX_CELLS, ids: new Set() }), randomId)
      if (!validTree(tree)) throw new Error('fração da grade pequena demais')
      return tree
    } catch (error) { ctx.addIssue({ code: 'custom', message: (error as Error).message }); return z.NEVER }
  }),
  out: z.array(z.string().uuid()).max(100)
})

export const leaves = (tree: Tree): Cell[] => tree.kind === 'cell' ? [tree] : tree.children.flatMap(leaves)
export const depth = (tree: Tree): number => tree.kind === 'cell' ? 0 : 1 + Math.max(...tree.children.map(depth))
const mapCells = (tree: Tree, change: (cell: Cell) => Cell): Tree => tree.kind === 'cell' ? change(tree) : { ...tree, children: tree.children.map(child => mapCells(child, change)) }

// A unary split becomes its child, a child split on its parent's axis is flattened into it (weights proportional), an
// empty one is an empty cell; weights sum 1.
// A result with a weight that is not finite and positive (flattening deep shares can underflow) is not made: the tree
// given comes back.
export const normalize = (tree: Tree, id: NewId = randomId): Tree => guarded(tree, shape(tree, id))
function shape(tree: Tree, id: NewId): Tree {
  if (tree.kind === 'cell') return tree
  const children: Tree[] = [], weights: number[] = []
  tree.children.forEach((child, index) => {
    const shaped = shape(child, id), weight = tree.weights[index]
    if (shaped.kind === 'split' && shaped.axis === tree.axis) shaped.children.forEach((inner, j) => { children.push(inner); weights.push(weight * shaped.weights[j]) })
    else { children.push(shaped); weights.push(weight) }
  })
  if (!children.length) return emptyCell(id)
  if (children.length === 1) return children[0]
  return { kind: 'split', axis: tree.axis, children, weights: unit(weights) }
}

function without(tree: Tree, cellId: string): Tree | null {
  if (tree.kind === 'cell') return tree.id === cellId ? null : tree
  const children: Tree[] = [], weights: number[] = []
  tree.children.forEach((child, index) => { const kept = without(child, cellId); if (kept) { children.push(kept); weights.push(tree.weights[index]) } })
  return children.length ? { ...tree, children, weights } : null
}
// The cell goes and its neighbours take its space; the last one leaves an empty cell.
export const remove = (tree: Tree, cellId: string, id: NewId = randomId): Tree => { const kept = without(tree, cellId); return kept ? guarded(tree, shape(kept, id)) : emptyCell(id) }
export const empty = (tree: Tree, cellId: string): Tree => mapCells(tree, cell => cell.id === cellId ? { ...cell, nodeId: null } : cell)
// The contents of two cells trade places (the cells, and so the shape, stay).
export function swap(tree: Tree, a: string, b: string): Tree {
  const cells = leaves(tree), first = cells.find(cell => cell.id === a), second = cells.find(cell => cell.id === b)
  if (!first || !second || a === b) return tree
  return mapCells(tree, cell => cell.id === a ? { ...cell, nodeId: second.nodeId } : cell.id === b ? { ...cell, nodeId: first.nodeId } : cell)
}
// `source` (a cell not in the tree, or one in it, which moves) on the `side` of `targetId`: in the target's split when
// it runs on that axis (the target's weight shared), else the target becomes a split of the two.
export function dock(tree: Tree, source: Cell, targetId: string, side: Side, id: NewId = randomId): Tree {
  if (source.id === targetId || !leaves(tree).some(cell => cell.id === targetId)) return tree
  const axis = side === 'l' || side === 'r' ? 'h' : 'v', before = side === 'l' || side === 't'
  const from = leaves(tree).some(cell => cell.id === source.id) ? without(tree, source.id)! : tree
  const at = (node: Tree): Tree => {
    if (node.kind === 'cell') return node.id === targetId ? { kind: 'split', axis, children: before ? [source, node] : [node, source], weights: [0.5, 0.5] } : node
    const index = node.children.findIndex(child => child.kind === 'cell' && child.id === targetId)
    if (index < 0 || node.axis !== axis) return { ...node, children: node.children.map(at) }
    const half = node.weights[index] / 2, children = [...node.children], weights = [...node.weights]
    weights[index] = half
    children.splice(before ? index : index + 1, 0, source); weights.splice(before ? index : index + 1, 0, half)
    return { ...node, children, weights }
  }
  return guarded(tree, shape(at(from), id))
}
// `source` as a full-height column or full-width row at the grid's outer edge (also the start).
export function dockRoot(tree: Tree, source: Cell, side: Side, id: NewId = randomId): Tree {
  const axis = side === 'l' || side === 'r' ? 'h' : 'v', before = side === 'l' || side === 't'
  const root = leaves(tree).some(cell => cell.id === source.id) ? without(tree, source.id) : tree
  if (!root) return source
  if (root.kind === 'split' && root.axis === axis) {
    const mean = 1 / root.children.length
    return guarded(tree, shape({ ...root, children: before ? [source, ...root.children] : [...root.children, source], weights: before ? [mean, ...root.weights] : [...root.weights, mean] }, id))
  }
  return guarded(tree, shape({ kind: 'split', axis, children: before ? [source, root] : [root, source], weights: before ? [1, 3] : [3, 1] }, id))
}
// Moves the boundary between children `index` and `index + 1` of the split at `path` by `delta` (in the split's
// weights); each keeps at least 8% (or what it had, when it had less). Only those two change.
// The split at `path` with its children's weights equal (double click on one of its gaps).
export function equalize(tree: Tree, path: number[]): Tree {
  if (tree.kind !== 'split') return tree
  if (!path.length) return guarded(tree, { ...tree, weights: tree.children.map(() => 1 / tree.children.length) })
  const child = tree.children[path[0]], even = child && equalize(child, path.slice(1))
  return !child || even === child ? tree : { ...tree, children: tree.children.map((each, i) => i === path[0] ? even : each) }
}
// The split at `path`, or undefined.
export function splitAt(tree: Tree, path: number[]): Split | undefined {
  let node: Tree | undefined = tree
  for (const index of path) node = node?.kind === 'split' ? node.children[index] : undefined
  return node?.kind === 'split' ? node : undefined
}
export function resize(tree: Tree, path: number[], index: number, delta: number): Tree {
  if (!path.length) {
    if (tree.kind !== 'split' || index < 0 || index + 1 >= tree.children.length || !Number.isFinite(delta)) return tree
    const a = tree.weights[index], b = tree.weights[index + 1], total = a + b
    const next = Math.min(total - Math.min(b, GRID_MIN_WEIGHT), Math.max(Math.min(a, GRID_MIN_WEIGHT), a + delta)), weights = [...tree.weights]
    weights[index] = next; weights[index + 1] = total - next
    return guarded(tree, { ...tree, weights })
  }
  if (tree.kind !== 'split' || !tree.children[path[0]]) return tree
  return { ...tree, children: tree.children.map((child, i) => i === path[0] ? resize(child, path.slice(1), index, delta) : child) }
}

// Every cell and gap in whole pixels of `area` (cells `gap` apart): boundaries are rounded once, so neighbours meet.
export type GridCellRect = Rect & { id: string; nodeId: string | null }
// room: the split's length along its axis without its gaps, in px (a drag of d px is a share of d / room).
export type Gutter = Rect & { path: number[]; index: number; axis: 'h' | 'v'; room: number }
export function layoutTree(tree: Tree, area: Rect, gap = 8): { cells: GridCellRect[]; gutters: Gutter[] } {
  const cells: GridCellRect[] = [], gutters: Gutter[] = []
  const walk = (node: Tree, x0: number, y0: number, x1: number, y1: number, path: number[]) => {
    if (node.kind === 'cell') { cells.push({ id: node.id, nodeId: node.nodeId, x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }); return }
    const across = node.axis === 'h', start = across ? x0 : y0, size = (across ? x1 : y1) - start, count = node.children.length
    const room = Math.max(0, size - gap * (count - 1))
    let sum = 0
    node.children.forEach((child, i) => {
      const a = Math.round(start + sum * room + i * gap); sum += node.weights[i]
      const b = i === count - 1 ? Math.round(start + size) : Math.round(start + sum * room + i * gap)
      if (across) walk(child, a, y0, b, y1, [...path, i]); else walk(child, x0, a, x1, b, [...path, i])
      if (i < count - 1) { const next = Math.round(start + sum * room + (i + 1) * gap); gutters.push({ path, index: i, axis: node.axis, room, ...(across ? { x: b, y: y0, width: next - b, height: y1 - y0 } : { x: x0, y: b, width: x1 - x0, height: next - b }) }) }
    })
  }
  walk(tree, Math.round(area.x), Math.round(area.y), Math.round(area.x + area.width), Math.round(area.y + area.height), [])
  return { cells, gutters }
}
// The cells in reading order (top to bottom, left to right).
export const readingOrder = (tree: Tree): Cell[] => {
  const shown = layoutTree(tree, { x: 0, y: 0, width: 100000, height: 100000 }, 0).cells
  return shown.sort((a, b) => a.y - b.y || a.x - b.x).map(({ id, nodeId }) => ({ kind: 'cell', id, nodeId }))
}

// The four divisions before the tree (B1), now presets; their cells in the old slot order.
// G4 adds the prototype's: three columns, a main one with a split side, the four agents with shell and usage, one cell.
// Each preset lists its cells in reading order (applyPreset fills them in that order).
export type GridPresetKey = '2x2' | '3x3' | '1+2' | '2+1' | '3col' | 'main' | 'agents' | 'single'
export const GRID_PRESETS: Record<GridPresetKey, { label: string; cells: number; build(cells: Cell[]): Tree }> = {
  '2x2': { label: '2×2', cells: 4, build: c => ({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [0, 1].map(col => ({ kind: 'split', axis: 'v', weights: [0.5, 0.5], children: [c[col], c[col + 2]] })) }) },
  '3x3': { label: '3×3', cells: 9, build: c => ({ kind: 'split', axis: 'h', weights: [1 / 3, 1 / 3, 1 / 3], children: [0, 1, 2].map(col => ({ kind: 'split', axis: 'v', weights: [1 / 3, 1 / 3, 1 / 3], children: [c[col], c[col + 3], c[col + 6]] })) }) },
  '1+2': { label: '1+2', cells: 3, build: c => ({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [c[0], { kind: 'split', axis: 'v', weights: [0.5, 0.5], children: [c[1], c[2]] }] }) },
  '2+1': { label: '2+1', cells: 3, build: c => ({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [{ kind: 'split', axis: 'v', weights: [0.5, 0.5], children: [c[0], c[1]] }, c[2]] }) },
  '3col': { label: '3 colunas', cells: 3, build: c => ({ kind: 'split', axis: 'h', weights: [1, 1.4, 1], children: [c[0], c[1], c[2]] }) },
  'main': { label: 'Principal + lateral', cells: 3, build: c => ({ kind: 'split', axis: 'h', weights: [2, 1], children: [c[0], { kind: 'split', axis: 'v', weights: [1, 1], children: [c[1], c[2]] }] }) },
  // Agents 1–4 in a 2×2 (c0, c1 above; c3, c4 below), the shell under them (c5), usage as a full column (c2).
  'agents': { label: '4 agentes + shell + uso', cells: 6, build: c => ({ kind: 'split', axis: 'h', weights: [1, 0.4], children: [
    { kind: 'split', axis: 'v', weights: [1, 0.5], children: [{ kind: 'split', axis: 'h', weights: [1, 1], children: [{ kind: 'split', axis: 'v', weights: [1, 1], children: [c[0], c[3]] }, { kind: 'split', axis: 'v', weights: [1, 1], children: [c[1], c[4]] }] }, c[5]] }, c[2]] }) },
  'single': { label: 'Célula única', cells: 1, build: c => c[0] }
}
const presetTree = (key: GridPresetKey, nodeIds: (string | null)[], id: NewId) => normalize(GRID_PRESETS[key].build(Array.from({ length: GRID_PRESETS[key].cells }, (_, slot) => emptyCell(id, nodeIds[slot] ?? null))), id)
// A preset over the current grid: its cards in reading order fill the new cells; the ones left over go out.
export function applyPreset(grid: Grid, key: GridPresetKey, id: NewId = randomId): Grid {
  const cards = readingOrder(grid.root).flatMap(cell => cell.nodeId ? [cell.nodeId] : []), count = GRID_PRESETS[key].cells
  return { version: 1, rev: grid.rev, root: presetTree(key, cards.slice(0, count), id), out: [...grid.out.filter(nodeId => !cards.includes(nodeId)), ...cards.slice(count)] }
}

// Legacy (B1): view.split and each card's data.grid {slot, out}, placed as gridPlacement did.
type LegacySlot = { slot: number; out?: true }
function legacyOf(node: CanvasNode): LegacySlot | undefined {
  const grid = node.data.grid as Partial<LegacySlot> | undefined
  return grid && Number.isInteger(grid.slot) && grid.slot! >= 0 ? { slot: grid.slot!, ...(grid.out === true ? { out: true } : {}) } : undefined
}
export function legacyPlacement(nodes: CanvasNode[], count: number): { slots: Record<string, number>; off: string[] } {
  const slots: Record<string, number> = {}, taken = new Set<number>()
  const claim = (node: CanvasNode, slot: number) => { slots[node.id] = slot; taken.add(slot) }
  const inGrid = nodes.filter(node => !legacyOf(node)?.out), out = nodes.filter(node => legacyOf(node)?.out)
  for (const node of inGrid) { const slot = legacyOf(node)?.slot; if (slot !== undefined && slot < count && !taken.has(slot)) claim(node, slot) }
  for (const node of out) { const slot = legacyOf(node)!.slot; if (slot < count && !taken.has(slot)) claim(node, slot) }
  for (const node of [...inGrid, ...out]) {
    if (node.id in slots) continue
    const slot = Array.from({ length: count }, (_, index) => index).find(index => !taken.has(index))
    if (slot !== undefined) claim(node, slot)
  }
  return { slots, off: nodes.filter(node => !(node.id in slots)).map(node => node.id) }
}
// The tree a layout without one starts from: the legacy split with the cards where the old grid showed them and the
// ones it left off in `out`; a layout that never was a grid starts as an empty 2×2 (reconcile fills it).
export function migrate(layout: Layout, id: NewId = randomId): Grid {
  const legacy = layout.view !== undefined || layout.nodes.some(node => legacyOf(node))
  const key: GridPresetKey = (layout.view?.split as GridPresetKey | undefined) ?? '2x2'
  if (!legacy) return { version: 1, rev: 0, root: presetTree('2x2', [], id), out: [] }
  const { slots, off } = legacyPlacement(layout.nodes, GRID_PRESETS[key].cells), bySlot: (string | null)[] = []
  for (const [nodeId, slot] of Object.entries(slots)) bySlot[slot] = nodeId
  return { version: 1, rev: 0, root: presetTree(key, bySlot, id), out: off }
}

// What the renderer does when a save returns (plano-modo-grade G1, P2). Accepted: main's grid when nothing changed
// locally since, else the local tree with main's rev. Refused (another rev) while the local tree differs from main's:
// the local tree is kept on main's rev and sent again (`retry`; the caller reconciles it with the current cards), at
// most GRID_RETRIES times in a row; after that main's grid is adopted and the user told (`gaveUp`).
export const GRID_RETRIES = 2
export type GridSettlement = { grid: Grid | undefined; retry?: true; gaveUp?: true }
export function settleGrid(current: Grid | undefined, sent: Grid | undefined, saved: Grid | undefined, accepted: boolean, retries = 0): GridSettlement {
  if (!saved) return { grid: current }
  if (accepted) return { grid: current === sent || !current ? saved : current.rev === saved.rev ? current : { ...current, rev: saved.rev } }
  if (!current || (current.out.length === saved.out.length && current.out.every((nodeId, i) => nodeId === saved.out[i]) && sameTree(current.root, saved.root))) return { grid: saved }
  if (retries >= GRID_RETRIES) return { grid: saved, gaveUp: true }
  return { grid: { ...current, rev: saved.rev }, retry: true }
}

// A card in a cell: the first empty one, else a new column at the right of the root; null when the grid is full.
function place(root: Tree, nodeId: string, id: NewId): Tree | null {
  const free = readingOrder(root).find(cell => cell.nodeId === null)
  if (free) return mapCells(root, cell => cell.id === free.id ? { ...cell, nodeId } : cell)
  if (leaves(root).length >= GRID_MAX_CELLS || (!(root.kind === 'split' && root.axis === 'h') && depth(root) + 1 > GRID_MAX_DEPTH)) return null
  const docked = dockRoot(root, emptyCell(id, nodeId), 'r', id)
  return leaves(docked).some(cell => cell.nodeId === nodeId) ? docked : null
}
// Same shape, cards and `out`, weights equal to rounding (so reconciling a reconciled layout never loops on floats).
const sameTree = (a: Tree, b: Tree): boolean => a.kind === 'cell' ? b.kind === 'cell' && a.id === b.id && a.nodeId === b.nodeId
  : b.kind === 'split' && a.axis === b.axis && a.children.length === b.children.length && a.children.every((child, i) => sameTree(child, b.children[i]) && Math.abs(a.weights[i] - b.weights[i]) < 1e-9)
export const sameGrid = (a: Grid | undefined, b: Grid | undefined) => !!a && !!b && a.rev === b.rev && a.out.length === b.out.length && a.out.every((nodeId, i) => nodeId === b.out[i]) && sameTree(a.root, b.root)
// The grid that matches the layout's cards: a removed card leaves its cell empty, a card twice keeps the first cell, a
// card in a cell leaves `out`, a card in neither is placed (or goes out when the grid is full). The same layout when
// nothing changes. Never touches nodes, edges or the canvas positions.
export function reconcile(layout: Layout, id: NewId = randomId): Layout {
  const grid = layout.grid ?? migrate(layout, id), present = new Set(layout.nodes.map(node => node.id)), seen = new Set<string>()
  let root = mapCells(grid.root, cell => {
    if (cell.nodeId === null) return cell
    if (!present.has(cell.nodeId) || seen.has(cell.nodeId)) return { ...cell, nodeId: null }
    seen.add(cell.nodeId); return cell
  })
  const out = [...new Set(grid.out)].filter(nodeId => present.has(nodeId) && !seen.has(nodeId))
  for (const node of layout.nodes) {
    if (seen.has(node.id) || out.includes(node.id)) continue
    const placed = place(root, node.id, id)
    if (placed) root = placed; else out.push(node.id)
    seen.add(node.id)
  }
  const next: Grid = { version: 1, rev: grid.rev ?? 0, root: normalize(root, id), out }
  return sameGrid(layout.grid, next) ? layout : { ...layout, grid: next }
}
// A card from `out` into a cell (the given one, else the first empty, else the last in reading order); the card that
// was there goes out.
export function placeFromOut(grid: Grid, nodeId: string, cellId: string | null): Grid {
  const cells = readingOrder(grid.root), target = cells.find(cell => cell.id === cellId) ?? cells.find(cell => cell.nodeId === null) ?? cells[cells.length - 1]
  const displaced = target.nodeId
  const root = mapCells(grid.root, cell => cell.id === target.id ? { ...cell, nodeId } : cell.nodeId === nodeId ? { ...cell, nodeId: null } : cell)
  return { version: 1, rev: grid.rev, root, out: [...grid.out.filter(other => other !== nodeId), ...(displaced && displaced !== nodeId ? [displaced] : [])] }
}

// G3: where a dragged header would land. A 22 px band on the grid's outer edge docks a full column/row on that side
// (preview 44 px); inside a cell, its centre (30%–70% on both axes) swaps (preview: the cell), elsewhere it docks on the
// nearest side (preview: that half). Outside the grid: null.
export type DropZone = { kind: 'root'; side: Side; preview: Rect } | { kind: 'swap'; target: string; preview: Rect } | { kind: 'dock'; target: string; side: Side; preview: Rect }
export const GRID_EDGE = 22
export function dropZone(point: { x: number; y: number }, cells: GridCellRect[], area: Rect): DropZone | null {
  const { x, y } = point, right = area.x + area.width, bottom = area.y + area.height
  if (x < area.x || y < area.y || x > right || y > bottom) return null
  const edge = x < area.x + GRID_EDGE ? 'l' : x > right - GRID_EDGE ? 'r' : y < area.y + GRID_EDGE ? 't' : y > bottom - GRID_EDGE ? 'b' : null
  if (edge) return { kind: 'root', side: edge, preview: { x: edge === 'r' ? right - 2 * GRID_EDGE : area.x, y: edge === 'b' ? bottom - 2 * GRID_EDGE : area.y, width: edge === 'l' || edge === 'r' ? 2 * GRID_EDGE : area.width, height: edge === 't' || edge === 'b' ? 2 * GRID_EDGE : area.height } }
  const cell = cells.find(each => x >= each.x && x <= each.x + each.width && y >= each.y && y <= each.y + each.height)
  if (!cell) return null
  const fx = (x - cell.x) / cell.width, fy = (y - cell.y) / cell.height
  if (fx > 0.3 && fx < 0.7 && fy > 0.3 && fy < 0.7) return { kind: 'swap', target: cell.id, preview: { x: cell.x, y: cell.y, width: cell.width, height: cell.height } }
  const near: [Side, number][] = [['l', fx], ['r', 1 - fx], ['t', fy], ['b', 1 - fy]]
  const side = near.sort((a, b) => a[1] - b[1])[0][0], halfW = Math.round(cell.width / 2), halfH = Math.round(cell.height / 2)
  return { kind: 'dock', target: cell.id, side, preview: { x: side === 'r' ? cell.x + cell.width - halfW : cell.x, y: side === 'b' ? cell.y + cell.height - halfH : cell.y, width: side === 'l' || side === 'r' ? halfW : cell.width, height: side === 't' || side === 'b' ? halfH : cell.height } }
}
const withinLimits = (tree: Tree) => leaves(tree).length <= GRID_MAX_CELLS && depth(tree) <= GRID_MAX_DEPTH && validTree(tree)
// A drop: a cell of the grid (it moves; the cell it leaves goes, no hole) or a card from `out` (it enters the grid).
// The same grid when nothing changes: dropped on itself, or a change the core refuses (limits, shares).
export function dropOn(grid: Grid, source: { cell: string } | { node: string }, zone: DropZone, id: NewId = randomId): Grid {
  const cells = leaves(grid.root)
  if ('cell' in source) {
    const moving = cells.find(cell => cell.id === source.cell)
    if (!moving || ('target' in zone && zone.target === moving.id)) return grid
    const root = zone.kind === 'swap' ? swap(grid.root, moving.id, zone.target) : zone.kind === 'dock' ? dock(grid.root, moving, zone.target, zone.side, id) : dockRoot(grid.root, moving, zone.side, id)
    return root === grid.root || !withinLimits(root) ? grid : { ...grid, root }
  }
  const nodeId = source.node
  if (cells.some(cell => cell.nodeId === nodeId)) return grid
  if (zone.kind === 'swap') return cells.some(cell => cell.id === zone.target) ? placeFromOut(grid, nodeId, zone.target) : grid
  const entering = emptyCell(id, nodeId)
  const root = zone.kind === 'dock' ? dock(grid.root, entering, zone.target, zone.side, id) : dockRoot(grid.root, entering, zone.side, id)
  if (root === grid.root || !withinLimits(root) || !leaves(root).some(cell => cell.nodeId === nodeId)) return grid
  return { ...grid, root, out: grid.out.filter(other => other !== nodeId) }
}

// G4. A card just created for a cell (decision 2): an empty cell takes it; next to an occupied one, a new cell at its
// right holds it (never replacing a card). null when the cell is gone or the core refuses: reconcile's rule applies.
export function placeNew(grid: Grid, nodeId: string, cellId: string, id: NewId = randomId): Grid | null {
  const target = leaves(grid.root).find(cell => cell.id === cellId)
  if (!target || leaves(grid.root).some(cell => cell.nodeId === nodeId)) return null
  const out = grid.out.filter(other => other !== nodeId)
  if (target.nodeId === null) return { ...grid, out, root: mapCells(grid.root, cell => cell.id === cellId ? { ...cell, nodeId } : cell) }
  const root = dock(grid.root, emptyCell(id, nodeId), cellId, 'r', id)
  return root !== grid.root && withinLimits(root) && leaves(root).some(cell => cell.nodeId === nodeId) ? { ...grid, out, root } : null
}
// A new empty cell on a side of `cellId`, or at the grid's outer edge (+ coluna / + linha): the grid and the new cell's
// id; the same grid (and null) when the core refuses.
export function addEmpty(grid: Grid, at: { cell: string; side: Side } | { edge: Side }, id: NewId = randomId): { grid: Grid; cell: string | null } {
  const fresh = emptyCell(id)
  const root = 'edge' in at ? dockRoot(grid.root, fresh, at.edge, id) : dock(grid.root, fresh, at.cell, at.side, id)
  return root === grid.root || !withinLimits(root) || !leaves(root).some(cell => cell.id === fresh.id) ? { grid, cell: null } : { grid: { ...grid, root }, cell: fresh.id }
}
// Tirar da grade: the card goes to `out`, its cell stays, empty.
export function takeOut(grid: Grid, cellId: string): Grid {
  const target = leaves(grid.root).find(cell => cell.id === cellId)
  if (!target?.nodeId) return grid
  return { ...grid, root: empty(grid.root, cellId), out: [...grid.out.filter(other => other !== target.nodeId), target.nodeId] }
}
// Remover célula: the cell goes (its neighbours take the space); a card in it goes to `out`, never away.
export function removeCell(grid: Grid, cellId: string, id: NewId = randomId): Grid {
  const target = leaves(grid.root).find(cell => cell.id === cellId)
  if (!target) return grid
  const root = remove(grid.root, cellId, id)
  if (root === grid.root) return grid
  return { ...grid, root, out: target.nodeId ? [...grid.out.filter(other => other !== target.nodeId), target.nodeId] : grid.out }
}

// G6: the cell next to `from` on `side`, by the laid-out rectangles (empty cells included): among the cells wholly on
// that side, the ones beside it (sharing some of its span) first, then the nearest, then the best aligned center.
export function neighbor(cells: readonly (Rect & { id: string })[], from: string, side: Side): string | null {
  const a = cells.find(cell => cell.id === from)
  if (!a) return null
  const across = side === 'l' || side === 'r'
  let best: string | null = null, bestKey: number[] = []
  for (const b of cells) {
    if (b.id === from) continue
    const gap = side === 'r' ? b.x - (a.x + a.width) : side === 'l' ? a.x - (b.x + b.width) : side === 'b' ? b.y - (a.y + a.height) : a.y - (b.y + b.height)
    if (gap < -0.5) continue
    const overlap = across ? Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) : Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
    const off = across ? Math.abs(b.y + b.height / 2 - a.y - a.height / 2) : Math.abs(b.x + b.width / 2 - a.x - a.width / 2)
    const key = [overlap > 0 ? 0 : 1, gap, off]
    const differs = key.findIndex((value, index) => value !== bestKey[index])
    if (!best || (differs !== -1 && key[differs] < bestKey[differs])) { best = b.id; bestKey = key }
  }
  return best
}

// G5: links in the grid are the same edges between cards (one connection is the whole permission, both ways); the grid
// only shows them. The anchor is the middle of the side of a that faces b; the curve is a Bézier between the two
// facing sides, its handles 40% of the span (at least 40 px) out along each side's normal. The canvas edge uses it too.
export type Anchor = { x: number; y: number; horizontal: boolean; sign: number }
export function facingAnchor(a: Rect, b: Rect): Anchor {
  const dx = b.x + b.width / 2 - a.x - a.width / 2, dy = b.y + b.height / 2 - a.y - a.height / 2
  if (Math.abs(dx) * a.height > Math.abs(dy) * a.width) return { x: dx > 0 ? a.x + a.width : a.x, y: a.y + a.height / 2, horizontal: true, sign: dx > 0 ? 1 : -1 }
  return { x: a.x + a.width / 2, y: dy > 0 ? a.y + a.height : a.y, horizontal: false, sign: dy > 0 ? 1 : -1 }
}
export function facingCurve(a: Rect, b: Rect) {
  const p = facingAnchor(a, b), q = facingAnchor(b, a), k = Math.max(40, Math.hypot(p.x - q.x, p.y - q.y) * 0.4)
  const out = (s: Anchor) => s.horizontal ? [s.x + s.sign * k, s.y] : [s.x, s.y + s.sign * k]
  const [c1x, c1y] = out(p), [c2x, c2y] = out(q)
  return { path: `M${p.x} ${p.y}C${c1x} ${c1y} ${c2x} ${c2y} ${q.x} ${q.y}`, p, q, labelX: (p.x + 3 * c1x + 3 * c2x + q.x) / 8, labelY: (p.y + 3 * c1y + 3 * c2y + q.y) / 8 }
}
type Edge = { id: string; source: string; target: string }
type Point = { x: number; y: number }
export type GridLink = { id: string; source: string; target: string; path: string; ends: [Point, Point] }
// L2: in the grid a link runs only along the gaps (their middle; past the outer cells, the 4 px margin's middle), never
// over a card. Two cells side by side (or one above the other): the stretch of gap they share. Any other two: the
// shortest way along the mesh of gaps (every cell is an obstacle, empty ones included) from the ring around one to the
// ring around the other, a turn costing a little extra so the way stays plain. Pure; null when there is no way.
export function gutterRoute(a: Rect, b: Rect, rects: readonly Rect[], gap = 8): Point[] | null {
  const near = gap * 1.5
  const across = b.x > a.x + a.width ? [a, b] : a.x > b.x + b.width ? [b, a] : null
  if (across && across[1].x - (across[0].x + across[0].width) <= near) {
    const top = Math.max(a.y, b.y), bottom = Math.min(a.y + a.height, b.y + b.height), x = (across[0].x + across[0].width + across[1].x) / 2
    if (bottom > top) return [{ x, y: top }, { x, y: bottom }]
  }
  const stacked = b.y > a.y + a.height ? [a, b] : a.y > b.y + b.height ? [b, a] : null
  if (stacked && stacked[1].y - (stacked[0].y + stacked[0].height) <= near) {
    const left = Math.max(a.x, b.x), right = Math.min(a.x + a.width, b.x + b.width), y = (stacked[0].y + stacked[0].height + stacked[1].y) / 2
    if (right > left) return [{ x: left, y }, { x: right, y }]
  }
  const all = [...rects, a, b]
  const minX = Math.min(...all.map(r => r.x)), maxX = Math.max(...all.map(r => r.x + r.width))
  const minY = Math.min(...all.map(r => r.y)), maxY = Math.max(...all.map(r => r.y + r.height))
  const half = gap / 2, margin = gap / 4
  const lineX = (v: number) => v < minX ? minX - margin : v > maxX ? maxX + margin : v
  const lineY = (v: number) => v < minY ? minY - margin : v > maxY ? maxY + margin : v
  const ring = (r: Rect) => ({ x0: lineX(r.x - half), x1: lineX(r.x + r.width + half), y0: lineY(r.y - half), y1: lineY(r.y + r.height + half) })
  const xs = [...new Set(all.flatMap(r => { const g = ring(r); return [g.x0, g.x1] }))].sort((p, q) => p - q)
  const ys = [...new Set(all.flatMap(r => { const g = ring(r); return [g.y0, g.y1] }))].sort((p, q) => p - q)
  // A stretch of a line is open when it crosses no cell's inside.
  const openV = (x: number, y0: number, y1: number) => !all.some(r => x > r.x && x < r.x + r.width && Math.min(y0, y1) < r.y + r.height && Math.max(y0, y1) > r.y)
  const openH = (y: number, x0: number, x1: number) => !all.some(r => y > r.y && y < r.y + r.height && Math.min(x0, x1) < r.x + r.width && Math.max(x0, x1) > r.x)
  const onRing = (r: Rect, x: number, y: number) => { const g = ring(r); return ((x === g.x0 || x === g.x1) && y >= g.y0 && y <= g.y1) || ((y === g.y0 || y === g.y1) && x >= g.x0 && x <= g.x1) }
  const W = xs.length, H = ys.length, BEND = gap * 2
  // State: point × the axis it was reached along (0 across, 1 down); Dijkstra on a small binary heap.
  const dist = new Float64Array(W * H * 2).fill(Infinity), from = new Int32Array(W * H * 2).fill(-1)
  const heap: [number, number][] = []
  const push = (d: number, s: number) => {
    heap.push([d, s])
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p }
  }
  const pop = () => {
    const top = heap[0], last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m }
    }
    return top
  }
  for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) if (onRing(a, xs[i], ys[j])) for (const axis of [0, 1]) { const s = (j * W + i) * 2 + axis; dist[s] = 0; push(0, s) }
  let end = -1
  while (heap.length) {
    const [d, s] = pop()
    if (d > dist[s]) continue
    const axis = s & 1, p = s >> 1, i = p % W, j = (p - i) / W
    if (onRing(b, xs[i], ys[j])) { end = s; break }
    const step = (ni: number, nj: number, nAxis: number) => {
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) return
      if (nAxis === 0 ? !openH(ys[j], xs[i], xs[ni]) : !openV(xs[i], ys[j], ys[nj])) return
      const nd = d + Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]) + (nAxis === axis ? 0 : BEND), ns = (nj * W + ni) * 2 + nAxis
      if (nd < dist[ns]) { dist[ns] = nd; from[ns] = s; push(nd, ns) }
    }
    step(i - 1, j, 0); step(i + 1, j, 0); step(i, j - 1, 1); step(i, j + 1, 1)
  }
  if (end < 0) return null
  // Cells meeting only at a crossing of gaps (diagonal): along the gap beside one to the crossing, then beside the other.
  const besideOf = (r: Rect, at: Point): Point => at.x < r.x || at.x > r.x + r.width ? { x: at.x, y: r.y + r.height / 2 } : { x: r.x + r.width / 2, y: at.y }
  if (from[end] < 0) {
    const p = end >> 1, i = p % W, at = { x: xs[i], y: ys[(p - i) / W] }, first = besideOf(a, at)
    return [first, at, first.x === at.x ? { x: b.x + b.width / 2, y: at.y } : { x: at.x, y: b.y + b.height / 2 }]
  }
  const points: Point[] = []
  for (let s = end; s >= 0; s = from[s]) { const p = s >> 1, i = p % W, point = { x: xs[i], y: ys[(p - i) / W] }; if (!points.length || points[0].x !== point.x || points[0].y !== point.y) points.unshift(point) }
  // Only the turns are kept.
  return points.filter((point, k) => k === 0 || k === points.length - 1 || !((points[k - 1].x === point.x && point.x === points[k + 1].x) || (points[k - 1].y === point.y && point.y === points[k + 1].y)))
}
// The polyline as a path, each corner rounded by up to `radius` (never past half of either side).
export function roundedPath(points: readonly Point[], radius = 4): string {
  if (!points.length) return ''
  let path = `M${points[0].x} ${points[0].y}`
  for (let k = 1; k < points.length - 1; k++) {
    const p = points[k - 1], c = points[k], n = points[k + 1]
    const r = Math.min(radius, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2)
    const toward = (q: Point) => { const length = Math.hypot(q.x - c.x, q.y - c.y) || 1; return { x: c.x + (q.x - c.x) / length * r, y: c.y + (q.y - c.y) / length * r } }
    const before = toward(p), after = toward(n)
    path += `L${before.x} ${before.y}Q${c.x} ${c.y} ${after.x} ${after.y}`
  }
  const last = points[points.length - 1]
  return points.length > 1 ? `${path}L${last.x} ${last.y}` : path
}
// One route per edge whose two cards both hold a cell (a card off the grid draws none), from the cells in use; `rects`
// are every cell of the grid (empty ones too): the obstacles and the gaps' mesh. No way found: the facing curve.
export function gridLinks(edges: readonly Edge[], cells: Readonly<Record<string, Rect>>, rects: readonly Rect[] = Object.values(cells), gap = 8): GridLink[] {
  return edges.flatMap(edge => {
    const a = cells[edge.source], b = cells[edge.target]
    if (!a || !b || edge.source === edge.target) return []
    const route = gutterRoute(a, b, rects, gap)
    if (route && route.length > 1) return [{ id: edge.id, source: edge.source, target: edge.target, path: roundedPath(route), ends: [route[0], route[route.length - 1]] }]
    const curve = facingCurve(a, b)
    return [{ id: edge.id, source: edge.source, target: edge.target, path: curve.path, ends: [{ x: curve.p.x, y: curve.p.y }, { x: curve.q.x, y: curve.q.y }] }]
  })
}
export type LinkTag = { text: string; title: string }
// The tags on a card's header in the grid: "↔ other" per connected card (a connection works both ways), at most two,
// then "+n" for the rest; the title names the other card in full.
export function linkTags(edges: readonly Edge[], nodeId: string, title: (id: string) => string, max = 2): LinkTag[] {
  const others = [...new Set(edges.flatMap(edge => edge.source === nodeId ? [edge.target] : edge.target === nodeId ? [edge.source] : []))].filter(other => other !== nodeId)
  const tags = others.slice(0, max).map(other => ({ text: `↔ ${title(other)}`, title: `Conectado a ${title(other)}` }))
  const rest = others.slice(max)
  return rest.length ? [...tags, { text: `+${rest.length}`, title: `Conectado também a ${rest.map(title).join(', ')}` }] : tags
}
