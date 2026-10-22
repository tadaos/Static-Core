import React, { useCallback, useEffect, useRef, useState, createContext, useContext } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlow, Background, Controls, Handle, Position, ConnectionMode, useConnection, applyNodeChanges, BaseEdge, EdgeLabelRenderer, getBezierPath, MarkerType, type EdgeProps, type NodeProps } from '@xyflow/react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { CanvasNode, Capability, DesktopApi, EdgeStatus, Layout, QueueAgent, QueueSnapshot, Snapshot, TerminalEvent, Workspace, RoleInfo } from '../../packages/protocol'
import { forwardHumanInput } from './human-input'
import { AGENT_CHANGED, DeliveryBadge, QueuePanel, agentChanged, agentLabel, type QueueState } from './queue'
import { CardMenu, CardTitle, normalizeTitle, renamedData, type CardMenuItem } from './card-title'
import { connectCards, linkTargets, reopenCard, removeCard, type Layouts } from './card-actions'
import { AGENTS, AgentChips, prefillAgent, type Agent } from './agent-chips'
import { CAPABILITY_LABELS, edgeLabel } from './edge-label'
import '@xyflow/react/dist/style.css'
import '@xterm/xterm/css/xterm.css'
import './style.css'
declare global { interface Window { stcore: DesktopApi } }
const api = window.stcore
type CardContext = { workspace: string; noteSaved: (id: string, text: string, revision: number) => void; rename: (id: string, title: string) => void; reopen: (id: string, resume: boolean) => Promise<void>; remove: (id: string) => Promise<void>; error: (message: string) => void; links: (id: string) => CardMenuItem[] }
const Context = createContext<CardContext>({ workspace: '', noteSaved() {}, rename() {}, async reopen() {}, async remove() {}, error() {}, links: () => [] })
// Shared by every card: rename, and "Ligar a…" (L4.3), which connects without dragging between handles.
const cardMenu = (context: CardContext, id: string, rename: (editing: boolean) => void): CardMenuItem[] =>
  [{ label: 'Renomear', onSelect: () => rename(true) }, { label: 'Ligar a…', children: () => context.links(id) }]
// While a connection is being dragged, every other card is a drop target, not only its small handles (onConnectEnd).
const useDropTarget = (id: string) => useConnection(connection => connection.inProgress && connection.fromNode.id !== id)

function Ports() { return <><Handle type="target" position={Position.Left}/><Handle type="source" position={Position.Right}/></> }
function Note({ id, data }: NodeProps) {
  const context = useContext(Context)
  const [text, setText] = useState(String(data.content ?? ''))
  const [revision, setRevision] = useState(Number(data.revision ?? 0))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const dropTarget = useDropTarget(id)
  return <article className={`card note${dropTarget ? ' drop-target' : ''}`}><header><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/> <small>r{revision}</small>{confirmRemove
    ? <><button className="nodrag" onClick={() => void context.remove(id)}>Confirmar remoção</button><button className="nodrag" onClick={() => setConfirmRemove(false)}>Manter</button></>
    : <button className="nodrag" onClick={() => setConfirmRemove(true)}>Remover</button>}<CardMenu items={cardMenu(context, id, setRenaming)}/></header><Ports/>
    <textarea className="nodrag nowheel" value={text} onChange={e => setText(e.target.value)} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"/>
    <footer><button className="nodrag" disabled={saving} onClick={async () => { setSaving(true); try { const result = await api.saveNote(context.workspace, id, text, revision); setRevision(result.revision); context.noteSaved(id, text, result.revision); setMessage('Salva'); setConflict(false) } catch (error) { setMessage(String(error)); setConflict(true) } finally { setSaving(false) } }}>Salvar</button><small>{message}</small>{conflict && <button className="nodrag" onClick={async () => { try { const rows = await api.workspaces(); const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(n => n.id === id); if (saved) { setRevision(Number(saved.data.revision ?? 0)); setMessage(`Salva no servidor: ${String(saved.data.content ?? '')}. Seu rascunho foi preservado; revise antes de salvar.`) } } catch (error) { setMessage(String(error)) } }}>Ler revisão atual</button>}</footer>
  </article>
}
// The card's agent, Fila and delivery state (L4.4 F3), polled while the card is live: one snapshot drives the chips or
// the agent badge, the Fila and the delivery badge. A reply that lands after a newer request was made is dropped.
function useCardQueue(cardId: string, live: boolean) {
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null)
  const [error, setError] = useState('')
  const latest = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++latest.current
    try { const next = await api.queue(cardId); if (request === latest.current) { setSnapshot(next); setError('') } }
    catch (error) { if (request === latest.current) setError(String(error)) }
  }, [cardId])
  useEffect(() => {
    setSnapshot(null); setError('')
    if (!live) return
    void refresh(); const timer = setInterval(() => void refresh(), 2000)
    return () => { clearInterval(timer); latest.current++ }
  }, [refresh, live])
  return { snapshot, error, refresh }
}
// Keyed by the agent, so another agent in the card starts with a clean panel. The actions name the agent shown; once
// another one holds the card they are refused (agent_changed) and the panel refreshes instead.
function QueueContainer({ cardId, agent, snapshot, error, refresh }: { cardId: string; agent: QueueAgent; snapshot: QueueSnapshot; error: string; refresh(): Promise<void> }) {
  const state: QueueState = { paused: snapshot.paused, requests: snapshot.requests, loading: false, ...(error ? { error } : {}), notice: snapshot.delivery.reason, trust: snapshot.delivery.trust, codexVersion: snapshot.delivery.codexVersion }
  const act = async (action: () => Promise<void>) => {
    try { await action() } catch (error) { await refresh(); throw agentChanged(error) ? new Error(AGENT_CHANGED) : error }
    await refresh()
  }
  return <QueuePanel sessionId={agent.invocationId} state={state} onRefresh={refresh}
    onPause={paused => act(() => api.pauseQueue(cardId, agent.invocationId, paused))}
    onCancel={requestId => act(() => api.cancelRequest(cardId, agent.invocationId, requestId))}
    onResolve={requestId => act(() => api.resolveRequest(cardId, agent.invocationId, requestId))}
    onTrust={trusted => act(() => api.trustClaude(cardId, agent.invocationId, trusted))}/>
}
function TerminalCard({ id, data }: NodeProps) {
  const [showQueue, setShowQueue] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const context = useContext(Context)
  const [state, setState] = useState('Conectando…')
  // Exited in this run or from an earlier run: the card offers Reabrir / Continuar conversa / Remover.
  const [ended, setEnded] = useState(false), [working, setWorking] = useState(false)
  const sessionId = String(data.sessionId)
  const xterm = useRef<Terminal | null>(null)
  useEffect(() => {
    setState('Conectando…'); setEnded(false)
    const terminal = new Terminal({ fontSize: 13, scrollback: 2000, theme: { background: '#10131a' } })
    xterm.current = terminal
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(container.current!)
    let disposed = false, attached = false, seq = 0, syncing = false
    let buffer: TerminalEvent[] = []
    let work = Promise.resolve()
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve))
    const consume = (event: TerminalEvent) => {
      if ('exited' in event) { setState(`Encerrado (${event.exitCode})`); setEnded(true); return }
      if (event.seq <= seq) return
      if (event.seq !== seq + 1) { buffer.push(event); void attach(); return }
      seq = event.seq; work = work.then(() => { if (!disposed) return write(event.data) })
    }
    const attach = async () => {
      if (syncing || disposed) return
      syncing = true; attached = false
      try {
        const snapshot: Snapshot = await api.snapshot(sessionId)
        if (disposed) return
        await work
        terminal.reset(); terminal.resize(snapshot.cols, snapshot.rows); await write(snapshot.data); seq = snapshot.seq
        attached = true; setState(snapshot.exited ? 'Encerrado' : 'Ativo'); setEnded(snapshot.exited)
        const pending = buffer; buffer = []; syncing = false
        for (const event of pending) consume(event)
        resize()
      } catch { setState('Sessão de uma execução anterior'); setEnded(true) } finally { syncing = false }
    }
    const unsubscribe = api.onTerminal(event => { if (event.sessionId === sessionId) { if (!attached) buffer.push(event); else consume(event) } })
    let resizeTimer: ReturnType<typeof setTimeout>
    const resize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (disposed || !attached) return; fit.fit(); void api.resize(sessionId, terminal.cols, terminal.rows).catch(error => context.error(String(error))) }, 100) }
    const observer = new ResizeObserver(resize); observer.observe(container.current!)
    let input = { dispose() {} }
    try { input = forwardHumanInput(terminal, text => { void api.input(sessionId, text).catch(error => context.error(String(error))) }) }
    catch (error) { context.error(String(error)) }
    void attach()
    return () => { disposed = true; xterm.current = null; clearTimeout(resizeTimer); observer.disconnect(); input.dispose(); unsubscribe(); terminal.dispose() }
  }, [sessionId])
  const role = data.role as RoleInfo | undefined
  // Cards from before titles were editable carry the program only in the title.
  const program = String(data.program ?? data.title)
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action() } finally { setWorking(false) } }
  const [renaming, setRenaming] = useState(false)
  // The agent holding the card (an invocation typed in its shell, or a legacy agent card): badge, Fila and delivery
  // badge follow it; without one, a shell shows the chips. No agent is a shell's normal state, not an error.
  const queue = useCardQueue(sessionId, !ended)
  const agent = queue.snapshot?.agent ?? null
  // "Continuar conversa" needs a conversation main saved for the card (data.agent of a Terminal, data.providerId of a
  // legacy agent card); it is main's data, read from the saved layout once the card ended.
  const [resumable, setResumable] = useState(false)
  useEffect(() => {
    setResumable(false)
    if (!ended) return
    let cancelled = false
    void api.workspaces().then(rows => {
      const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(node => node.id === id)?.data
      if (!cancelled) setResumable(program === 'pwsh' ? Boolean(saved?.agent) : typeof saved?.providerId === 'string')
    }).catch(() => {})
    return () => { cancelled = true }
  }, [ended, id, context.workspace, program])
  const dropTarget = useDropTarget(id)
  // The xterm takes the focus first: the user's next keys follow the pre-typed text, and a key before it lands cancels it.
  const [hint, setHint] = useState('')
  const pick = (choice: Agent) => { setHint(''); xterm.current?.focus(); void prefillAgent(api, sessionId, choice).then(message => setHint(message ?? ''), error => context.error(String(error))) }
  return <article className={`card terminal${dropTarget ? ' drop-target' : ''}`}><header><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/>{role && <small title={`${role.path}\nSHA256 ${role.hash}\nRole congelada no início desta sessão`}>{role.name} · {role.hash.slice(0, 8)}</small>}<small>{state}</small>{ended
    ? <><button className="nodrag" disabled={working} onClick={() => void act(() => context.reopen(id, false))}>Reabrir</button>{resumable && <button className="nodrag" disabled={working} title="Abre um Terminal com o comando de retomar a conversa anterior já digitado, sem Enter" onClick={() => void act(() => context.reopen(id, true))}>Continuar conversa</button>}<button className="nodrag" disabled={working} onClick={() => void act(() => context.remove(id))}>Remover</button></>
    : <>{!agent && program === 'pwsh' && <AgentChips onPick={pick}/>}{agent && <small className="agent-badge" title={`Agente ativo neste terminal\nInvocação ${agent.invocationId}`}>{agentLabel(agent)}</small>}{agent && <button className="nodrag" aria-expanded={showQueue} onClick={() => setShowQueue(open => !open)}>Fila</button>}<button className="nodrag" onClick={() => void api.stop(sessionId).catch(error => context.error(String(error)))}>Encerrar</button></>}<CardMenu items={cardMenu(context, id, setRenaming)}/></header>{hint && !ended && !agent && <p className="card-hint" role="status">{hint}</p>}{agent && !ended && <DeliveryBadge delivery={queue.snapshot!.delivery} onTrust={async trusted => { await api.trustClaude(sessionId, agent.invocationId, trusted).catch(error => context.error(agentChanged(error) ? AGENT_CHANGED : String(error))); await queue.refresh() }}/>}<Ports/><div className="terminal-body nodrag nowheel" ref={container}/>{showQueue && !ended && agent && <QueueContainer key={agent.invocationId} cardId={sessionId} agent={agent} snapshot={queue.snapshot!} error={queue.error} refresh={queue.refresh}/>}</article>
}
function Unknown({ data }: NodeProps) { return <article className="card"><header>{String(data.title)}</header><p>Módulo indisponível. Configuração preservada.</p><Ports/></article> }
// Internal registry only; no external plugin execution.
const nodeTypes = { terminal: TerminalCard, note: Note, unknown: Unknown }

// A connection made in the UI grants what applies to its pair (connectCards); the label shows it and narrows or revokes
// it. Only these renderer IPC paths authorize; a layout save never does.
const EdgeContext = createContext<{ status: Record<string, EdgeStatus>; authorize(edgeId: string, selection: Capability[]): Promise<void>; remove(edgeId: string): Promise<void> }>({ status: {}, async authorize() {}, async remove() {} })
function CapabilityEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps) {
  const edges = useContext(EdgeContext), status = edges.status[id]
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  const [open, setOpen] = useState(false), [selection, setSelection] = useState<Capability[]>([]), [working, setWorking] = useState(false)
  const remembered = (data as { capabilities?: Capability[] } | undefined)?.capabilities ?? []
  const label = edgeLabel(status, remembered), granted = label.granted ? status!.granted : []
  const act = async (action: () => Promise<void>) => { setWorking(true); try { await action(); setOpen(false) } finally { setWorking(false) } }
  return <><BaseEdge id={id} path={path} markerEnd={markerEnd} style={{ stroke: granted.length ? '#88a6ff' : '#5a6680', strokeDasharray: granted.length ? undefined : '6 5' }}/>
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
const edgeTypes = { capability: CapabilityEdge }

// '' launches with the project's default role (stcore role set); NO_ROLE launches with none.
const NO_ROLE = ':none'
function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [availableRoles, setAvailableRoles] = useState<RoleInfo[]>([])
  const [role, setRole] = useState('')
  const saveQueue = useRef(Promise.resolve())
  useEffect(() => api.onFlush(() => saveQueue.current), [])
  const current = workspaces.find(w => w.id === active)
  const [edgeStatus, setEdgeStatus] = useState<Record<string, EdgeStatus>>({})
  const refreshEdges = useCallback(async () => { if (active) setEdgeStatus(await api.edgeStatus(active).catch(() => ({}))) }, [active])
  // Terminals may exit at any time; grants and problems are re-read from the main process.
  useEffect(() => { void refreshEdges(); const timer = setInterval(() => void refreshEdges(), 3000); return () => clearInterval(timer) }, [refreshEdges])
  useEffect(() => { void api.workspaces().then(rows => { setWorkspaces(rows); setActive(rows[0]?.id ?? '') }).catch(error => setError(String(error))) }, [])
  useEffect(() => { let cancelled = false; setRole(''); setAvailableRoles([]); if (active) void api.roles(active).then(roles => { if (!cancelled) setAvailableRoles(roles) }).catch(error => setError(String(error))); return () => { cancelled = true } }, [active])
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
  // A shell card is a "Terminal" (L4.4); with an agent chosen, its command is pre-typed once the prompt is idle.
  const add = async (type: 'note' | 'pwsh' | 'claude' | 'codex', agent?: Agent) => {
    if (!current || busy) return
    setBusy(true)
    try {
      const workspaceId = active
      const session = type === 'note' ? null : await api.launch({ workspaceId, program: type, ...(type === 'pwsh' || role === '' ? {} : { role: role === NO_ROLE ? null : role }) })
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: type === 'note' ? 'note' : 'terminal', schemaVersion: 1, position: { x: 70 + layout.nodes.length * 40, y: 70 + layout.nodes.length * 50 }, data: { title: type === 'note' ? 'Nota' : type === 'pwsh' ? 'Terminal' : type, ...(session ? { program: type, sessionId: session.id, ...(session.role ? { role: session.role } : {}) } : { content: '', revision: 0 }) } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      if (session && agent) void prefillAgent(api, session.id, agent).then(message => { if (message) setError(message) }, error => setError(String(error)))
    } catch (error) { setError(String(error)) } finally { setBusy(false) }
  }
  return <div className="app"><aside><h1>staticCore <small>dev · M1</small></h1><p>Seus projetos, no mesmo lugar.</p>
    <button onClick={() => void api.createWorkspace().then(workspace => { if (workspace) { setWorkspaces(rows => [...rows, workspace]); setActive(workspace.id) } }).catch(error => setError(String(error)))}>+ Abrir projeto</button>
    <nav>{workspaces.map(w => <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => setActive(w.id)} title={w.cwd}>{w.name}</button>)}</nav>
    <small>Fechar o app encerra os terminais.<br/>Recarregar a interface mantém as sessões.</small>
  </aside><main><div className="toolbar"><span title={current?.cwd}>{current?.cwd ?? 'Abra uma pasta para começar'}</span><select aria-label="Role para novos agentes" value={role} onChange={event => setRole(event.target.value)}><option value="">Role padrão do projeto</option><option value={NO_ROLE}>Sem role</option>{availableRoles.map(role => <option key={role.name} value={role.name}>{role.name} ({role.source})</option>)}</select><span className="toolbar-group"><button disabled={!current || busy} onClick={() => void add('pwsh')}>+ Terminal</button>
      <CardMenu label="▾" name="Terminal com agente" hint="Abre um terminal com o comando do agente já digitado, sem Enter" disabled={!current || busy} items={AGENTS.map(agent => ({ label: `Terminal com ${agent}`, onSelect: () => void add('pwsh', agent) }))}/></span>
      {/* Agent cards launched directly stay until F3 moves delivery to the invocation in a Terminal. */}
      {(['claude', 'codex', 'note'] as const).map(type => <button disabled={!current || busy} key={type} onClick={() => void add(type)}>+ {type === 'note' ? 'Nota' : type}</button>)}</div>
    {error && <div role="alert" className="error">{error}<button onClick={() => setError('')}>Fechar</button></div>}
    {current ? <Context.Provider value={{ workspace: active, error: setError, rename, reopen, remove, links, noteSaved: (id, content, revision) => setWorkspaces(rows => rows.map(w => w.id === active ? { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, content, revision } } : n) } } : w)) }}>
      <EdgeContext.Provider value={edgeActions}>
      <ReactFlow key={active} nodes={current.layout.nodes.map(n => ({ ...n, type: n.type in nodeTypes ? n.type : 'unknown' }))} edges={current.layout.edges.map(edge => ({ ...edge, type: 'capability', markerEnd: { type: MarkerType.ArrowClosed } }))} nodeTypes={nodeTypes} edgeTypes={edgeTypes} deleteKeyCode={null}
        onNodesChange={changes => update({ ...current.layout, nodes: applyNodeChanges(changes, current.layout.nodes) as CanvasNode[] })}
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
      </ReactFlow></EdgeContext.Provider><div className="canvas-hint">Conectar concede as permissões do par; ajuste ou revogue no rótulo da conexão</div>
    </Context.Provider> : <div className="empty"><h2>Um canvas para cada projeto</h2><p>Abra uma pasta e adicione terminais ou notas.</p></div>}
  </main></div>
}
createRoot(document.getElementById('root')!).render(<App/> )
