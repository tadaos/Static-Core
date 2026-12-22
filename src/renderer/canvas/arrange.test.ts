import { describe, expect, it } from 'vitest'
import { LayoutSchema, type CanvasNode, type Layout } from '../../../packages/protocol'
import { arrange, bounds, frameOf, intersects, regroup, shownGroups, type Card } from './arrange'

const card = (id: string, x: number, y: number, width = 300, height = 200, hub = false): Card => ({ id, x, y, width, height, hub })
const edge = (source: string, target: string) => ({ source, target })
const moved = (cards: Card[], at: Record<string, { x: number; y: number }>) => cards.map(each => ({ ...each, ...at[each.id] }))
const overlaps = (cards: Card[]) => cards.flatMap((a, index) => cards.slice(index + 1).filter(b => intersects(a, b)).map(b => `${a.id}/${b.id}`))
const of = (cards: Card[], ...ids: string[]) => cards.filter(each => ids.includes(each.id))

// Two agents with their cards, piled up, and two loose notes.
const pile = [
  card('solta', 0, 0), card('nota', 10, 10, 290, 210), card('claude', 20, 20, 440, 480, true), card('portal', 30, 30, 900, 600),
  card('codex', 40, 40, 420, 250, true), card('arquivo', 50, 50, 460, 560), card('longe', 60, 60), card('outra', 5, 70)
]
const links = [edge('nota', 'claude'), edge('claude', 'portal'), edge('arquivo', 'codex'), edge('longe', 'portal')]

describe('arrange', () => {
  it('leaves no overlap, keeps blocks apart and the loose cards last', () => {
    const cards = moved(pile, arrange(pile, links))
    expect(overlaps(cards)).toEqual([])
    const first = bounds(of(cards, 'nota', 'claude', 'portal', 'longe')), second = bounds(of(cards, 'arquivo', 'codex'))
    expect(intersects(first, second)).toBe(false)
    const end = Math.max(first.y + first.height, second.y + second.height)
    for (const loose of of(cards, 'solta', 'outra')) expect(loose.y).toBeGreaterThan(end)
  })
  it('puts the agent at the left and farther cards farther right', () => {
    const cards = moved(pile, arrange(pile, links)), x = (id: string) => of(cards, id)[0].x
    expect(x('claude')).toBeLessThan(x('nota'))
    expect(x('longe')).toBeGreaterThan(x('portal'))
    expect(x('codex')).toBeLessThan(x('arquivo'))
  })
  it('is deterministic, keeps the corner and moves nothing the second time', () => {
    const at = arrange(pile, links), cards = moved(pile, at)
    expect(arrange(pile, links)).toEqual(at)
    expect({ x: bounds(cards).x, y: bounds(cards).y }).toEqual({ x: 0, y: 0 })
    expect(arrange(cards, links)).toEqual(at)
  })
  it('splits a tall column', () => {
    const many = [card('a', 0, 0, 400, 300, true), ...Array.from({ length: 12 }, (_, index) => card(`n${index}`, 0, index))]
    const cards = moved(many, arrange(many, many.slice(1).map(each => edge('a', each.id))))
    expect(overlaps(cards)).toEqual([])
    expect(bounds(cards).height).toBeLessThanOrEqual(900)
    expect(arrange(cards, many.slice(1).map(each => edge('a', each.id)))).toEqual(Object.fromEntries(cards.map(each => [each.id, { x: each.x, y: each.y }])))
  })
  it('keeps a group whole, its frame clear of the other cards', () => {
    const groups = [{ id: 'g', nodeIds: ['nota', 'codex', 'solta'] }], at = arrange(pile, links, groups), cards = moved(pile, at)
    const frame = frameOf(of(cards, ...groups[0].nodeIds))
    expect(overlaps(cards)).toEqual([])
    for (const other of cards.filter(each => !groups[0].nodeIds.includes(each.id))) expect(intersects(frame, other)).toBe(false)
    expect(arrange(cards, links, groups)).toEqual(at)
  })
  it('goes below what is not being arranged', () => {
    const chosen = of(pile, 'claude', 'nota'), others = [card('x', 0, 100, 2000, 50), card('y', 0, 400, 2000, 50)]
    for (const each of moved(chosen, arrange(chosen, links, [], others))) for (const other of others) expect(intersects(each, other)).toBe(false)
  })
  it('takes no card', () => expect(arrange([], [])).toEqual({}))
})

describe('groups', () => {
  const [a, b, c, g, h] = Array.from({ length: 5 }, () => crypto.randomUUID())
  const node = (id: string): CanvasNode => ({ id, type: 'note', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: id.slice(0, 8) } })
  const layout: Layout = { nodes: [a, b, c].map(node), edges: [{ id: 'e', source: a, target: b }] }
  it('holds a card in one group at most and drops an empty one; cards and edges stay', () => {
    const one = regroup(layout, [a, b], { id: g, title: 'Um', nodeIds: [] }), two = regroup(one, [b, a], { id: h, title: 'Dois', nodeIds: [] })
    expect(one.groups).toEqual([{ id: g, title: 'Um', nodeIds: [a, b] }])
    expect(two.groups).toEqual([{ id: h, title: 'Dois', nodeIds: [b, a] }])
    expect(regroup(two, [c], two.groups![0]).groups![0].nodeIds).toEqual([b, a, c])
    expect(regroup(two, [a, b]).groups).toEqual([])
    expect(two.nodes).toBe(layout.nodes); expect(two.edges).toBe(layout.edges)
  })
  it('ignores removed cards', () => {
    const grouped = regroup(layout, [a, b], { id: g, title: 'Um', nodeIds: [] })
    expect(shownGroups({ ...grouped, nodes: [node(b)] })[0].nodeIds).toEqual([b])
    expect(shownGroups({ ...grouped, nodes: [] })).toEqual([])
  })
  it('is saved with the layout, and a layout from before it still reads', () => {
    expect(LayoutSchema.parse(layout)).toEqual(layout)
    const grouped = regroup(layout, [a], { id: g, title: 'Um', color: 'blue', nodeIds: [] })
    expect(LayoutSchema.parse(JSON.parse(JSON.stringify(grouped)))).toEqual(grouped)
  })
})
