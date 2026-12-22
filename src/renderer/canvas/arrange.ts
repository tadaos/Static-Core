import type { CardGroup, Layout, Rect } from '../../../packages/protocol'

// "Arrumar" (contrato 6.9): cards without overlap, the connected ones together. Pure and deterministic, and arranging
// what is already arranged moves nothing: every order comes from the current place (top to bottom, left to right), so
// blocks keep the neighbourhood the person remembers.
// hub: an agent or terminal, the one its block is built around.
export type Card = Rect & { id: string; hub: boolean }
type Edges = readonly { source: string; target: string }[]
const CARD_GAP = 48, BLOCK_GAP = 120, COLUMN = 900, ASPECT = 1.8
// Room a group's frame takes around its cards; the title is in the top band.
const SIDE = 24, TITLE = 48

export function bounds(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y))
  return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y }
}
export function frameOf(rects: readonly Rect[]): Rect {
  const inner = bounds(rects)
  return { x: inner.x - SIDE, y: inner.y - TITLE, width: inner.width + 2 * SIDE, height: inner.height + TITLE + SIDE }
}
export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const reading = (a: Rect, b: Rect) => a.y - b.y || a.x - b.x
const linked = (edges: Edges, a: string, b: string) => edges.some(edge => (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a))

// Left to right in rows no wider than `width`, from 0,0.
function rows<T extends Rect>(items: readonly T[], width: number, gap: number): T[] {
  let x = 0, y = 0, tallest = 0
  return items.map(item => {
    if (x > 0 && x + item.width > width) { x = 0; y += tallest + gap; tallest = 0 }
    const placed = { ...item, x, y }
    x += item.width + gap; tallest = Math.max(tallest, item.height)
    return placed
  })
}

// One connected block from 0,0: the hub at the left, then the cards one connection away, two, …, each distance in a
// column (or a few, when one would be too tall).
function block(items: readonly Card[], edges: Edges): Card[] {
  const degree = (card: Card) => items.filter(other => linked(edges, card.id, other.id)).length
  const hub = [...items].sort((a, b) => Number(b.hub) - Number(a.hub) || degree(b) - degree(a) || reading(a, b))[0]
  const placed: Card[] = [{ ...hub, x: 0, y: 0 }]
  let left = items.filter(item => item !== hub).sort(reading), front = [hub]
  while (left.length) {
    const layer = left.filter(item => front.some(card => linked(edges, card.id, item.id)))
    const widest = Math.max(...layer.map(item => item.width)), x = bounds(placed).width + CARD_GAP
    let columns = 1, shown = rows(layer, widest, CARD_GAP)
    while (columns < layer.length && bounds(shown).height > Math.max(hub.height, COLUMN)) { columns++; shown = rows(layer, columns * (widest + CARD_GAP) - CARD_GAP, CARD_GAP) }
    placed.push(...shown.map(item => ({ ...item, x: item.x + x })))
    left = left.filter(item => !layer.includes(item)); front = layer
  }
  return placed
}

function connected(items: readonly Card[], edges: Edges): Card[][] {
  const left = new Set(items), found: Card[][] = []
  for (const first of items) {
    if (!left.delete(first)) continue
    const members = [first]
    for (const member of members) for (const other of left) if (linked(edges, member.id, other.id)) { left.delete(other); members.push(other) }
    found.push(members)
  }
  return found
}

// Blocks in rows, the loose cards (no connection, and not a group) in rows after them.
function pack(items: readonly Card[], edges: Edges, gap: number, groups: ReadonlySet<string>): Card[] {
  const blocks = connected(items, edges).map(members => {
    const cards = block(members, edges), size = bounds(cards), at = bounds(members)
    return { ...at, width: size.width, height: size.height, cards, loose: members.length === 1 && !groups.has(members[0].id) }
  }).sort(reading)
  const area = blocks.reduce((sum, each) => sum + (each.width + gap) * (each.height + gap), 0)
  const width = Math.max(Math.sqrt(area * ASPECT), ...blocks.map(each => each.width))
  const main = rows(blocks.filter(each => !each.loose), width, gap), loose = rows(blocks.filter(each => each.loose), width, gap)
  const below = main.length ? bounds(main).height + gap : 0
  return [...main, ...loose.map(each => ({ ...each, y: each.y + below }))]
    .flatMap(each => each.cards.map(card => ({ ...card, x: card.x + each.x, y: card.y + each.y })))
}

// The new position of each card. A group is arranged inside and then placed as one card, so frames never overlap. The
// result keeps the top left corner the cards have now, moved down past any of `others` (what is not being arranged).
export function arrange(cards: readonly Card[], edges: Edges, groups: readonly Pick<CardGroup, 'id' | 'nodeIds'>[] = [], others: readonly Rect[] = []): Record<string, { x: number; y: number }> {
  if (!cards.length) return {}
  const inside = new Map<string, Card[]>(), unit = new Map<string, string>()
  const units: Card[] = groups.flatMap(group => {
    const members = cards.filter(card => group.nodeIds.includes(card.id))
    if (!members.length) return []
    const placed = pack(members, edges, CARD_GAP, new Set())
    inside.set(group.id, placed)
    for (const member of members) unit.set(member.id, group.id)
    const { width, height } = frameOf(placed)
    return [{ ...frameOf(members), width, height, id: group.id, hub: members.some(member => member.hub) }]
  })
  units.push(...cards.filter(card => !unit.has(card.id)))
  const between = edges.map(edge => ({ source: unit.get(edge.source) ?? edge.source, target: unit.get(edge.target) ?? edge.target }))
  const placed = pack(units, between, BLOCK_GAP, new Set(inside.keys()))
  const at = { ...bounds(placed), ...(({ x, y }) => ({ x, y }))(bounds(units)) }
  for (let hit; (hit = others.find(other => intersects(at, other)));) at.y = hit.y + hit.height + BLOCK_GAP
  return Object.fromEntries(placed.flatMap(each => {
    const x = at.x + each.x, y = at.y + each.y
    return (inside.get(each.id)?.map(card => ({ id: card.id, x: x + SIDE + card.x, y: y + TITLE + card.y })) ?? [{ id: each.id, x, y }])
      .map(card => [card.id, { x: Math.round(card.x), y: Math.round(card.y) }])
  }))
}

// Groups (Layout.groups) are the renderer's: a removed card's id is ignored, and a group left without cards is gone.
export function shownGroups(layout: Layout): CardGroup[] {
  const present = new Set(layout.nodes.map(node => node.id))
  return (layout.groups ?? []).map(group => ({ ...group, nodeIds: group.nodeIds.filter(id => present.has(id)) })).filter(group => group.nodeIds.length)
}
// The cards leave the group they are in and join `target` (none: only leave): a card is in one group at most.
export function regroup(layout: Layout, nodeIds: readonly string[], target?: CardGroup): Layout {
  const groups = shownGroups(layout).map(group => ({ ...group, nodeIds: group.nodeIds.filter(id => !nodeIds.includes(id)) }))
  if (target) {
    const at = groups.findIndex(group => group.id === target.id)
    if (at < 0) groups.push({ ...target, nodeIds: [...nodeIds] }); else groups[at].nodeIds.push(...nodeIds)
  }
  return { ...layout, groups: groups.filter(group => group.nodeIds.length) }
}
