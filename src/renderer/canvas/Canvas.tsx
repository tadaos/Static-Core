import { useCallback, useState } from 'react'
import { ReactFlow, Background, Controls, ConnectionMode, Panel, applyNodeChanges, MarkerType, type NodeProps } from '@xyflow/react'
import type { CanvasNode, Layout } from '../../../packages/protocol'
import { Ports } from '../cards/context'
import { ComponentMenu } from '../menus/ComponentMenu'
import { DrawLayer, type Area, type ToolKind } from './DrawLayer'
import { NoteNode } from '../cards/NoteCard'
import { TerminalNode } from '../cards/TerminalCard'
import { CapabilityEdge } from './CapabilityEdge'

function UnknownNode({ data }: NodeProps) { return <article className="card"><header>{String(data.title)}</header><p>Módulo indisponível. Configuração preservada.</p><Ports/></article> }
// Internal registry only; no external plugin execution.
const nodeTypes = { terminal: TerminalNode, note: NoteNode, unknown: UnknownNode }
const edgeTypes = { capability: CapabilityEdge }

// The infinite canvas of one workspace: its cards and their connections. Remounted per workspace (key), which also
// leaves the tool mode. A card with a drawn area fills it ('sized').
export function Canvas({ layout, onChange, connect, create, disabled }: { layout: Layout; onChange(layout: Layout): void; connect(source: string | null, target: string | null): void; create(tool: ToolKind, area: Area): void; disabled: boolean }) {
  const [tool, setTool] = useState<ToolKind | null>(null)
  const cancel = useCallback(() => setTool(null), [])
  return <ReactFlow nodes={layout.nodes.map(n => ({ ...n, type: n.type in nodeTypes ? n.type : 'unknown', className: n.width && n.height ? 'sized' : undefined }))} edges={layout.edges.map(edge => ({ ...edge, type: 'capability', markerEnd: { type: MarkerType.ArrowClosed } }))} nodeTypes={nodeTypes} edgeTypes={edgeTypes} deleteKeyCode={null}
    panOnDrag={!tool}
    onNodesChange={changes => onChange({ ...layout, nodes: applyNodeChanges(changes, layout.nodes) as CanvasNode[] })}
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
    <Panel position="top-left" className="component-panel"><ComponentMenu tool={tool} disabled={disabled} choose={setTool}/></Panel>
    {tool && <DrawLayer tool={tool} onCancel={cancel} onDraw={area => { setTool(null); create(tool, area) }}/>}
  </ReactFlow>
}
