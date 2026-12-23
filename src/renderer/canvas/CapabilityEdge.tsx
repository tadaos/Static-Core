import { createContext, useContext } from 'react'
import { BaseEdge, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react'
import { facingCurve, type Rect } from '../../../packages/protocol'

// A connection is the whole permission (5.34): two linked cards interact freely, both ways. The edge is a bare line
// with no label; the card's Conexões menu removes it (a layout save is all that adds or removes one).
// Live pairs ('from>to', node ids) with activity now (main's link activity): the connection between them lights up
// (prototype §6).
export const LivePairs = createContext<ReadonlySet<string>>(new Set())
// The prototype's anchor and curve (§6) are packages/protocol/grid.ts's (facingCurve), shared with the grid's links.
export const busyPair = (live: ReadonlySet<string>, a: string, b: string) => live.has(`${a}>${b}`) || live.has(`${b}>${a}`)
function box(node: ReturnType<typeof useInternalNode>): Rect | null {
  if (!node?.measured.width || !node.measured.height) return null
  return { x: node.internals.positionAbsolute.x, y: node.internals.positionAbsolute.y, width: node.measured.width, height: node.measured.height }
}
export function CapabilityEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const live = useContext(LivePairs)
  const sourceNode = useInternalNode(source), targetNode = useInternalNode(target)
  // Until both cards are measured, React Flow's own handle positions.
  const a = box(sourceNode), b = box(targetNode)
  const busy = busyPair(live, source, target)
  const [fallback] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const facing = a && b ? facingCurve(a, b) : null
  const path = facing?.path ?? fallback
  const ends = facing ? [facing.p, facing.q] : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  // At rest a discreet grey line; lit (accent, flowing dash, glow) while something travels on it. A dot at each end,
  // no arrow (prototype §6).
  return <><BaseEdge id={id} path={path} className={`edge-line${busy ? ' on' : ''}`}/>
    {ends.map((end, index) => <circle key={index} className={`edge-end${busy ? ' on' : ''}`} cx={end.x} cy={end.y} r={3.5}/>)}</>
}
