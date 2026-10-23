import { useCallback, useEffect, useState } from 'react'
import { ReactFlow, Background, Controls, ConnectionMode, Panel, applyNodeChanges, MarkerType, type NodeProps } from '@xyflow/react'
import type { CanvasNode, Layout } from '../../../packages/protocol'
import { Ports } from '../cards/context'
import { ComponentMenu } from '../menus/ComponentMenu'
import { DrawLayer, type Area, type ToolKind } from './DrawLayer'
import { NoteNode } from '../cards/NoteCard'
import { TerminalNode } from '../cards/TerminalCard'
import { PortalNode } from '../cards/PortalCard'
import { api } from '../api'
import { CapabilityEdge } from './CapabilityEdge'

function UnknownNode({ data }: NodeProps) { return <article className="card"><header>{String(data.title)}</header><p>Módulo indisponível. Configuração preservada.</p><Ports/></article> }
// Internal registry only; no external plugin execution.
const nodeTypes = { terminal: TerminalNode, note: NoteNode, portal: PortalNode, unknown: UnknownNode }
const edgeTypes = { capability: CapabilityEdge }
// Esc where the keys belong to something else (a terminal, a field, a menu, a modal) is theirs, not the canvas's.
const OWNS_ESCAPE = '.xterm, input, textarea, select, [role=menu], [role=dialog], .card-menu'

// The infinite canvas of one workspace: its cards and their connections, mounted while the workspace is open (A4). A
// card with a drawn area fills it ('sized'). A2a: the active card is React Flow's selection, one at a time and never
// saved: only it takes the keyboard and shows its menu; a click on the pane or Esc ends it, Esc in a Portal's page too
// (main says so: the page has the keys).
export function Canvas({ layout, onChange, connect, create }: { layout: Layout; onChange(layout: Layout): void; connect(source: string | null, target: string | null): void; create(tool: ToolKind, area: Area): void }) {
  const [tool, setTool] = useState<ToolKind | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const cancel = useCallback(() => setTool(null), [])
  useEffect(() => {
    const leave = (event: KeyboardEvent) => { if (event.key === 'Escape' && !(event.target instanceof Element && event.target.closest(OWNS_ESCAPE))) setActive(null) }
    window.addEventListener('keydown', leave)
    const portal = api.onPortalDeactivate(node => setActive(current => current === node.portalId ? null : current))
    return () => { window.removeEventListener('keydown', leave); portal() }
  }, [])
  const choose = (kind: ToolKind | null) => { setActive(null); setTool(kind) }
  return <ReactFlow nodes={layout.nodes.map(n => ({ ...n, type: n.type in nodeTypes ? n.type : 'unknown', selected: n.id === active, className: n.width && n.height ? 'sized' : undefined }))} edges={layout.edges.map(edge => ({ ...edge, type: 'capability', markerEnd: { type: MarkerType.ArrowClosed } }))} nodeTypes={nodeTypes} edgeTypes={edgeTypes} deleteKeyCode={null}
    panOnDrag={!tool} multiSelectionKeyCode={null} selectionKeyCode={null} onPaneClick={() => setActive(null)}
    onNodesChange={changes => {
      for (const change of changes) if (change.type === 'select') setActive(current => change.selected ? change.id : current === change.id ? null : current)
      const kept = changes.filter(change => change.type !== 'select')
      if (kept.length) onChange({ ...layout, nodes: applyNodeChanges(kept, layout.nodes) as CanvasNode[] })
    }}
    connectionMode={ConnectionMode.Loose} connectionRadius={40}
    onConnect={connection => connect(connection.source, connection.target)}
    onConnectEnd={(event, connection) => {
      // Dropped on a card but off its handles: the whole card is the target; the direction is plannedEdges' call.
      if (connection.isValid || !connection.fromNode) return
      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      const nodeId = document.elementFromPoint(point.clientX, point.clientY)?.closest('.react-flow__node')?.getAttribute('data-id')
      if (nodeId && nodeId !== connection.fromNode.id) connect(connection.fromNode.id, nodeId)
    }}>
    <Background gap={24} color="#2c3447"/><Controls/>
    <Panel position="top-left" className="component-panel"><ComponentMenu tool={tool} disabled={false} choose={choose}/></Panel>
    {tool && <DrawLayer tool={tool} onCancel={cancel} onDraw={area => { setTool(null); create(tool, area) }}/>}
  </ReactFlow>
}
