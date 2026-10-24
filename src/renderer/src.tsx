import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AutoResumeProgress, CanvasNode, Capability, EdgeStatus, Layout, PortalGrantConfirmation, Workspace } from '../../packages/protocol'
import { api } from './api'
import { normalizeTitle, renamedData, type CardMenuItem } from './card-title'
import { connectCards, linkTargets, reopenCard, removeCard, type Layouts } from './card-actions'
import { Context, type CardContext } from './cards/context'
import { Canvas } from './canvas/Canvas'
import { EdgeContext } from './canvas/CapabilityEdge'
import { CAPABILITY_LABELS, edgeLabel } from './edge-label'
import type { Area } from './canvas/DrawLayer'
import { CardOptions, type OptionsTarget } from './menus/CardOptions'
import { Toolbar } from './menus/Toolbar'
import { PortalGrant } from './menus/PortalGrant'
import { WorkspaceNav } from './workspaces/WorkspaceNav'
import { RemoveWorkspace, WorkspaceOptions } from './workspaces/WorkspaceOptions'
import { CommandPalette } from './menus/CommandPalette'
import { CredentialManager } from './menus/ComponentGrants'
import { ThemeEditor } from './menus/ThemeEditor'
import { Settings } from './menus/Settings'
import { setVisibleWorkspace } from './agent-count'
import { applyTheme, loadTheme } from './theme'
import '@xyflow/react/dist/style.css'
import '@xterm/xterm/css/xterm.css'
import './tokens.css'
import './style.css'

function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState('')
  useEffect(() => setVisibleWorkspace(active), [active])
  const [error, setError] = useState('')
  const saveQueue = useRef(Promise.resolve())
  useEffect(() => api.onFlush(() => saveQueue.current), [])
  const current = workspaces.find(w => w.id === active && !w.closed)
  // Only the workspace on screen is polled (A4): its grants and problems are re-read from the main process, since its
  // terminals may exit at any time. A hidden one keeps running and is read again when it comes back.
  const [edgeStatus, setEdgeStatus] = useState<Record<string, EdgeStatus>>({})
  const refreshEdges = useCallback(async () => { if (active) setEdgeStatus(await api.edgeStatus(active).catch(() => ({}))) }, [active])
  useEffect(() => { setEdgeStatus({}); void refreshEdges(); const timer = setInterval(() => void refreshEdges(), 3000); return () => clearInterval(timer) }, [refreshEdges])
  // Workspaces as of the latest change, also between renders: async actions read and write through it (card-actions).
  const workspacesRef = useRef(workspaces); workspacesRef.current = workspaces
  const replaceWorkspaces = (change: (rows: Workspace[]) => Workspace[]) => { workspacesRef.current = change(workspacesRef.current); setWorkspaces(change) }
  // The boot's auto-resume (§6.5 §5): each card's last state, by workspace and node, from the events (subscribed first)
  // and each workspace's snapshot, merged by operation and seq. A card main reopened has a new session: the card takes
  // it from main's layout (main owns it), never from a save of its own.
  const [resumes, setResumes] = useState<Record<string, AutoResumeProgress>>({})
  const merge = (progress: AutoResumeProgress) => setResumes(rows => {
    const key = `${progress.workspaceId}/${progress.nodeId}`, known = rows[key]
    return known && known.operationId === progress.operationId && known.seq >= progress.seq ? rows : { ...rows, [key]: progress }
  })
  const adopt = async ({ workspaceId, nodeId, cardId }: AutoResumeProgress) => {
    const local = workspacesRef.current.find(w => w.id === workspaceId)?.layout.nodes.find(node => node.id === nodeId)
    if (!cardId || !local || local.data.sessionId === cardId) return
    const saved = (await api.workspaces()).find(w => w.id === workspaceId)?.layout.nodes.find(node => node.id === nodeId)
    if (saved?.data.sessionId !== cardId) return
    replaceWorkspaces(rows => rows.map(w => w.id !== workspaceId ? w : { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, program: saved.data.program, sessionId: cardId } } : node) } }))
  }
  // Dev only: whether this run may collect a delivery fixture (the card's Dev menu).
  const [capture, setCapture] = useState(false)
  useEffect(() => { void api.captureAvailable().then(setCapture, () => {}) }, [])
  // Live terminals by workspace (A4): the sidebar marks the hidden projects still running something. Sent by main when a
  // terminal starts or ends; no polling.
  const [live, setLive] = useState<Record<string, number>>({})
  useEffect(() => { const unsubscribe = api.onLiveTerminals(setLive); void api.liveTerminals().then(setLive, () => {}); return unsubscribe }, [])
  const follow = (progress: AutoResumeProgress) => { merge(progress); void adopt(progress).catch(() => {}) }
  useEffect(() => {
    const unsubscribe = api.onAutoResume(follow)
    void api.workspaces().then(async rows => {
      workspacesRef.current = rows; setWorkspaces(rows); setActive(rows.find(w => !w.closed)?.id ?? '')
      for (const workspace of rows) if (!workspace.closed) for (const progress of (await api.autoResumeState(workspace.id)).items) follow(progress)
    }).catch(error => setError(String(error)))
    return unsubscribe
  }, [])
  const updateIn = (workspaceId: string, layout: Layout) => {
    replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout } : w))
    saveQueue.current = saveQueue.current.catch(() => {}).then(() => api.saveLayout(workspaceId, layout)).catch(error => setError(String(error)))
  }
  const layouts: Layouts = { get: workspaceId => workspacesRef.current.find(w => w.id === workspaceId)?.layout, set: updateIn, settled: () => saveQueue.current }
  // Shown only over its own workspace: switching while a card is created leaves its modal there.
  const [options, setOptions] = useState<OptionsTarget | null>(null)
  // Dirigir o Portal (§6.3, B3.3b): the proof (the origin's agent and generation, the Portal's instance and generation,
  // from main's edge status) is frozen BEFORE the dialog and sent with Permitir; main refuses it if either changed since.
  // Never granted without the dialog: not on connecting, not on a new agent in the card, not on Reabrir.
  const [portalGrant, setPortalGrant] = useState<{ workspaceId: string; origin: string; portal: string; answer(allowed: boolean): void } | null>(null)
  const confirmPortal = async (workspaceId: string, edgeId: string): Promise<Capability[] | null> => {
    const status = (await api.edgeStatus(workspaceId))[edgeId]
    if (!status?.portal) throw new Error(status?.problem ?? 'portal_not_ready')
    const proof: PortalGrantConfirmation = { portalConfirmed: true, originId: status.portal.originId, originGeneration: status.portal.originGeneration, binding: { ...status.portal.binding } }
    const layout = layouts.get(workspaceId), edge = layout?.edges.find(each => each.id === edgeId)
    const title = (nodeId?: string) => String(layout?.nodes.find(node => node.id === nodeId)?.data.title ?? '')
    const allowed = await new Promise<boolean>(answer => setPortalGrant({ workspaceId, origin: title(edge?.source), portal: title(edge?.target), answer }))
    setPortalGrant(null)
    return allowed ? api.authorizeEdge(workspaceId, edgeId, ['portal'], proof) : null
  }
  const portalRefusal = (error: unknown) => {
    const message = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    if (/\bagent_changed$/.test(message)) return 'O agente do terminal mudou desde a confirmação: confirme de novo no rótulo da conexão.'
    if (/\bportal_generation_changed$/.test(message)) return 'O Portal mudou (outra página ou reaberto) desde a confirmação: confirme de novo no rótulo da conexão.'
    if (/\bportal_not_ready$/.test(message)) return 'O Portal ainda não está aberto: abra o card e confirme no rótulo da conexão.'
    return message
  }
  // Every canvas stays mounted while its workspace is open (A4): switching shows another one, its terminals and their
  // screens untouched. Each one's actions are bound to its own workspace.
  const scoped = (workspaceId: string) => {
    const refresh = () => workspaceId === active ? refreshEdges() : Promise.resolve()
    const edges = {
      status: workspaceId === active ? edgeStatus : {},
      // Dirigir o Portal goes through the identity dialog (confirmPortal); Cancelar there changes nothing.
      async authorize(edgeId: string, selection: Capability[]) {
        await saveQueue.current
        try {
          const granted = selection.includes('portal') ? await confirmPortal(workspaceId, edgeId) : await api.authorizeEdge(workspaceId, edgeId, selection)
          const layout = layouts.get(workspaceId)
          if (granted && layout) updateIn(workspaceId, { ...layout, edges: layout.edges.map(edge => edge.id === edgeId ? { ...edge, data: { capabilities: granted } } : edge) })
        } catch (error) { setError(portalRefusal(error)) }
        await saveQueue.current; await refresh()
      },
      async remove(edgeId: string) {
        await saveQueue.current
        // Revocation fails only for edges that never could hold grants (or a duplicate of a granted pair).
        await api.revokeEdge(workspaceId, edgeId).catch(() => {})
        const layout = layouts.get(workspaceId)
        if (layout) updateIn(workspaceId, { ...layout, edges: layout.edges.filter(edge => edge.id !== edgeId) })
        await saveQueue.current; await refresh()
      }
    }
    const connect = (source: string | null, target: string | null) => {
      if (!source || !target) return
      // An edge to a Portal is granted only from its dialog, right after it is created (menu and drag alike).
      void connectCards(api, layouts, workspaceId, source, target)
        .then(async portal => { for (const edgeId of portal) await edges.authorize(edgeId, ['portal']) }, error => setError(error instanceof Error ? error.message : String(error))).then(refresh)
    }
    const rename = (nodeId: string, input: string) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const result = normalizeTitle(input, layout.nodes.filter(node => node.id !== nodeId).map(node => String(node.data.title)))
      if ('error' in result) return setError(result.error)
      if (result.warning) setError(result.warning)
      updateIn(workspaceId, { ...layout, nodes: layout.nodes.map(node => node.id === nodeId ? { ...node, data: renamedData(node.type, node.data, result.title) as CanvasNode['data'] } : node) })
    }
    const links = (nodeId: string): CardMenuItem[] => {
      const layout = layouts.get(workspaceId)
      return layout ? linkTargets(layout, nodeId).map(target => ({ label: target.title, hint: target.hint, disabled: Boolean(target.hint), onSelect: () => connect(nodeId, target.id) })) : []
    }
    // The grid draws no edges (B1): the card's menu lists its connections, each with its permissions (applied as on the
    // edge's label) and Remover conexão.
    const connections = (nodeId: string): CardMenuItem[] => {
      const layout = layouts.get(workspaceId)
      if (!layout) return []
      const title = (id: string) => String(layout.nodes.find(node => node.id === id)?.data.title ?? '')
      return layout.edges.filter(edge => edge.source === nodeId || edge.target === nodeId).map(edge => {
        const status = edges.status[edge.id], label = edgeLabel(status, edge.data?.capabilities ?? []), granted = label.granted ? status!.granted : []
        const toggle = (capability: Capability) => granted.includes(capability) ? granted.filter(item => item !== capability) : [...granted, capability]
        return { label: edge.source === nodeId ? `→ ${title(edge.target)}` : `← ${title(edge.source)}`, hint: label.text, children: () => [
          ...(status?.allowed ?? []).map(capability => ({ label: `${granted.includes(capability) ? '☑' : '☐'} ${CAPABILITY_LABELS[capability]}`, onSelect: () => void edges.authorize(edge.id, toggle(capability)) })),
          { label: 'Remover conexão', onSelect: () => void edges.remove(edge.id) }
        ] }
      })
    }
    // A drawn area (A1a) places and sizes the card, and its options open next. A Terminal is created by main from its
    // options instead (CardOptions, A1c): the canvas's component menu is the only way to create one.
    const addNote = (area: Area) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'note', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: 'Nota', content: '', revision: 0 } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      setOptions({ workspaceId, nodeId: node.id })
    }
    // A Portal (§6.3) is drawn like a note; its page is chosen in its own URL bar.
    const addPortal = (area: Area) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'portal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: 'Portal' } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    }
    // A custom component (§6.4) is drawn the same way, named after its manifest; its package gives it its page.
    const addComponent = async (componentId: string, area: Area) => {
      const name = (await api.componentsList().catch(() => [])).find(item => item.id === componentId)?.name ?? componentId
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'component', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: name, componentId } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    }
    // Duplicar (§6): a new card of the same kind beside it. A Terminal is created by main from the same options (its
    // agent's conversation is not carried); a note takes the name, color and text; a Portal its name only (the URL is
    // main's, chosen again in its bar); a component its package.
    const duplicate = async (nodeId: string) => {
      const layout = layouts.get(workspaceId), node = layout?.nodes.find(item => item.id === nodeId)
      if (!layout || !node) return
      const measured = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${nodeId}"]`)
      const width = node.width ?? measured?.offsetWidth ?? 420, height = node.height ?? measured?.offsetHeight ?? 250
      const area = { x: node.position.x + width + 24, y: node.position.y, width, height }
      const named = normalizeTitle(`${String(node.data.title)} (cópia)`.slice(0, 80), layout.nodes.map(other => String(other.data.title)))
      const title = 'title' in named ? named.title : String(node.data.title)
      if (node.type === 'terminal') {
        const data = node.data as Record<string, unknown>
        await layouts.settled()
        const options = { title, preset: typeof data.preset === 'string' ? data.preset : 'shell', startup: typeof data.startup === 'string' ? data.startup : '', autoResume: data.autoResume === true, ...(typeof data.cwd === 'string' && data.cwd ? { cwd: data.cwd } : {}) }
        const created = await api.createTerminal(workspaceId, options, area)
        const current = layouts.get(workspaceId)
        if (current) layouts.set(workspaceId, { ...current, nodes: [...current.nodes, { id: created.nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width, height, data: { ...options, program: 'pwsh', sessionId: created.sessionId } }] })
        return
      }
      const data = node.type === 'note' ? { title, content: node.data.content ?? '', revision: 0, ...(node.data.color ? { color: node.data.color } : {}) }
        : node.type === 'component' ? { title, componentId: node.data.componentId } : { title }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, { id: crypto.randomUUID(), type: node.type, schemaVersion: 1, position: { x: area.x, y: area.y }, width, height, data } as CanvasNode] })
    }
    const context: CardContext = {
      duplicate: nodeId => duplicate(nodeId).catch(error => setError(String(error))),
      workspace: workspaceId, visible: workspaceId === active, error: setError, rename, links, capture, settled: () => saveQueue.current,
      grid: layouts.get(workspaceId)?.view?.mode === 'grid', connections,
      async reopen(nodeId, resume) {
        await reopenCard(api, layouts, workspaceId, nodeId, resume).then(message => { if (message) setError(message) }, error => setError(String(error)))
        await saveQueue.current; await refresh()
      },
      async remove(nodeId) { await removeCard(api, layouts, workspaceId, nodeId); await saveQueue.current; await refresh() },
      noteSaved: (id, content, revision) => replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, content, revision } } : n) } } : w)),
      options: nodeId => setOptions({ workspaceId, nodeId }),
      autoResume: nodeId => resumes[`${workspaceId}/${nodeId}`],
      cancelAutoResume: nodeId => api.cancelAutoResume(workspaceId, nodeId).then(() => {}, error => setError(String(error)))
    }
    const create = (tool: string, area: Area) => {
      if (tool.startsWith('component:')) return void addComponent(tool.slice('component:'.length), area)
      return tool === 'note' ? addNote(area) : tool === 'portal' ? addPortal(area) : setOptions({ workspaceId, area })
    }
    return { context, edges, connect, create }
  }
  // A4: the folder's project (a closed one opens again), its modal, Fechar (it leaves the sidebar, nothing is deleted),
  // the closed ones opened again or removed.
  const show = (workspace: Workspace) => { replaceWorkspaces(rows => rows.some(w => w.id === workspace.id) ? rows.map(w => w.id === workspace.id ? workspace : w) : [...rows, workspace]); setActive(workspace.id) }
  const createWorkspace = () => void api.createWorkspace().then(workspace => { if (workspace) show(workspace) }).catch(error => setError(String(error)))
  const [workspaceModal, setWorkspaceModal] = useState<{ kind: 'options' | 'remove'; id: string } | null>(null)
  const modalWorkspace = workspaces.find(w => w.id === workspaceModal?.id)
  const closed = (workspaceId: string) => {
    replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, closed: true } : w))
    if (active === workspaceId) setActive(workspacesRef.current.find(w => !w.closed)?.id ?? '')
  }
  const reopenWorkspace = (workspaceId: string) => void api.reopenWorkspace(workspaceId).then(show, error => setError(String(error)))
  const removed = (workspaceId: string) => replaceWorkspaces(rows => rows.filter(w => w.id !== workspaceId))
  const open = workspaces.filter(w => !w.closed)
  const [credentials, setCredentials] = useState(false), [themeEditor, setThemeEditor] = useState(false), [settings, setSettings] = useState(false)
  // The sidebar's collapsed state is the user's, kept in this renderer's localStorage.
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('stcore.sidebar') === 'collapsed' } catch { return false } })
  const toggleSidebar = () => setCollapsed(value => { try { localStorage.setItem('stcore.sidebar', value ? 'open' : 'collapsed') } catch { /* kept for this run */ } return !value })
  return <div className="app">{!collapsed && <WorkspaceNav workspaces={workspaces} active={active} live={live} onSelect={setActive} onCreate={createWorkspace} onReopen={reopenWorkspace} onRemove={id => setWorkspaceModal({ kind: 'remove', id })}
      onRename={id => setWorkspaceModal({ kind: 'options', id })} onSettings={() => setSettings(true)}/>}
    <main><Toolbar collapsed={collapsed} onSidebar={toggleSidebar} workspace={current?.id} name={current?.name} cwd={current?.cwd} onOptions={current ? () => setWorkspaceModal({ kind: 'options', id: current.id }) : undefined}/>
    {error && <div role="alert" className="error">{error}<button onClick={() => setError('')}>Fechar</button></div>}
    {open.length ? open.map(workspace => {
      const { context, edges, connect, create } = scoped(workspace.id)
      return <div key={workspace.id} className="workspace-canvas" hidden={workspace.id !== active}>
        <Context.Provider value={context}>
          <EdgeContext.Provider value={edges}><Canvas layout={workspace.layout} onChange={layout => updateIn(workspace.id, layout)} connect={connect} create={create}/></EdgeContext.Provider>
          {portalGrant?.workspaceId === workspace.id && workspace.id === active && <PortalGrant origin={portalGrant.origin} portal={portalGrant.portal} onAnswer={portalGrant.answer}/>}
          {options?.workspaceId === workspace.id && workspace.id === active && <CardOptions target={options} workspaceCwd={workspace.cwd} layouts={layouts} warn={setError} onClose={() => setOptions(null)}/>}
          <div className="canvas-hint">Conectar concede as permissões do par; ajuste ou revogue no rótulo da conexão</div>
        </Context.Provider>
      </div>
    }) : <div className="empty"><h2>Um canvas para cada projeto</h2><p>Abra uma pasta e adicione terminais ou notas.</p></div>}
    {workspaceModal?.kind === 'options' && modalWorkspace && <WorkspaceOptions workspace={modalWorkspace} live={live[modalWorkspace.id] ?? 0} onSaved={show} onClosed={() => closed(modalWorkspace.id)} onClose={() => setWorkspaceModal(null)}/>}
    {workspaceModal?.kind === 'remove' && modalWorkspace && <RemoveWorkspace workspace={modalWorkspace} onRemoved={() => removed(modalWorkspace.id)} onClose={() => setWorkspaceModal(null)}/>}
    <CommandPalette workspaces={open} onSelect={setActive} onCreate={createWorkspace} onCredentials={() => setCredentials(true)} onThemeEditor={() => setThemeEditor(true)} onSettings={() => setSettings(true)}/>
    {themeEditor && <ThemeEditor onClose={() => setThemeEditor(false)}/>}
    {settings && <Settings workspace={current} onClose={() => setSettings(false)} onThemeEditor={() => { setSettings(false); setThemeEditor(true) }} onCredentials={() => { setSettings(false); setCredentials(true) }}/>}
    {credentials && <div className="nokey nodrag nowheel"><CredentialManager back="Fechar" onBack={() => setCredentials(false)}/></div>}
  </main></div>
}
applyTheme(loadTheme(), false)
createRoot(document.getElementById('root')!).render(<App/> )
