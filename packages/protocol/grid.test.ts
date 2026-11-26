import { describe, expect, it } from 'vitest'
import { facingAnchor, facingCurve, gridLinks, gutterRoute, linkTags, neighbor, roundedPath } from './grid'

describe('G6 neighbor', () => {
  // 1+2: a tall left cell, two stacked on the right; plus, under everything, a full-width empty cell.
  const area = { x: 0, y: 0, width: 400, height: 300 }
  const tree = v(h(cell(1, 1), v(cell(2, 2), cell(3))), cell(4))
  const rects = layoutTree(tree, area, 8).cells
  const at = (n: number) => id(100 + n)
  it('moves to the geometric neighbour on each side, empty cells included', () => {
    expect(neighbor(rects, at(1), 'r')).toBe(at(2))
    expect(neighbor(rects, at(2), 'b')).toBe(at(3))
    expect(neighbor(rects, at(3), 'l')).toBe(at(1))
    expect(neighbor(rects, at(3), 'b')).toBe(at(4))
    expect(neighbor(rects, at(4), 't')).toBe(at(1))
    expect(neighbor(rects, at(2), 't')).toBeNull()
    expect(neighbor(rects, at(1), 'l')).toBeNull()
    expect(neighbor(rects, 'missing', 'r')).toBeNull()
  })
  it('prefers a cell beside it over a nearer one off its span, then the best aligned', () => {
    const cells = [{ id: 'a', x: 0, y: 0, width: 100, height: 100 }, { id: 'far', x: 300, y: 0, width: 100, height: 100 }, { id: 'off', x: 110, y: 200, width: 100, height: 100 }, { id: 'low', x: 300, y: 60, width: 100, height: 100 }]
    expect(neighbor(cells, 'a', 'r')).toBe('far')
  })
})
import { LayoutSchema, type CanvasNode, type Layout } from './index'
import { GRID_PRESETS, GridSchema, addEmpty, applyPreset, placeNew, removeCell, takeOut, dropOn, dropZone, equalize, sameGrid, settleGrid, splitAt, type GridPresetKey, dock, dockRoot, empty, layoutTree, leaves, migrate, normalize, placeFromOut, readingOrder, reconcile, remove, resize, swap, type Cell, type Grid, type Tree } from './grid'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
// One counter for the whole file: cell ids never repeat between calls, as random ones would not.
let nextCell = 900
const cellIds = () => () => id(nextCell++)
const cell = (n: number, node: number | null = null): Cell => ({ kind: 'cell', id: id(100 + n), nodeId: node === null ? null : id(node) })
const node = (n: number, grid?: Record<string, unknown>): CanvasNode => ({ id: id(n), type: 'note', schemaVersion: 1, position: { x: n * 100, y: n * 50 }, data: { title: `c${n}`, ...(grid ? { grid } : {}) } })
const h = (...children: Tree[]): Tree => ({ kind: 'split', axis: 'h', children, weights: children.map(() => 1 / children.length) })
const v = (...children: Tree[]): Tree => ({ kind: 'split', axis: 'v', children, weights: children.map(() => 1 / children.length) })
const cardsOf = (tree: Tree) => leaves(tree).map(each => each.nodeId)

describe('grid schema', () => {
  it('accepts a tree and normalizes its weights', () => {
    const parsed = GridSchema.parse({ version: 1, root: { kind: 'split', axis: 'h', children: [cell(1), cell(2)], weights: [2, 6] }, out: [] })
    expect(parsed.root).toMatchObject({ weights: [0.25, 0.75] })
  })
  it('rejects a too deep tree, too many cells, a unary split, bad weights and repeated cell ids', () => {
    let deep: Tree = cell(0)
    for (let i = 1; i <= 17; i++) deep = { kind: 'split', axis: i % 2 ? 'h' : 'v', children: [deep, cell(i)], weights: [1, 1] }
    expect(GridSchema.safeParse({ version: 1, root: deep, out: [] }).success).toBe(false)
    const many = { kind: 'split', axis: 'h', children: Array.from({ length: 101 }, (_, i) => ({ kind: 'cell', id: id(1000 + i), nodeId: null })), weights: Array(101).fill(1) }
    expect(GridSchema.safeParse({ version: 1, root: many, out: [] }).success).toBe(false)
    expect(GridSchema.safeParse({ version: 1, root: { kind: 'split', axis: 'h', children: [cell(1)], weights: [1] }, out: [] }).success).toBe(false)
    expect(GridSchema.safeParse({ version: 1, root: { kind: 'split', axis: 'h', children: [cell(1), cell(2)], weights: [1, 0] }, out: [] }).success).toBe(false)
    expect(GridSchema.safeParse({ version: 1, root: h(cell(1), cell(1)), out: [] }).success).toBe(false)
  })
  it('keeps view.split readable and the grid optional in a layout', () => {
    expect(LayoutSchema.parse({ nodes: [], edges: [], view: { mode: 'grid', split: '1+2' } }).view).toEqual({ mode: 'grid', split: '1+2' })
    expect(LayoutSchema.parse({ nodes: [], edges: [], view: { mode: 'grid' } }).grid).toBeUndefined()
  })
})

describe('normalize and operations', () => {
  it('collapses unary splits and flattens a child on the same axis, weights proportional', () => {
    const tree: Tree = { kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [cell(1), { kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [cell(2), { kind: 'split', axis: 'v', weights: [1], children: [cell(3)] }] }] }
    expect(normalize(tree)).toEqual({ kind: 'split', axis: 'h', weights: [0.5, 0.25, 0.25], children: [cell(1), cell(2), cell(3)] })
  })
  it('removes a cell (neighbours take its space) and the last one leaves an empty cell', () => {
    expect(remove(h(cell(1), v(cell(2), cell(3))), id(102))).toEqual({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [cell(1), cell(3)] })
    expect(remove(cell(1, 5), id(101), cellIds())).toEqual({ kind: 'cell', id: id(900), nodeId: null })
  })
  it('empties and swaps contents', () => {
    const tree = h(cell(1, 1), cell(2, 2))
    expect(cardsOf(empty(tree, id(101)))).toEqual([null, id(2)])
    expect(cardsOf(swap(tree, id(101), id(102)))).toEqual([id(2), id(1)])
  })
  it('docks on the target split when the axis matches, else splits the target; a moved cell leaves no hole', () => {
    expect(dock(h(cell(1), cell(2)), cell(3), id(101), 'r')).toEqual({ kind: 'split', axis: 'h', weights: [0.25, 0.25, 0.5], children: [cell(1), cell(3), cell(2)] })
    expect(dock(h(cell(1), cell(2)), cell(3), id(102), 't')).toEqual({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [cell(1), { kind: 'split', axis: 'v', weights: [0.5, 0.5], children: [cell(3), cell(2)] }] })
    expect(dock(h(cell(1), cell(2), cell(3)), cell(1), id(103), 'b')).toEqual({ kind: 'split', axis: 'h', weights: [0.5, 0.5], children: [cell(2), { kind: 'split', axis: 'v', weights: [0.5, 0.5], children: [cell(3), cell(1)] }] })
  })
  it('docks a full column or row at the outer edge, also at the start', () => {
    expect(dockRoot(h(cell(1), cell(2)), cell(3), 'l')).toMatchObject({ axis: 'h', children: [cell(3), cell(1), cell(2)] })
    expect(dockRoot(h(cell(1), cell(2)), cell(3), 'b')).toEqual({ kind: 'split', axis: 'v', weights: [0.75, 0.25], children: [h(cell(1), cell(2)), cell(3)] })
  })
  it('resizes only the two neighbours, with an 8% floor', () => {
    const tree = v(cell(1), h(cell(2), cell(3), cell(4)))
    const moved = resize(tree, [1], 0, 0.1) as Extract<Tree, { kind: 'split' }>
    expect((moved.children[1] as Extract<Tree, { kind: 'split' }>).weights.map(w => +w.toFixed(4))).toEqual([0.4333, 0.2333, 0.3333])
    const floored = resize(tree, [1], 0, 5) as Extract<Tree, { kind: 'split' }>
    expect((floored.children[1] as Extract<Tree, { kind: 'split' }>).weights.map(w => +w.toFixed(4))).toEqual([0.5867, 0.08, 0.3333])
  })
})

describe('G2: equalize and the gap room', () => {
  it('equalizes only the split at the path', () => {
    const tree: Tree = { kind: 'split', axis: 'v', weights: [0.7, 0.3], children: [cell(1), { kind: 'split', axis: 'h', weights: [0.6, 0.3, 0.1], children: [cell(2), cell(3), cell(4)] }] }
    const even = equalize(tree, [1]) as Extract<Tree, { kind: 'split' }>
    expect(even.weights).toEqual([0.7, 0.3])
    expect(splitAt(even, [1])!.weights).toEqual([1 / 3, 1 / 3, 1 / 3])
    expect(equalize(tree, []) ).toMatchObject({ weights: [0.5, 0.5] })
    expect(equalize(tree, [0])).toBe(tree)
    expect(splitAt(tree, [0])).toBeUndefined()
  })
  it('a gap knows its split\'s room, so a drag of d px is a share of d / room', () => {
    const { gutters } = layoutTree(h(cell(1), cell(2), cell(3)), { x: 0, y: 0, width: 316, height: 100 }, 8)
    expect(gutters.map(each => each.room)).toEqual([300, 300])
    const moved = resize(h(cell(1), cell(2), cell(3)), gutters[0].path, gutters[0].index, 30 / gutters[0].room) as Extract<Tree, { kind: 'split' }>
    expect(moved.weights.map(w => +w.toFixed(4))).toEqual([0.4333, 0.2333, 0.3333])
  })
})

describe('G3: drop zones and drops', () => {
  const area = { x: 0, y: 0, width: 1000, height: 600 }
  const two = h(cell(1, 1), cell(2, 2))
  const shown = layoutTree(two, area, 8).cells
  it('decides the zone: outer band, centre swap, nearest side dock, outside null', () => {
    expect(dropZone({ x: 10, y: 300 }, shown, area)).toEqual({ kind: 'root', side: 'l', preview: { x: 0, y: 0, width: 44, height: 600 } })
    expect(dropZone({ x: 990, y: 300 }, shown, area)).toMatchObject({ kind: 'root', side: 'r', preview: { x: 956, width: 44 } })
    expect(dropZone({ x: 500, y: 590 }, shown, area)).toMatchObject({ kind: 'root', side: 'b', preview: { y: 556, height: 44 } })
    expect(dropZone({ x: 250, y: 300 }, shown, area)).toMatchObject({ kind: 'swap', target: id(101), preview: { x: 0, width: 496 } })
    expect(dropZone({ x: 440, y: 300 }, shown, area)).toMatchObject({ kind: 'dock', target: id(101), side: 'r', preview: { x: 248, width: 248, height: 600 } })
    expect(dropZone({ x: 750, y: 60 }, shown, area)).toMatchObject({ kind: 'dock', target: id(102), side: 't', preview: { y: 0, height: 300 } })
    expect(dropZone({ x: 1200, y: 300 }, shown, area)).toBeNull()
    expect(dropZone({ x: 500, y: 300 }, shown, area)).toBeNull()
  })
  it('a moved cell leaves no hole; a swap keeps the shape, also with an empty cell; on itself nothing changes', () => {
    const grid: Grid = { version: 1, rev: 0, root: h(cell(1, 1), cell(2, 2), cell(3, null)), out: [] }
    const docked = dropOn(grid, { cell: id(101) }, { kind: 'dock', target: id(102), side: 'b', preview: area })
    expect(leaves(docked.root)).toHaveLength(3)
    expect(docked.root).toMatchObject({ axis: 'h', children: [{ axis: 'v', children: [cell(2, 2), cell(1, 1)] }, cell(3, null)] })
    const swapped = dropOn(grid, { cell: id(101) }, { kind: 'swap', target: id(103), preview: area })
    expect(cardsOf(swapped.root)).toEqual([null, id(2), id(1)])
    expect(dropOn(grid, { cell: id(101) }, { kind: 'swap', target: id(101), preview: area })).toBe(grid)
    const column = dropOn(grid, { cell: id(102) }, { kind: 'root', side: 'r', preview: area })
    expect(cardsOf(column.root)).toEqual([id(1), null, id(2)])
  })
  it('a card from out enters at the zone and leaves out; a swap sends the card there out', () => {
    const grid: Grid = { version: 1, rev: 0, root: h(cell(1, 1), cell(2, 2)), out: [id(5)] }
    const docked = dropOn(grid, { node: id(5) }, { kind: 'dock', target: id(101), side: 'l', preview: area }, cellIds())
    expect(cardsOf(docked.root)).toEqual([id(5), id(1), id(2)])
    expect(docked.out).toEqual([])
    const swapped = dropOn(grid, { node: id(5) }, { kind: 'swap', target: id(102), preview: area })
    expect(cardsOf(swapped.root)).toEqual([id(1), id(5)])
    expect(swapped.out).toEqual([id(2)])
  })
  it('a drop the core refuses (100 cells) changes nothing', () => {
    const full: Grid = { version: 1, rev: 0, root: { kind: 'split', axis: 'h', children: Array.from({ length: 100 }, (_, i) => ({ kind: 'cell', id: id(1000 + i), nodeId: null })), weights: Array(100).fill(0.01) }, out: [id(5)] }
    expect(dropOn(full, { node: id(5) }, { kind: 'root', side: 'r', preview: area })).toBe(full)
  })
})

describe('G4: cells and presets', () => {
  const grid = (root: Tree, out: string[] = []): Grid => ({ version: 1, rev: 0, root, out })
  it('every new preset lists its cells in reading order (2+1 keeps B1\'s slot order) and is a valid tree', () => {
    for (const key of Object.keys(GRID_PRESETS) as GridPresetKey[]) {
      const cells = Array.from({ length: GRID_PRESETS[key].cells }, (_, n) => cell(n))
      const tree = normalize(GRID_PRESETS[key].build(cells))
      if (key !== '2+1') expect(readingOrder(tree).map(each => each.id)).toEqual(cells.map(each => each.id))
      expect(GridSchema.safeParse({ version: 1, root: tree, out: [] }).success).toBe(true)
    }
    expect(normalize(GRID_PRESETS['3col'].build([cell(0), cell(1), cell(2)]))).toMatchObject({ weights: [1 / 3.4, 1.4 / 3.4, 1 / 3.4] })
  })
  it('a new card fills the chosen empty cell, or a new cell right of an occupied one; a gone cell gives null', () => {
    const start = grid(h(cell(1, 1), cell(2, null)), [id(5)])
    expect(cardsOf(placeNew(start, id(5), id(102))!.root)).toEqual([id(1), id(5)])
    expect(placeNew(start, id(5), id(102))!.out).toEqual([])
    const beside = placeNew(start, id(6), id(101), cellIds())!
    expect(cardsOf(beside.root)).toEqual([id(1), id(6), null])
    expect(placeNew(start, id(6), id(999))).toBeNull()
    // reconcile keeps it there afterwards.
    expect(cardsOf(reconcile({ nodes: [node(1), node(6)], edges: [], grid: beside }).grid!.root)).toEqual([id(1), id(6), null])
  })
  it('adds an empty cell beside one or at the outer edge, takes a card out, removes a cell keeping its card', () => {
    const start = grid(h(cell(1, 1), cell(2, 2)))
    const below = addEmpty(start, { cell: id(101), side: 'b' }, cellIds())
    expect(below.cell).not.toBeNull()
    expect(below.grid.root).toMatchObject({ children: [{ axis: 'v', children: [cell(1, 1), { id: below.cell, nodeId: null }] }, cell(2, 2)] })
    const row = addEmpty(start, { edge: 'b' }, cellIds())
    expect(row.grid.root).toMatchObject({ axis: 'v', children: [{ axis: 'h' }, { kind: 'cell', id: row.cell }] })
    const taken = takeOut(start, id(102))
    expect(cardsOf(taken.root)).toEqual([id(1), null])
    expect(taken.out).toEqual([id(2)])
    const removed = removeCell(start, id(101))
    expect(removed.root).toEqual(cell(2, 2))
    expect(removed.out).toEqual([id(1)])
    expect(removeCell(start, id(999))).toBe(start)
  })
})

describe('layoutTree', () => {
  it('gives whole pixels, the gaps between cells, and matches the old quadrants', () => {
    const area = { x: 4, y: 104, width: 992, height: 692 }
    const { cells, gutters } = layoutTree(GRID_PRESETS['2x2'].build([cell(0), cell(1), cell(2), cell(3)]), area)
    // B1's cellRect for 2×2 in 1000×800 below 100: (4,104,492,392), (504,104,…), (4,504,…), (504,504,…).
    expect(cells.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([[4, 104, 492, 342], [4, 454, 492, 342], [504, 104, 492, 342], [504, 454, 492, 342]])
    expect(gutters.find(each => !each.path.length)).toMatchObject({ path: [], index: 0, axis: 'h', x: 496, width: 8 })
    const thirds = layoutTree(h(cell(1), cell(2), cell(3)), { x: 0, y: 0, width: 1001, height: 10 }).cells
    expect(thirds.every(each => Number.isInteger(each.x) && Number.isInteger(each.width))).toBe(true)
    expect(thirds[2].x + thirds[2].width).toBe(1001)
  })
  it('orders cells for reading (rows, then columns)', () => {
    expect(readingOrder(GRID_PRESETS['2x2'].build([cell(0), cell(1), cell(2), cell(3)])).map(each => each.id)).toEqual([0, 1, 2, 3].map(n => id(100 + n)))
  })
})

describe('migrate, reconcile, presets', () => {
  const legacy = (split: string, ...nodes: CanvasNode[]): Layout => ({ nodes, edges: [], view: { mode: 'grid', split: split as '2x2' } })
  it('migrates the legacy slots and out where the old grid showed them', () => {
    const grid = migrate(legacy('1+2', node(1, { slot: 2 }), node(2), node(3, { slot: 0, out: true }), node(4)), cellIds())
    // As gridPlacement: a card taken off returns to its preferred slot when it is free; the one left over is off.
    expect(readingOrder(grid.root).map(each => each.nodeId)).toEqual([id(3), id(2), id(1)])
    expect(grid.out).toEqual([id(4)])
    expect(migrate({ nodes: [node(1)], edges: [] }, cellIds()).root).toMatchObject({ axis: 'h' })
  })
  it('places a new card in the first empty cell, then as a new column; a removed card leaves its cell empty', () => {
    const start = reconcile({ nodes: [node(1), node(2), node(3), node(4)], edges: [] }, cellIds())
    expect(readingOrder(start.grid!.root).map(each => each.nodeId)).toEqual([id(1), id(2), id(3), id(4)])
    const grown = reconcile({ ...start, nodes: [...start.nodes, node(5)] }, cellIds())
    expect(leaves(grown.grid!.root)).toHaveLength(5)
    expect(grown.grid!.root).toMatchObject({ axis: 'h', weights: [0.25, 0.25, 0.5].map(() => expect.any(Number)) })
    const gone = reconcile({ ...grown, nodes: grown.nodes.filter(each => each.id !== id(2)) })
    expect(cardsOf(gone.grid!.root).filter(Boolean)).toHaveLength(4)
    expect(reconcile(gone)).toBe(gone)
  })
  it('a card in a cell wins over out, a duplicate keeps the first cell, out loses deleted cards', () => {
    const grid: Grid = { version: 1, rev: 0, root: h(cell(1, 1), cell(2, 1), cell(3, null)), out: [id(1), id(2), id(9)] }
    const fixed = reconcile({ nodes: [node(1), node(2)], edges: [], grid })
    expect(cardsOf(fixed.grid!.root)).toEqual([id(1), null, null])
    expect(fixed.grid!.out).toEqual([id(2)])
  })
  it('a full grid sends the card that does not fit out, without failing', () => {
    const full: Grid = { version: 1, rev: 0, root: { kind: 'split', axis: 'h', children: Array.from({ length: 100 }, (_, i) => ({ kind: 'cell', id: id(1000 + i), nodeId: id(2000 + i) })), weights: Array(100).fill(0.01) }, out: [] }
    const nodes = [...Array.from({ length: 100 }, (_, i) => ({ ...node(1), id: id(2000 + i) })), node(5)]
    expect(reconcile({ nodes, edges: [], grid: full }).grid!.out).toEqual([id(5)])
  })
  it('a preset keeps the cards in reading order; the extra go out; a card from out takes a cell', () => {
    const grid = reconcile({ nodes: [node(1), node(2), node(3), node(4)], edges: [] }, cellIds()).grid!
    const small = applyPreset(grid, '1+2', cellIds())
    expect(readingOrder(small.root).map(each => each.nodeId)).toEqual([id(1), id(2), id(3)])
    expect(small.out).toEqual([id(4)])
    const first = readingOrder(small.root)[0]
    const swapped = placeFromOut(small, id(4), first.id)
    expect(readingOrder(swapped.root).map(each => each.nodeId)).toEqual([id(4), id(2), id(3)])
    expect(swapped.out).toEqual([id(1)])
    expect(readingOrder(applyPreset(swapped, '3x3', cellIds()).root).map(each => each.nodeId).slice(0, 4)).toEqual([id(4), id(2), id(3), null])
  })
  // B1's SPLITS, as fractions of the area, in slot order; cellRect put each slot there, 4 px in from every side.
  const third = 1 / 3, OLD: Record<'2x2' | '3x3' | '1+2' | '2+1', [number, number, number, number][]> = {
    '2x2': [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
    '3x3': Array.from({ length: 9 }, (_, slot) => [(slot % 3) * third, Math.floor(slot / 3) * third, third, third] as [number, number, number, number]),
    '1+2': [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
    '2+1': [[0, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0, 0.5, 1]]
  }
  it.each(Object.keys(OLD) as (keyof typeof OLD)[])('migrates %s with each slot in the rectangle SPLITS gave it', key => {
    const cards = OLD[key].map((_, slot) => node(slot + 1, { slot }))
    const grid = migrate(legacy(key, ...cards), cellIds()), area = { x: 0, y: 100, width: 1201, height: 701 }
    const shown = layoutTree(grid.root, { x: area.x + 4, y: area.y + 4, width: area.width - 8, height: area.height - 8 }, 8).cells
    OLD[key].forEach(([fx, fy, fw, fh], slot) => {
      const rect = shown.find(each => each.nodeId === id(slot + 1))!
      const old = { x: area.x + fx * area.width + 4, y: area.y + fy * area.height + 4, width: fw * area.width - 8, height: fh * area.height - 8 }
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(rect[side] - old[side])).toBeLessThanOrEqual(1)
    })
    expect(grid.out).toEqual([])
  })
})

describe('shares, not raw weights (P1)', () => {
  const two = (weights: unknown[], children: unknown[] = [cell(1), cell(2)]) => GridSchema.safeParse({ version: 1, root: { kind: 'split', axis: 'h', children, weights }, out: [] })
  it('takes any finite positive raw weights whose shares are big enough', () => {
    for (const weights of [[1e308, 1e308], [Number.NaN, 1], [0, 1], [-1, 2], [1e-6, 1e6], [1, 1e5]]) expect(two(weights).success).toBe(false)
    for (const weights of [[1e300, 1e300], [2e-9, 1e-9], [1, 9999]]) expect(two(weights).success).toBe(true)
  })
  it('judges the share after flattening: at the limit it passes, just under it does not', () => {
    const nested = (inner: number) => GridSchema.safeParse({ version: 1, out: [], root: { kind: 'split', axis: 'h', weights: [1, 99], children: [{ kind: 'split', axis: 'h', weights: [1, inner], children: [cell(1), cell(2)] }, cell(3)] } })
    expect(nested(99).success).toBe(true)
    expect(nested(99.5).success).toBe(false)
    // On another axis nothing is flattened: each split's own shares count.
    expect(GridSchema.safeParse({ version: 1, out: [], root: { kind: 'split', axis: 'h', weights: [1, 99], children: [{ kind: 'split', axis: 'v', weights: [1, 99.5], children: [cell(1), cell(2)] }, cell(3)] } }).success).toBe(true)
  })
  it('property: whatever the schema takes survives reconcile and JSON, and reads back the same tree', () => {
    let seed = 7, cellsMade = 5000
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const RAW = [1, 2, 0.5, 99, 1e-3, 1e-4, 1e4, 9999, 1e-6, 1e6, 1e300, 3e-9]
    const make = (depth: number): unknown => {
      if (depth >= 5 || random() < 0.35) return { kind: 'cell', id: id(cellsMade++), nodeId: null }
      const count = 2 + Math.floor(random() * 3)
      return { kind: 'split', axis: random() < 0.5 ? 'h' : 'v', children: Array.from({ length: count }, () => make(depth + 1)), weights: Array.from({ length: count }, () => RAW[Math.floor(random() * RAW.length)]) }
    }
    let taken = 0
    for (let round = 0; round < 400; round++) {
      const first = GridSchema.safeParse({ version: 1, root: make(0), out: [] })
      if (!first.success) continue
      taken++
      const saved = reconcile({ nodes: [], edges: [], grid: first.data }).grid!
      const again = GridSchema.safeParse(JSON.parse(JSON.stringify(saved)))
      expect(again.success).toBe(true)
      expect(sameGrid(again.data, saved)).toBe(true)
      expect(sameGrid(again.data, first.data)).toBe(true)
    }
    expect(taken).toBeGreaterThan(50)
  })
  it('an operation whose flattening would underflow leaves the tree as it was', () => {
    const tiny: Tree = { kind: 'split', axis: 'h', weights: [1e-200, 1], children: [{ kind: 'split', axis: 'h', weights: [1e-200, 1], children: [cell(1), cell(2)] }, cell(3)] }
    expect(normalize(tiny)).toBe(tiny)
    expect(dock(tiny, cell(4), id(103), 'r')).toBe(tiny)
    expect(remove(tiny, id(103))).toBe(tiny)
    expect(resize(h(cell(1), cell(2)), [], 0, Number.NaN)).toEqual(h(cell(1), cell(2)))
  })
})

describe('settleGrid: the renderer and a save that returns (P2)', () => {
  const grid = (rev: number, n: number): Grid => ({ version: 1, rev, root: cell(n, n), out: [] })
  it('adopts main when nothing changed locally since the save', () => {
    const sent = grid(3, 1), saved = grid(4, 1)
    expect(settleGrid(sent, sent, saved, true)).toEqual({ grid: saved })
  })
  it('keeps a later local edit and takes the rev of an accepted save', () => {
    const sent = grid(3, 1), local = grid(3, 2), saved = grid(4, 1)
    expect(settleGrid(local, sent, saved, true)).toEqual({ grid: { ...local, rev: 4 } })
  })
  it('a refused save with a local edit keeps it on main\'s rev and retries, twice in a row at most, then adopts main and says so', () => {
    const sent = grid(3, 1), local = grid(3, 2), saved = grid(7, 5)
    expect(settleGrid(sent, sent, saved, false)).toEqual({ grid: { ...sent, rev: 7 }, retry: true })
    expect(settleGrid(local, sent, saved, false, 1)).toEqual({ grid: { ...local, rev: 7 }, retry: true })
    expect(settleGrid(local, sent, saved, false, 2)).toEqual({ grid: saved, gaveUp: true })
  })
  it('a refused save that matches main, or with nothing local, just adopts main', () => {
    const saved = grid(7, 5)
    expect(settleGrid({ ...saved, rev: 2 }, undefined, saved, false)).toEqual({ grid: saved })
    expect(settleGrid(undefined, undefined, saved, false)).toEqual({ grid: saved })
    expect(settleGrid(grid(3, 2), grid(3, 1), undefined, true)).toEqual({ grid: grid(3, 2) })
  })
  it('a retried edit reconciled with the current cards: main\'s new card goes in, a removed one leaves', () => {
    const local: Grid = { version: 1, rev: 3, root: h(cell(1, 1), cell(2, 2)), out: [] }
    const retried = settleGrid(local, local, { ...local, rev: 9, root: h(cell(1, 1), cell(2, 2), cell(3, 3)) }, false)
    const layout = reconcile({ nodes: [node(1), node(3)], edges: [], grid: retried.grid }, cellIds())
    expect(layout.grid!.rev).toBe(9)
    expect(cardsOf(layout.grid!.root)).toEqual([id(1), id(3)])
  })
})

describe('G5 links', () => {
  const left = { x: 0, y: 0, width: 100, height: 100 }, right = { x: 200, y: 0, width: 100, height: 100 }, below = { x: 0, y: 300, width: 100, height: 100 }
  it('anchors on the middle of the side facing the other cell', () => {
    expect(facingAnchor(left, right)).toEqual({ x: 100, y: 50, horizontal: true, sign: 1 })
    expect(facingAnchor(right, left)).toEqual({ x: 200, y: 50, horizontal: true, sign: -1 })
    expect(facingAnchor(left, below)).toEqual({ x: 50, y: 100, horizontal: false, sign: 1 })
    expect(facingAnchor(below, left)).toEqual({ x: 50, y: 300, horizontal: false, sign: -1 })
  })
  it('curves between the facing sides, handles out along the normals (at least 40 px)', () => {
    const curve = facingCurve(left, right)
    expect(curve.path).toBe('M100 50C140 50 160 50 200 50')
    const far = facingCurve(left, { ...right, x: 600 })
    expect(far.path).toBe('M100 50C300 50 400 50 600 50')
    expect(facingCurve(left, below).path).toBe('M50 100C50 180 50 220 50 300')
  })
  it('draws only edges whose two cards hold a cell (a card off the grid draws none)', () => {
    const edges = [{ id: 'e1', source: 'a', target: 'b' }, { id: 'e2', source: 'a', target: 'out' }, { id: 'e3', source: 'a', target: 'a' }]
    expect(gridLinks(edges, { a: left, b: right }).map(link => link.id)).toEqual(['e1'])
  })
  // L2: a 2×2 grid, 100 px cells 8 px apart: A B / C D.
  const A = { x: 0, y: 0, width: 100, height: 100 }, B = { x: 108, y: 0, width: 100, height: 100 }, C = { x: 0, y: 108, width: 100, height: 100 }, D = { x: 108, y: 108, width: 100, height: 100 }
  const four = [A, B, C, D]
  it('runs side by side neighbours along the gap they share', () => {
    expect(gutterRoute(A, B, four)).toEqual([{ x: 104, y: 0 }, { x: 104, y: 100 }])
    const link = gridLinks([{ id: 'e', source: 'a', target: 'b' }], { a: A, b: B }, four)[0]
    expect(link.path).toBe('M104 0L104 100')
  })
  it('runs neighbours above and below along the gap they share', () => {
    expect(gutterRoute(A, C, four)).toEqual([{ x: 0, y: 104 }, { x: 100, y: 104 }])
    // A tall cell beside two: only the shared stretch.
    const tall = { x: 108, y: 0, width: 100, height: 208 }
    expect(gutterRoute(C, tall, [A, C, tall])).toEqual([{ x: 104, y: 108 }, { x: 104, y: 208 }])
  })
  it('goes around between cells that are not neighbours, never over a cell', () => {
    const route = gutterRoute(A, D, four)!
    expect(route.length).toBeGreaterThan(1)
    // Each stretch is on a gap line (or the outer margin), and crosses no cell's inside.
    const inside = (r: typeof A, x: number, y: number) => x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height
    for (let k = 1; k < route.length; k++) {
      const p = route[k - 1], q = route[k]
      expect(p.x === q.x || p.y === q.y).toBe(true)
      for (let t = 0; t <= 20; t++) { const x = p.x + (q.x - p.x) * t / 20, y = p.y + (q.y - p.y) * t / 20; expect(four.some(r => inside(r, x, y))).toBe(false) }
    }
    // Three in a row: from the first to the third along the outer margin or the gaps, not through the middle one.
    const row = [{ x: 0, y: 0, width: 100, height: 100 }, { x: 108, y: 0, width: 100, height: 100 }, { x: 216, y: 0, width: 100, height: 100 }]
    const around = gutterRoute(row[0], row[2], row)!
    expect(around[0].x).toBe(104)
    expect(around[around.length - 1].x).toBe(212)
    expect(around.slice(1, -1).every(point => point.y === -2 || point.y === 102)).toBe(true)
    expect(gridLinks([{ id: 'e', source: 'a', target: 'c' }], { a: row[0], c: row[2] }, row)[0].path).toMatch(/^M104 (-2|102)L212 (-2|102)$/)
    // Diagonal cells meet at one crossing: beside A to it, then beside D.
    expect(gutterRoute(A, D, four)).toEqual([{ x: 104, y: 50 }, { x: 104, y: 104 }, { x: 158, y: 104 }])
  })
  it('rounds the corners, never past half of a side', () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }])).toBe('M0 0L0 16Q0 20 4 20L20 20')
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 2 }, { x: 20, y: 2 }])).toBe('M0 0L0 1Q0 2 1 2L20 2')
  })
  it('tags a header with at most two others, then +n, the title naming each', () => {
    const title = (nodeId: string) => nodeId.toUpperCase()
    const edges = [{ id: '1', source: 'a', target: 'b' }, { id: '2', source: 'c', target: 'a' }, { id: '3', source: 'a', target: 'b' }, { id: '4', source: 'a', target: 'd' }, { id: '5', source: 'e', target: 'a' }, { id: '6', source: 'b', target: 'c' }]
    expect(linkTags(edges, 'a', title)).toEqual([{ text: '↔ B', title: 'Conectado a B' }, { text: '↔ C', title: 'Conectado a C' }, { text: '+2', title: 'Conectado também a D, E' }])
    expect(linkTags(edges, 'd', title)).toEqual([{ text: '↔ A', title: 'Conectado a A' }])
    expect(linkTags(edges, 'z', title)).toEqual([])
  })
})
