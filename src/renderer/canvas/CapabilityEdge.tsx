import { createContext, useContext, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react'

// A connection is the whole permission (5.34): two linked cards interact freely, both ways. The edge only offers
// Remover conexão; a layout save is what adds or removes it.
export type EdgeActions = { remove(edgeId: string): Promise<void> }
export const EdgeContext = createContext<EdgeActions>({ async remove() {} })
// Live pairs ('origin>target', card ids) with a pending request, as each terminal's Fila reports them (its agent's
// invocation id translated to its card): the connection between them lights up (prototype §6). No new IPC.
export type Activity = { live: ReadonlySet<string>; report(card: string, agent: string | null, pairs: readonly string[]): void }
export const ActivityContext = createContext<Activity>({ live: new Set(), report() {} })
type Box = { x: number; y: number; w: number; h: number }
type Anchor = { x: number; y: number; horizontal: boolean; sign: number }
// The prototype's anchor (§6): the middle of the side of a that faces b.
function anchor(a: Box, b: Box): Anchor {
  const dx = b.x + b.w / 2 - a.x - a.w / 2, dy = b.y + b.h / 2 - a.y - a.h / 2
  if (Math.abs(dx) * a.h > Math.abs(dy) * a.w) return { x: dx > 0 ? a.x + a.w : a.x, y: a.y + a.h / 2, horizontal: true, sign: dx > 0 ? 1 : -1 }
  return { x: a.x + a.w / 2, y: dy > 0 ? a.y + a.h : a.y, horizontal: false, sign: dy > 0 ? 1 : -1 }
}
// A Bézier between the facing sides, its handles 40% of the span (at least 40 px) out along each side's normal;
// the label sits at its middle (t = .5).
export function facingPath(a: Box, b: Box) {
  const p = anchor(a, b), q = anchor(b, a), k = Math.max(40, Math.hypot(p.x - q.x, p.y - q.y) * 0.4)
  const out = (s: Anchor) => s.horizontal ? [s.x + s.sign * k, s.y] : [s.x, s.y + s.sign * k]
  const [c1x, c1y] = out(p), [c2x, c2y] = out(q)
  return { path: `M${p.x} ${p.y}C${c1x} ${c1y} ${c2x} ${c2y} ${q.x} ${q.y}`, p, q, labelX: (p.x + 3 * c1x + 3 * c2x + q.x) / 8, labelY: (p.y + 3 * c1y + 3 * c2y + q.y) / 8 }
}
function box(node: ReturnType<typeof useInternalNode>): Box | null {
  if (!node?.measured.width || !node.measured.height) return null
  return { x: node.internals.positionAbsolute.x, y: node.internals.positionAbsolute.y, w: node.measured.width, h: node.measured.height }
}
export function CapabilityEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const edges = useContext(EdgeContext), { live } = useContext(ActivityContext)
  const sourceNode = useInternalNode(source), targetNode = useInternalNode(target)
  // Until both cards are measured, React Flow's own handle positions.
  const a = box(sourceNode), b = box(targetNode)
  const cardA = String(sourceNode?.data.sessionId ?? source), cardB = String(targetNode?.data.sessionId ?? target)
  const busy = live.has(`${cardA}>${cardB}`) || live.has(`${cardB}>${cardA}`)
  const [fallback, fallbackX, fallbackY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const facing = a && b ? facingPath(a, b) : null
  const path = facing?.path ?? fallback, labelX = facing?.labelX ?? fallbackX, labelY = facing?.labelY ?? fallbackY
  const ends = facing ? [facing.p, facing.q] : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  const [open, setOpen] = useState(false), [working, setWorking] = useState(false)
  const remove = async () => { setWorking(true); try { await edges.remove(id); setOpen(false) } finally { setWorking(false) } }
  // At rest a discreet grey line; lit (accent, flowing dash, glow) while a request travels on it. A dot at each end,
  // no arrow (prototype §6).
  return <><BaseEdge id={id} path={path} className={`edge-line${busy ? ' on' : ''}`}/>
    {ends.map((end, index) => <circle key={index} className={`edge-end${busy ? ' on' : ''}`} cx={end.x} cy={end.y} r={3.5}/>)}
    <EdgeLabelRenderer><div className="edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
      <button aria-expanded={open} title="Cards conectados interagem livremente, nos dois sentidos" onClick={() => setOpen(value => !value)}>Conectados</button>
      {open && <div role="group" aria-label="Conexão" className="edge-panel">
        <p>Os dois cards interagem livremente enquanto estiverem ligados. Remover a conexão corta isso na hora.</p>
        <div><button disabled={working} onClick={() => void remove()}>Remover conexão</button></div>
      </div>}
    </div></EdgeLabelRenderer></>
}
