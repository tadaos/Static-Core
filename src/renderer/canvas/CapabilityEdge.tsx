import { createContext, useContext, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react'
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
export function CapabilityEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps) {
  const edges = useContext(EdgeContext), status = edges.status[id], { live } = useContext(ActivityContext)
  const busy = Boolean(status?.binding && live.has(`${status.binding.originId}>${status.binding.targetId}`))
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const [open, setOpen] = useState(false), [selection, setSelection] = useState<Capability[]>([]), [working, setWorking] = useState(false)
  const remembered = (data as { capabilities?: Capability[] } | undefined)?.capabilities ?? []
  const label = edgeLabel(status, remembered), granted = label.granted ? status!.granted : []
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action(); setOpen(false) } finally { setWorking(false) } }
  return <><BaseEdge id={id} path={path} markerEnd={markerEnd} className={busy ? 'edge-live' : undefined} style={busy ? { stroke: 'var(--sc-accent)', strokeDasharray: '7 9' } : { stroke: 'var(--sc-line-strong)', strokeDasharray: granted.length ? undefined : '6 5' }}/>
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
