import { describe, expect, it } from 'vitest'
import { LayoutSchema, type CanvasNode, type Layout } from '../../../packages/protocol'
import { SPLITS, cellRect, gridPlacement, placeInGrid, withSlots } from './grid'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const node = (n: number, grid?: Record<string, unknown>): CanvasNode => ({ id: id(n), type: 'note', schemaVersion: 1, position: { x: n * 100, y: n * 50 }, data: { title: `c${n}`, ...(grid ? { grid } : {}) } })
const layout = (...nodes: CanvasNode[]): Layout => ({ nodes, edges: [], view: { mode: 'grid', split: '2x2' } })

describe('grid placement (B1)', () => {
  it('keeps saved slots, gives the next free one to cards without (or with a shared or missing) slot, the rest off the grid', () => {
    const nodes = [node(1, { slot: 2 }), node(2), node(3, { slot: 2 }), node(4, { slot: 7 }), node(5), node(6)]
    expect(gridPlacement(nodes, 4)).toEqual({ slots: { [id(1)]: 2, [id(2)]: 0, [id(3)]: 1, [id(4)]: 3 }, off: [id(5), id(6)] })
    expect(gridPlacement(nodes, 9).off).toEqual([])
  })
  it('saves the slots it gave and nothing else; the canvas positions never change', () => {
    const saved = withSlots(layout(node(1, { slot: 1 }), node(2), node(3), node(4), node(5)), 4)!
    expect(saved.nodes.map(n => n.data.grid)).toEqual([{ slot: 1 }, { slot: 0 }, { slot: 2 }, { slot: 3 }, undefined])
    expect(saved.nodes.map(n => n.position)).toEqual([1, 2, 3, 4, 5].map(n => ({ x: n * 100, y: n * 50 })))
    expect(withSlots(saved, 4)).toBeNull()
    expect(LayoutSchema.parse(saved).view).toEqual({ mode: 'grid', split: '2x2' })
  })
  it('a card brought from the list takes the slot; the one there leaves keeping it as preferred, and returns when it is free', () => {
    const full = withSlots(layout(node(1), node(2), node(3), node(4), node(5)), 4)!
    const swapped = placeInGrid(full, id(5), 1, 4)
    expect(gridPlacement(swapped.nodes, 4)).toEqual({ slots: { [id(1)]: 0, [id(5)]: 1, [id(3)]: 2, [id(4)]: 3 }, off: [id(2)] })
    expect(swapped.nodes[1].data.grid).toEqual({ slot: 1, out: true })
    expect(withSlots(swapped, 4)).toBeNull()
    // Card 5 removed: card 2's slot is free again and it goes back there.
    const back = withSlots({ ...swapped, nodes: swapped.nodes.filter(n => n.id !== id(5)) }, 4)!
    expect(back.nodes.find(n => n.id === id(2))!.data.grid).toEqual({ slot: 1 })
  })
  it('splits have their slot counts and cells fill the area', () => {
    expect(Object.fromEntries(Object.entries(SPLITS).map(([key, split]) => [key, split.cells.length]))).toEqual({ '2x2': 4, '3x3': 9, '1+2': 3, '2+1': 3 })
    for (const split of Object.values(SPLITS)) expect(split.cells.reduce((sum, cell) => sum + cell.width * cell.height, 0)).toBeCloseTo(1)
    expect(cellRect('1+2', 0, { x: 0, y: 50, width: 1000, height: 600 })).toEqual({ x: 4, y: 54, width: 492, height: 592 })
    expect(cellRect('2+1', 2, { x: 0, y: 50, width: 1000, height: 600 })).toEqual({ x: 504, y: 54, width: 492, height: 592 })
  })
})
