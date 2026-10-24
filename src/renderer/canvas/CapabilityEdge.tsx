import { createContext, useContext, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react'
import type { Capability, EdgeStatus } from '../../../packages/protocol'
import { CAPABILITY_LABELS, edgeLabel } from '../edge-label'

// A connection made in the UI grants what applies to its pair (connectCards); the label shows it and narrows or revokes
// it. Only these renderer IPC paths authorize; a layout save never does.
export type EdgeActions = { status: Record<string, EdgeStatus>; authorize(edgeId: string, selection: Capability[]): Promise<void>; remove(edgeId: string): Promise<void> }
export const EdgeContext = createContext<EdgeActions>({ status: {}, async authorize() {}, async remove() {} })
// Live pairs ('origin>target', session ids) with a pending request, as each terminal's Fila reports them: the
// connection between them lights up (prototype §6). No new IPC: the cards' own queue snapshots.
export type Activity = { live: ReadonlySet<string>; report(card: string, pairs: readonly string[]): void }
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
export function CapabilityEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const edges = useContext(EdgeContext), status = edges.status[id], { live } = useContext(ActivityContext)
  const busy = Boolean(status?.binding && live.has(`${status.binding.originId}>${status.binding.targetId}`))
  // Until both cards are measured, React Flow's own handle positions.
  const a = box(useInternalNode(source)), b = box(useInternalNode(target))
  const [fallback, fallbackX, fallbackY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const facing = a && b ? facingPath(a, b) : null
  const path = facing?.path ?? fallback, labelX = facing?.labelX ?? fallbackX, labelY = facing?.labelY ?? fallbackY
  const ends = facing ? [facing.p, facing.q] : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  const [open, setOpen] = useState(false), [selection, setSelection] = useState<Capability[]>([]), [working, setWorking] = useState(false)
  const remembered = (data as { capabilities?: Capability[] } | undefined)?.capabilities ?? []
  const label = edgeLabel(status, remembered), granted = label.granted ? status!.granted : []
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action(); setOpen(false) } finally { setWorking(false) } }
  // At rest a discreet grey line, dashed while nothing is granted; lit (accent, flowing dash, glow) while a request
  // travels on it. A dot at each end, no arrow (prototype §6).
  const tone = `edge-line${busy ? ' on' : granted.length ? '' : ' ungranted'}`
  return <><BaseEdge id={id} path={path} className={tone}/>
    {ends.map((end, index) => <circle key={index} className={`edge-end${busy ? ' on' : ''}`} cx={end.x} cy={end.y} r={3.5}/>)}
    <EdgeLabelRenderer><div className="edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
      <button aria-expanded={open} title={label.title} onClick={() => { setSelection(granted); setOpen(value => !value) }}>{label.text}</button>
      {open && <div role="group" aria-label="Permissões da conexão" className="edge-panel">
        <p>Ao conectar, a origem recebe tudo o que se aplica a este destino. Desmarque o que não quiser e aplique; vale para as sessões atuais e o Reabrir concede de novo.</p>
        {status?.problem && <p role="alert">{status.problem}</p>}
        {(status?.allowed ?? []).map(capability => <label key={capability}><input type="checkbox" checked={selection.includes(capability)} onChange={event => setSelection(current => event.target.checked ? [...current, capability] : current.filter(item => item !== capability))}/> {CAPABILITY_LABELS[capability]}</label>)}
        <div><button disabled={working || !status?.allowed.length} onClick={() => void act(() => edges.authorize(id, selection))}>Aplicar</button><button disabled={working} onClick={() => void act(() => edges.remove(id))}>Remover conexão</button></div>
      </div>}
    </div></EdgeLabelRenderer></>
}
