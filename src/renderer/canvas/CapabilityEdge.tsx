import { createContext, useContext } from 'react'
import { BaseEdge, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react'
import { facingCurve, type Rect } from '../../../packages/protocol'

// A connection is the whole permission (5.34): two linked cards interact freely, both ways. The edge is a bare line
// with no label; the card's Conexões menu removes it (a layout save is all that adds or removes one).
// Live pairs ('origin>target', card ids) with a pending request, as each terminal's Fila reports them (its agent's
// invocation id translated to its card): the connection between them lights up (prototype §6). No new IPC.
export type Activity = { live: ReadonlySet<string>; report(card: string, agent: string | null, pairs: readonly string[]): void }
export const ActivityContext = createContext<Activity>({ live: new Set(), report() {} })
// The prototype's anchor and curve (§6) are packages/protocol/grid.ts's (facingCurve), shared with the grid's links.
// Busy: a request is pending between the two cards, either way (session ids, as the Filas report them).
export const busyPair = (live: ReadonlySet<string>, a: string, b: string) => live.has(`${a}>${b}`) || live.has(`${b}>${a}`)
function box(node: ReturnType<typeof useInternalNode>): Rect | null {
  if (!node?.measured.width || !node.measured.height) return null
  return { x: node.internals.positionAbsolute.x, y: node.internals.positionAbsolute.y, width: node.measured.width, height: node.measured.height }
}
export function CapabilityEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const { live } = useContext(ActivityContext)
  const sourceNode = useInternalNode(source), targetNode = useInternalNode(target)
  // Until both cards are measured, React Flow's own handle positions.
  const a = box(sourceNode), b = box(targetNode)
  const cardA = String(sourceNode?.data.sessionId ?? source), cardB = String(targetNode?.data.sessionId ?? target)
  const busy = busyPair(live, cardA, cardB)
  const [fallback] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const facing = a && b ? facingCurve(a, b) : null
  const path = facing?.path ?? fallback
  const ends = facing ? [facing.p, facing.q] : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  // At rest a discreet grey line; lit (accent, flowing dash, glow) while a request travels on it. A dot at each end,
  // no arrow (prototype §6).
  return <><BaseEdge id={id} path={path} className={`edge-line${busy ? ' on' : ''}`}/>
    {ends.map((end, index) => <circle key={index} className={`edge-end${busy ? ' on' : ''}`} cx={end.x} cy={end.y} r={3.5}/>)}</>
}
