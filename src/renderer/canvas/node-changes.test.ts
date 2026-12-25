import { expect, it } from 'vitest'
import type { CanvasNode, Layout } from '../../../packages/protocol'
import { cardFor, changeNodes, passingChanges, reuseNodes } from './node-changes'

const node = (id: string, type = 'note') => ({ id, type, schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: id } }) as CanvasNode
const layout: Layout = { nodes: [node('a'), node('b')], edges: [{ id: 'e', source: 'a', target: 'b' }] }

it('applies React Flow\'s changes to the given layout: whole positions, the rest kept, a selection nothing', () => {
  const next = changeNodes(layout, [{ type: 'position', id: 'a', position: { x: 10.4, y: 3.6 }, dragging: true }, { type: 'select', id: 'b', selected: true }])
  expect(next.nodes[0].position).toEqual({ x: 10, y: 4 })
  expect(next.nodes[1]).toBe(layout.nodes[1])
  expect(next.edges).toBe(layout.edges)
  expect(changeNodes(layout, [{ type: 'select', id: 'a', selected: true }])).toBe(layout)
})

it('tells a frame of a drag or a resize from what is saved at once', () => {
  const position = { type: 'position' as const, id: 'a', position: { x: 1, y: 1 } }, size = { type: 'dimensions' as const, id: 'a', dimensions: { width: 1, height: 1 } }
  expect(passingChanges([{ ...position, dragging: true }])).toBe(true)
  expect(passingChanges([{ ...position, dragging: false }])).toBe(false)
  expect(passingChanges([position])).toBe(false)
  expect(passingChanges([position, { ...size, resizing: true, setAttributes: true }])).toBe(true)
  expect(passingChanges([{ ...size, resizing: false }])).toBe(false)
  expect(passingChanges([size])).toBe(false)
  expect(passingChanges([size], true)).toBe(true)
  expect(passingChanges([{ ...size, resizing: false }], true)).toBe(false)
  expect(passingChanges([{ type: 'remove', id: 'a' }])).toBe(false)
})

it('gives a cell only the new card of the kind asked for it', () => {
  const wanted = { cell: 'c', kind: 'agent', known: new Set(['a']) }
  expect(cardFor(wanted, [node('a', 'agent'), node('b')])).toBeUndefined()
  expect(cardFor(wanted, [node('a', 'agent'), node('b'), node('c', 'agent')])?.id).toBe('c')
  expect(cardFor({ ...wanted, kind: 'component:x' }, [node('d', 'component')])?.id).toBe('d')
})

it('keeps the object of each node nothing changed in', () => {
  const data = {}, made = (x: number, className?: string) => ({ id: 'a', position: { x, y: 0 }, data, domAttributes: { inert: true }, className })
  const before = [made(1), { ...made(1), id: 'b' }]
  const next = reuseNodes(before, [made(1), { ...made(2), id: 'b' }, { ...made(1), id: 'c' }])
  expect(next[0]).toBe(before[0])
  expect(next[1]).toMatchObject({ id: 'b', position: { x: 2 } })
  expect(next).toHaveLength(3)
  expect(reuseNodes(before, [made(1, 'sized')])[0]).not.toBe(before[0])
  expect(reuseNodes(before, [{ ...made(1), data: {} }])[0]).not.toBe(before[0])
})
