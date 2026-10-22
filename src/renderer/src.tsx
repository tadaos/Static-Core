import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { CanvasNode, Capability, EdgeStatus, Layout, Workspace } from '../../packages/protocol'
import { api } from './api'
import { normalizeTitle, renamedData, type CardMenuItem } from './card-title'
import { connectCards, linkTargets, reopenCard, removeCard, type Layouts } from './card-actions'
import { prefillAgent, type Agent } from './agent-chips'
import { Context } from './cards/context'
import { Canvas } from './canvas/Canvas'
import { EdgeContext } from './canvas/CapabilityEdge'
import type { Area } from './canvas/DrawLayer'
import { CardOptions, type OptionsTarget } from './menus/CardOptions'
import { Toolbar } from './menus/Toolbar'
import { WorkspaceNav } from './workspaces/WorkspaceNav'
import '@xyflow/react/dist/style.css'
import '@xterm/xterm/css/xterm.css'
import './style.css'

function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saveQueue = useRef(Promise.resolve())
  useEffect(() => api.onFlush(() => saveQueue.current), [])
  const current = workspaces.find(w => w.id === active)
  const [edgeStatus, setEdgeStatus] = useState<Record<string, EdgeStatus>>({})
  const refreshEdges = useCallback(async () => { if (active) setEdgeStatus(await api.edgeStatus(active).catch(() => ({}))) }, [active])
  // Terminals may exit at any time; grants and problems are re-read from the main process.
  useEffect(() => { void refreshEdges(); const timer = setInterval(() => void refreshEdges(), 3000); return () => clearInterval(timer) }, [refreshEdges])
  useEffect(() => { void api.workspaces().then(rows => { setWorkspaces(rows); setActive(rows[0]?.id ?? '') }).catch(error => setError(String(error))) }, [])
  // Workspaces as of the latest change, also between renders: async actions read and write through it (card-actions).
  const workspacesRef = useRef(workspaces); workspacesRef.current = workspaces
  const updateIn = (workspaceId: string, layout: Layout) => {
    workspacesRef.current = workspacesRef.current.map(w => w.id === workspaceId ? { ...w, layout } : w)
    setWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout } : w))
    saveQueue.current = saveQueue.current.catch(() => {}).then(() => api.saveLayout(workspaceId, layout)).catch(error => setError(String(error)))
  }
  const update = (layout: Layout) => updateIn(active, layout)
  const layouts: Layouts = { get: workspaceId => workspacesRef.current.find(w => w.id === workspaceId)?.layout, set: updateIn, settled: () => saveQueue.current }
  const edgeActions = {
    status: edgeStatus,
    async authorize(edgeId: string, selection: Capability[]) {
      const workspaceId = active
      await saveQueue.current
      try {
        const granted = await api.authorizeEdge(workspaceId, edgeId, selection)
        const layout = layouts.get(workspaceId)
        if (layout) updateIn(workspaceId, { ...layout, edges: layout.edges.map(edge => edge.id === edgeId ? { ...edge, data: { capabilities: granted } } : edge) })
      } catch (error) { setError(String(error)) }
      await saveQueue.current; await refreshEdges()
    },
    async remove(edgeId: string) {
      const workspaceId = active
      await saveQueue.current
      // Revocation fails only for edges that never could hold grants (or a duplicate of a granted pair).
      await api.revokeEdge(workspaceId, edgeId).catch(() => {})
      const layout = layouts.get(workspaceId)
      if (layout) updateIn(workspaceId, { ...layout, edges: layout.edges.filter(edge => edge.id !== edgeId) })
      await saveQueue.current; await refreshEdges()
    }
  }
  const connect = (source: string | null, target: string | null) => {
    if (!current || !source || !target) return
    void connectCards(api, layouts, active, source, target).catch(error => setError(error instanceof Error ? error.message : String(error))).then(refreshEdges)
  }
  const rename = (nodeId: string, input: string) => {
    const layout = layouts.get(active)
    if (!layout) return
    const result = normalizeTitle(input, layout.nodes.filter(node => node.id !== nodeId).map(node => String(node.data.title)))
    if ('error' in result) return setError(result.error)
    if (result.warning) setError(result.warning)
    update({ ...layout, nodes: layout.nodes.map(node => node.id === nodeId ? { ...node, data: renamedData(node.type, node.data, result.title) as CanvasNode['data'] } : node) })
  }
  const reopen = async (nodeId: string, resume: boolean) => {
    await reopenCard(api, layouts, active, nodeId, resume).then(message => { if (message) setError(message) }, error => setError(String(error)))
    await saveQueue.current; await refreshEdges()
  }
  const links = (nodeId: string): CardMenuItem[] => {
    const layout = layouts.get(active)
    return layout ? linkTargets(layout, nodeId).map(target => ({ label: target.title, hint: target.hint, disabled: Boolean(target.hint), onSelect: () => connect(nodeId, target.id) })) : []
  }
  const remove = async (nodeId: string) => {
    await removeCard(api, layouts, active, nodeId)
    await saveQueue.current; await refreshEdges()
  }
  // A shell card is a "Terminal" (L4.4); with an agent chosen, its command is pre-typed once the prompt is idle. An
  // agent typed in it gets the project's role (`stcore role set`). A drawn area (A1a) places and sizes the card, and its
  // options open next; a drawn Terminal is created from its options instead (CardOptions, A1c).
  const add = async (type: 'note' | 'pwsh', agent?: Agent, area?: Area) => {
    if (!current || busy) return
    setBusy(true)
    try {
      const workspaceId = active
      const session = type === 'note' ? null : await api.launch({ workspaceId, program: type })
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const place = area ? { position: { x: area.x, y: area.y }, width: area.width, height: area.height } : { position: { x: 70 + layout.nodes.length * 40, y: 70 + layout.nodes.length * 50 } }
      const node: CanvasNode = { id: crypto.randomUUID(), type: type === 'note' ? 'note' : 'terminal', schemaVersion: 1, ...place, data: { title: type === 'note' ? 'Nota' : 'Terminal', ...(session ? { program: type, sessionId: session.id } : { content: '', revision: 0 }) } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      if (session && agent) void prefillAgent(api, session.id, agent).then(message => { if (message) setError(message) }, error => setError(String(error)))
      if (area) setOptions({ workspaceId, nodeId: node.id })
    } catch (error) { setError(String(error)) } finally { setBusy(false) }
  }
  // Shown only over its own workspace: switching while a card is created leaves its modal there.
  const [options, setOptions] = useState<OptionsTarget | null>(null)
  const createWorkspace = () => void api.createWorkspace().then(workspace => { if (workspace) { setWorkspaces(rows => [...rows, workspace]); setActive(workspace.id) } }).catch(error => setError(String(error)))
  const noteSaved = (id: string, content: string, revision: number) => setWorkspaces(rows => rows.map(w => w.id === active ? { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, content, revision } } : n) } } : w))
  return <div className="app"><WorkspaceNav workspaces={workspaces} active={active} onSelect={setActive} onCreate={createWorkspace}/>
    <main><Toolbar cwd={current?.cwd} disabled={!current || busy} add={(type, agent) => void add(type, agent)}/>
    {error && <div role="alert" className="error">{error}<button onClick={() => setError('')}>Fechar</button></div>}
    {current ? <Context.Provider value={{ workspace: active, error: setError, rename, reopen, remove, links, noteSaved }}>
      <EdgeContext.Provider value={edgeActions}><Canvas key={active} layout={current.layout} onChange={update} connect={connect} disabled={busy} create={(tool, area) => tool === 'note' ? void add('note', undefined, area) : setOptions({ workspaceId: active, area })}/></EdgeContext.Provider>
      {options?.workspaceId === active && <CardOptions target={options} workspaceCwd={current.cwd} layouts={layouts} warn={setError} onClose={() => setOptions(null)}/>}
      <div className="canvas-hint">Conectar concede as permissões do par; ajuste ou revogue no rótulo da conexão</div>
    </Context.Provider> : <div className="empty"><h2>Um canvas para cada projeto</h2><p>Abra uma pasta e adicione terminais ou notas.</p></div>}
  </main></div>
}
createRoot(document.getElementById('root')!).render(<App/> )
