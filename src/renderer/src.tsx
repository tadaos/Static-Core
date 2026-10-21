import React, { useEffect, useRef, useState, createContext, useContext } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlow, Background, Controls, Handle, Position, applyNodeChanges, applyEdgeChanges, addEdge, type NodeProps } from '@xyflow/react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { CanvasNode, DesktopApi, Layout, Snapshot, TerminalEvent, Workspace, RoleInfo } from '../../packages/protocol'
import { forwardHumanInput } from './human-input'
import '@xyflow/react/dist/style.css'
import '@xterm/xterm/css/xterm.css'
import './style.css'
declare global { interface Window { stcore: DesktopApi } }
const api = window.stcore
const Context = createContext<{ workspace: string; noteSaved: (id: string, text: string, revision: number) => void; error: (message: string) => void }>({ workspace: '', noteSaved() {}, error() {} })

function Ports() { return <><Handle type="target" position={Position.Left}/><Handle type="source" position={Position.Right}/></> }
function Note({ id, data }: NodeProps) {
  const context = useContext(Context)
  const [text, setText] = useState(String(data.content ?? ''))
  const [revision, setRevision] = useState(Number(data.revision ?? 0))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  return <article className="card note"><header>{String(data.title)} <small>r{revision}</small></header><Ports/>
    <textarea className="nodrag nowheel" value={text} onChange={e => setText(e.target.value)} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"/>
    <footer><button className="nodrag" disabled={saving} onClick={async () => { setSaving(true); try { const result = await api.saveNote(context.workspace, id, text, revision); setRevision(result.revision); context.noteSaved(id, text, result.revision); setMessage('Salva'); setConflict(false) } catch (error) { setMessage(String(error)); setConflict(true) } finally { setSaving(false) } }}>Salvar</button><small>{message}</small>{conflict && <button className="nodrag" onClick={async () => { try { const rows = await api.workspaces(); const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(n => n.id === id); if (saved) { setRevision(Number(saved.data.revision ?? 0)); setMessage(`Salva no servidor: ${String(saved.data.content ?? '')}. Seu rascunho foi preservado; revise antes de salvar.`) } } catch (error) { setMessage(String(error)) } }}>Ler revisão atual</button>}</footer>
  </article>
}
function TerminalCard({ data }: NodeProps) {
  const container = useRef<HTMLDivElement>(null)
  const context = useContext(Context)
  const [state, setState] = useState('Conectando…')
  const sessionId = String(data.sessionId)
  useEffect(() => {
    const terminal = new Terminal({ fontSize: 13, scrollback: 2000, theme: { background: '#10131a' } })
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(container.current!)
    let disposed = false, attached = false, seq = 0, syncing = false
    let buffer: TerminalEvent[] = []
    let work = Promise.resolve()
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve))
    const consume = (event: TerminalEvent) => {
      if ('exited' in event) { setState(`Encerrado (${event.exitCode})`); return }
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
        attached = true; setState(snapshot.exited ? 'Encerrado' : 'Ativo')
        const pending = buffer; buffer = []; syncing = false
        for (const event of pending) consume(event)
        resize()
      } catch (error) { setState('Sessão indisponível'); context.error(String(error)) } finally { syncing = false }
    }
    const unsubscribe = api.onTerminal(event => { if (event.sessionId === sessionId) { if (!attached) buffer.push(event); else consume(event) } })
    let resizeTimer: ReturnType<typeof setTimeout>
    const resize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (disposed || !attached) return; fit.fit(); void api.resize(sessionId, terminal.cols, terminal.rows).catch(error => context.error(String(error))) }, 100) }
    const observer = new ResizeObserver(resize); observer.observe(container.current!)
    let input = { dispose() {} }
    try { input = forwardHumanInput(terminal, text => { void api.input(sessionId, text).catch(error => context.error(String(error))) }) }
    catch (error) { context.error(String(error)) }
    void attach()
    return () => { disposed = true; clearTimeout(resizeTimer); observer.disconnect(); input.dispose(); unsubscribe(); terminal.dispose() }
  }, [sessionId])
  const role = data.role as RoleInfo | undefined
  return <article className="card terminal"><header>{String(data.title)}{role && <small title={`${role.path}\nSHA256 ${role.hash}\nRole congelada no início desta sessão`}>{role.name} · {role.hash.slice(0, 8)}</small>}<small>{state}</small><button className="nodrag" onClick={() => void api.stop(sessionId).catch(error => context.error(String(error)))}>Encerrar</button></header><Ports/><div className="terminal-body nodrag nowheel" ref={container}/></article>
}
function Unknown({ data }: NodeProps) { return <article className="card"><header>{String(data.title)}</header><p>Módulo indisponível. Configuração preservada.</p><Ports/></article> }
// Internal registry only; no external plugin execution.
const nodeTypes = { terminal: TerminalCard, note: Note, unknown: Unknown }

function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [availableRoles, setAvailableRoles] = useState<RoleInfo[]>([])
  const [role, setRole] = useState('')
  const saveQueue = useRef(Promise.resolve())
  const current = workspaces.find(w => w.id === active)
  useEffect(() => { void api.workspaces().then(rows => { setWorkspaces(rows); setActive(rows[0]?.id ?? '') }).catch(error => setError(String(error))) }, [])
  useEffect(() => { let cancelled = false; setRole(''); setAvailableRoles([]); if (active) void api.roles(active).then(roles => { if (!cancelled) setAvailableRoles(roles) }).catch(error => setError(String(error))); return () => { cancelled = true } }, [active])
  const update = (layout: Layout) => {
    setWorkspaces(rows => rows.map(w => w.id === active ? { ...w, layout } : w))
    const workspaceId = active
    saveQueue.current = saveQueue.current.catch(() => {}).then(() => api.saveLayout(workspaceId, layout)).catch(error => setError(String(error)))
  }
  const add = async (type: 'note' | 'pwsh' | 'claude' | 'codex') => {
    if (!current || busy) return
    setBusy(true)
    try {
      const session = type === 'note' ? null : await api.launch({ workspaceId: active, program: type, ...(role && type !== 'pwsh' ? { role } : {}) })
      const node: CanvasNode = { id: crypto.randomUUID(), type: type === 'note' ? 'note' : 'terminal', schemaVersion: 1, position: { x: 70 + current.layout.nodes.length * 40, y: 70 + current.layout.nodes.length * 50 }, data: { title: type === 'note' ? 'Nota' : type, ...(session ? { sessionId: session.id, ...(session.role ? { role: session.role } : {}) } : { content: '', revision: 0 }) } }
      update({ ...current.layout, nodes: [...current.layout.nodes, node] })
    } catch (error) { setError(String(error)) } finally { setBusy(false) }
  }
  return <div className="app"><aside><h1>staticCore <small>dev · M1</small></h1><p>Seus projetos, no mesmo lugar.</p>
    <button onClick={() => void api.createWorkspace().then(workspace => { if (workspace) { setWorkspaces(rows => [...rows, workspace]); setActive(workspace.id) } }).catch(error => setError(String(error)))}>+ Abrir projeto</button>
    <nav>{workspaces.map(w => <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => setActive(w.id)} title={w.cwd}>{w.name}</button>)}</nav>
    <small>Fechar o app encerra os terminais.<br/>Recarregar a interface mantém as sessões.</small>
  </aside><main><div className="toolbar"><span title={current?.cwd}>{current?.cwd ?? 'Abra uma pasta para começar'}</span><select aria-label="Role para novos agentes" value={role} onChange={event => setRole(event.target.value)}><option value="">Sem role</option>{availableRoles.map(role => <option key={role.name} value={role.name}>{role.name} ({role.source})</option>)}</select>{(['pwsh', 'claude', 'codex', 'note'] as const).map(type => <button disabled={!current || busy} key={type} onClick={() => void add(type)}>+ {type === 'note' ? 'Nota' : type}</button>)}</div>
    {error && <div role="alert" className="error">{error}<button onClick={() => setError('')}>Fechar</button></div>}
    {current ? <Context.Provider value={{ workspace: active, error: setError, noteSaved: (id, content, revision) => setWorkspaces(rows => rows.map(w => w.id === active ? { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, content, revision } } : n) } } : w)) }}>
      <ReactFlow key={active} nodes={current.layout.nodes.map(n => ({ ...n, type: n.type in nodeTypes ? n.type : 'unknown' }))} edges={current.layout.edges} nodeTypes={nodeTypes} deleteKeyCode={null}
        onNodesChange={changes => update({ ...current.layout, nodes: applyNodeChanges(changes, current.layout.nodes) as CanvasNode[] })}
        onEdgesChange={changes => update({ ...current.layout, edges: applyEdgeChanges(changes, current.layout.edges) })}
        onConnect={connection => update({ ...current.layout, edges: addEdge(connection, current.layout.edges) })}>
        <Background gap={24} color="#2c3447"/><Controls/>
      </ReactFlow><div className="canvas-hint">Conexões visuais · permissões entre agentes ainda não implementadas</div>
    </Context.Provider> : <div className="empty"><h2>Um canvas para cada projeto</h2><p>Abra uma pasta e adicione terminais ou notas.</p></div>}
  </main></div>
}
createRoot(document.getElementById('root')!).render(<App/> )
