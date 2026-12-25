import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Layout } from '../../packages/protocol'
import { layoutWriter } from './layout-writer'

const node = (id: string, x = 0) => ({ id, type: 'note', schemaVersion: 1, position: { x, y: 0 }, data: { title: id } }) as Layout['nodes'][number]
const moveTo = (x: number) => (layout: Layout): Layout => ({ ...layout, nodes: layout.nodes.map(each => each.id === 'a' ? { ...each, position: { x, y: 0 } } : each) })
let view: Layout, saves: Layout[], writer: ReturnType<typeof layoutWriter>
beforeEach(() => {
  vi.useFakeTimers()
  view = { nodes: [node('a'), node('b')], edges: [] }; saves = []
  const draw = (_id: string, layout: Layout) => { view = layout }
  writer = layoutWriter({ get: id => id === 'w' ? view : undefined, draw, save: (id, layout) => { writer.saved(id); draw(id, layout); saves.push(layout) } })
})
afterEach(() => vi.useRealTimers())

it('changes the layout as it is now, so a connection made since the last render stays', () => {
  view = { ...view, edges: [{ id: 'e', source: 'a', target: 'b' }] }
  writer.change('w', moveTo(8))
  expect(view).toMatchObject({ edges: [{ id: 'e' }], nodes: [{ position: { x: 8 } }, {}] })
  expect(saves).toEqual([view])
  writer.change('w', layout => layout)
  writer.change('gone', moveTo(1))
  expect(saves).toHaveLength(1)
})

it('only shows the frames of a drag and saves its end, once', () => {
  for (const x of [1, 2, 3]) writer.change('w', moveTo(x), true)
  expect([view.nodes[0].position.x, saves.length]).toEqual([3, 0])
  writer.change('w', moveTo(4))
  vi.runAllTimers()
  expect(saves.map(layout => layout.nodes[0].position.x)).toEqual([4])
})

it('saves what was only shown when no end comes, and at once on flush', () => {
  writer.change('w', moveTo(1), true)
  vi.advanceTimersByTime(499)
  expect(saves).toHaveLength(0)
  vi.advanceTimersByTime(1)
  expect(saves).toHaveLength(1)
  writer.change('w', moveTo(2), true)
  writer.flush(); writer.flush()
  vi.runAllTimers()
  expect(saves.map(layout => layout.nodes[0].position.x)).toEqual([1, 2])
})
