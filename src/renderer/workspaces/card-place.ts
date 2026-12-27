import type { CanvasNode, Layout } from '../../../packages/protocol'
import { intersects } from '../canvas/arrange'
import { DEFAULT_SIZE, type Area } from '../canvas/DrawLayer'

type Size = { width: number; height: number }
export const GAP = 24
const boxOf = (node: CanvasNode): Area => {
  const size = DEFAULT_SIZE[node.type] ?? DEFAULT_SIZE.component
  return { x: node.position.x, y: node.position.y, width: node.width ?? size.width, height: node.height ?? size.height }
}
// To the right of every card, for one nobody drew.
export const besideCards = ({ nodes }: Pick<Layout, 'nodes'>, size: Size): Area => ({ x: Math.max(0, ...nodes.map(node => node.position.x + (node.width ?? 420) + GAP)), y: nodes.length ? Math.min(...nodes.map(node => node.position.y)) : 0, ...size })
// Right beside one card when that place is free, else to the right of every card.
export function besideCard(layout: Pick<Layout, 'nodes'>, nodeId: string, size: Size): Area {
  const node = layout.nodes.find(node => node.id === nodeId)
  if (!node) return besideCards(layout, size)
  const box = boxOf(node), area = { x: box.x + box.width + GAP, y: box.y, ...size }
  return layout.nodes.some(other => other !== node && intersects(boxOf(other), area)) ? besideCards(layout, size) : area
}
