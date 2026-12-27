import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { saveBeforeClose } from './before-close'
import { layoutWriter, type ChangeLayout } from './layout-writer'
import { leaves, reconcile, sameGrid, settleGrid, type CanvasNode, type Layout, type TerminalOpened, type Workspace } from '../../packages/protocol'
import { startupMessage } from './startup-message'
import { api } from './api'
import { freeName, ipcMessage, normalizeTitle, type CardMenuItem } from './card-title'
import { connectCards, connected, linkTargets, reopenCard, removeCard, switchCard, type Layouts } from './card-actions'
import { forgetCard, keepCards, noteCardChange, pendingCards, type PendingCards } from './keep-files'
import { cardsUsing } from './menus/component-switch'
import { Context, type CardContext } from './cards/context'
import { markFreshComponent } from './cards/component-fresh'
import { Canvas } from './canvas/Canvas'
import { DEFAULT_SIZE, type Area } from './canvas/DrawLayer'
import { CardOptions, type OptionsTarget } from './menus/CardOptions'
import { Toolbar } from './menus/Toolbar'
import { WorkspaceNav } from './workspaces/WorkspaceNav'
import { besideCard, besideCards } from './workspaces/card-place'
import { RemoveWorkspace,WorkspaceOptions } from './workspaces/WorkspaceOptions'
import { CommandPalette, canvasCommands } from './menus/CommandPalette'
import { ThemeEditor } from './menus/ThemeEditor'
import { Settings } from './menus/Settings'
import { Resources } from './menus/Resources'
import { CloseAgentCard, Conversations } from './menus/Conversations'
import { unloaded } from './unload'
import { WorktreesPanel } from './worktrees'
import { StudioHost } from './studio/StudioHost'
import { setVisibleWorkspace } from './agent-count'
import { destination } from './inbox/model'
import { setInboxCards } from './inbox/store'
import { engine } from './engine/client'
import { conversations, useConversationRecords } from './engine/conversations'
import { agentName, desiredAgents } from './engine/model'
import { startData, type AgentStart } from './engine/agent-start'
import { acceptSummary, nodeSummary } from './menus/component-exposed'
import type { ComponentActionsView, ComponentCardSummary } from '../../packages/protocol/components'
import { applyTheme, loadTheme } from './theme'
import '@xyflow/react/dist/style.css'
import { withoutNoteText } from './note-layout'
import '@xterm/xterm/css/xterm.css'
import './tokens.css'
import './style.css'

// The workspace open when the app last closed (D25), kept in this renderer's localStorage; else the first open one.
const LAST_WORKSPACE = 'stcore.workspace'
function lastWorkspace(rows: Workspace[]) {
  let last: string | null = null
  try { last = localStorage.getItem(LAST_WORKSPACE) } catch { /* none */ }
  return rows.find(w => w.id === last && !w.closed)?.id ?? rows.find(w => !w.closed)?.id ?? ''
}
// An agent card's automatic name is its CLI's.
const CLI_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }, AUTOMATIC_NAME = /^(Claude|Codex|Agente)( #\d+)?$/
function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState('')
  useEffect(() => { setVisibleWorkspace(active); if (active) try { localStorage.setItem(LAST_WORKSPACE, active) } catch { /* kept for this run */ } }, [active])
  const [error, setError] = useState('')
  const saveQueue = useRef(Promise.resolve())
  const current = workspaces.find(w => w.id === active && !w.closed)
  // Workspaces as of the latest change, also between renders: async actions read and write through it (card-actions).
  // It is never set from a render, which may be of a state older than the last change.
  const workspacesRef = useRef(workspaces)
  const replaceWorkspaces = (change: (rows: Workspace[]) => Workspace[]) => { workspacesRef.current = change(workspacesRef.current); setWorkspaces(workspacesRef.current) }
  const showLayout = (workspaceId: string, layout: Layout) => replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout } : w))
  // The canvas's changes, over the layout as it is now; the frames of a drag are only shown (layout-writer). Made once:
  // what it calls reads only refs.
  const [writer] = useState(() => layoutWriter({ get: workspaceId => workspacesRef.current.find(w => w.id === workspaceId)?.layout, draw: showLayout, save: (workspaceId, layout) => updateIn(workspaceId, layout) }))
  // Main has every layout this view shows.
  const settled = () => { writer.flush(); return saveQueue.current }
  useEffect(() => api.onFlush(async () => { await Promise.all([settled(), saveBeforeClose()]); await settled() }), [])
  // A card main opened again at boot (§6.5) has a new session, already in the saved layout.
  const adopt = ({ workspaceId, nodeId, sessionId, startup }: TerminalOpened) => {
    const title = workspacesRef.current.find(w => w.id === workspaceId)?.layout.nodes.find(node => node.id === nodeId)?.data.title, message = startupMessage(startup)
    replaceWorkspaces(rows => rows.map(w => w.id !== workspaceId ? w : { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, sessionId } } : node) } }))
    if (message) setError(`${title}: ${message}`)
  }
  // Live terminals by workspace (A4): the sidebar marks the hidden projects still running something. Sent by main when a
  // terminal starts or ends; no polling.
  // A1 (acabamentos, decision 1): the component card indicators' summary, the active workspace's only: its snapshot
  // when it becomes active, then main's whole map at most twice a second; a switch drops the kept one.
  const [summary, setSummary] = useState<ComponentCardSummary | null>(null)
  const activeRef = useRef(active); activeRef.current = active
  useEffect(() => api.onComponentCardSummary(next => setSummary(current => acceptSummary(current, next, activeRef.current))), [])
  useEffect(() => {
    let alive = true
    setSummary(null)
    void api.componentCardSummaryWatch(active || null).then(next => { if (alive) setSummary(current => acceptSummary(current, next, active)) }, () => {})
    return () => { alive = false }
  }, [active])
  // v2 V3 (§6.4 §22): the active workspace's pending action proposals (main pushes on every change): each card's band
  // and the counter. A view of another workspace is dropped.
  const [actionsView, setActionsView] = useState<ComponentActionsView | null>(null)
  useEffect(() => api.onComponentActions(next => { if (next.workspaceId === activeRef.current) setActionsView(next) }), [])
  useEffect(() => {
    let alive = true
    setActionsView(null)
    if (active) void api.componentActionsList(active).then(next => { if (alive && next.workspaceId === activeRef.current) setActionsView(next) }, () => {})
    return () => { alive = false }
  }, [active])
  // The agent engine's agents follow the conversations of the open projects and the connections of their cards
  // (engine/client). Not before both are loaded: an empty list would take every agent out of the engine.
  const loaded = useRef(false), records = useConversationRecords()
  useEffect(() => { if (loaded.current) { engine.want(desiredAgents(workspaces, records)); setInboxCards(workspaces, records) } }, [workspaces, records])
  // Going to a card that needs the person: from the inbox or a system notification (main). Its project is shown first;
  // the canvas's own focus (the palette's "go to card") then brings the card in view, on that conversation. One on no
  // card gets a new one (contrato 6.10); a second click meanwhile must not make another.
  const opening = useRef(new Set<string>())
  const reveal = (workspace: string, node: string | null, conversation?: string) => {
    setActive(workspace)
    const to = destination(node, conversation, conversations.all()), focus = (id: string) => setTimeout(() => canvasCommands.current?.focus(id), 80)
    if (!to) return
    if ('node' in to) {
      if (to.show) void conversations.show(to.show).catch(error => setError(ipcMessage(error)))
      focus(to.node)
      return
    }
    if (opening.current.has(to.open)) return
    opening.current.add(to.open)
    engine.wake()
    void settled().then(() => conversations.openInNewCard(to.open, besideCards(workspacesRef.current.find(w => w.id === workspace)?.layout ?? { nodes: [], edges: [] }, DEFAULT_SIZE.agent)))
      .then(({ nodeId }) => { if (nodeId) focus(nodeId) }, error => setError(ipcMessage(error))).finally(() => opening.current.delete(to.open))
  }
  useEffect(() => api.onEngineReveal(agent => { const card = engine.card(agent); if (card) reveal(card.workspace, card.node, card.conversation) }), [])
  useEffect(() => api.onCardLoad(nodeIds => { for (const id of nodeIds) unloaded.load(id) }), [])
  const [live, setLive] = useState<Record<string, number>>({})
  useEffect(() => { const unsubscribe = api.onLiveTerminals(setLive); void api.liveTerminals().then(setLive, () => {}); return unsubscribe }, [])
  // 5.62: a card main added or removed (a note or a Vitrine an agent created, linked to its card; a File; a conversation opened in a
  // new card). Main saved it already.
  const pending = useRef(new Map<string, PendingCards>())
  const pendingFor = (workspaceId: string) => pending.current.get(workspaceId) ?? pending.current.set(workspaceId, pendingCards()).get(workspaceId)!
  // A File card leaves this view only here (`removed`): a layout write never drops one (keepFiles, F3 close). A card
  // main added or removed is pending until a write of this view agrees (keepCards, F4), as main's reconcile does.
  useEffect(() => api.onCanvasCard?.(change => {
    const file = 'removed' in change && !!workspacesRef.current.find(w => w.id === change.workspaceId)?.layout.nodes.some(node => node.id === change.removed && node.type === 'file')
    noteCardChange(pendingFor(change.workspaceId), change, file); replaceWorkspaces(rows => rows.map(w => {
    if (w.id !== change.workspaceId) return w
    if ('removed' in change) return { ...w, layout: { ...w.layout, nodes: w.layout.nodes.filter(node => node.id !== change.removed), edges: w.layout.edges.filter(edge => edge.source !== change.removed && edge.target !== change.removed) } }
    if (w.layout.nodes.some(node => node.id === change.added.node.id)) return w
    return { ...w, layout: { ...w.layout, nodes: [...w.layout.nodes, change.added.node], edges: [...w.layout.edges, ...change.added.edges] } }
  })) }), [])
  useEffect(() => {
    const unsubscribe = api.onTerminalOpened(adopt)
    void conversations.load().then(() => api.workspaces()).then(rows => {
      loaded.current = true; workspacesRef.current = rows; setWorkspaces(rows); setActive(lastWorkspace(rows))
    }).catch(error => setError(String(error)))
    return unsubscribe
  }, [])
  const updateIn = (workspaceId: string, sent: Layout) => {
    writer.saved(workspaceId)
    const layout = keepCards(sent, workspacesRef.current.find(w => w.id === workspaceId)?.layout, pending.current.get(workspaceId))
    showLayout(workspaceId, layout)
    saveQueue.current = saveQueue.current.catch(() => {}).then(async () => { const sending = withRev(workspaceId, withoutNoteText(layout)); return { sending, result: await api.saveLayout(workspaceId, sending) } }).then(({ sending, result }) => { applyTitles(workspaceId, result?.titles); adoptGrid(workspaceId, layout.grid, sending.grid?.rev, result) }).catch(error => setError(String(error)))
  }
  // Grid revisions (plano-modo-grade G1, P2): an accepted save moves rev r to r'; a save queued before that reply was
  // made on r and goes with r' (it follows this renderer's own accepted edits), never past a refused one.
  const revs = useRef(new Map<string, Map<number, number>>())
  const withRev = (workspaceId: string, layout: Layout): Layout => {
    if (!layout.grid) return layout
    const chain = revs.current.get(workspaceId)
    let rev = layout.grid.rev
    for (let step = 0; chain?.has(rev) && step < 1000; step++) rev = chain.get(rev)!
    return rev === layout.grid.rev ? layout : { ...layout, grid: { ...layout.grid, rev } }
  }
  const adoptGrid = (workspaceId: string, sent: Layout['grid'], sentRev: number | undefined, result: { grid?: Layout['grid']; gridAccepted?: boolean } | undefined) => {
    const saved = result?.grid, accepted = result?.gridAccepted === true
    if (!saved) return
    if (accepted && sentRev !== undefined && sentRev !== saved.rev) { const chain = revs.current.get(workspaceId) ?? new Map<number, number>(); chain.set(sentRev, saved.rev); revs.current.set(workspaceId, chain) }
    const current = workspacesRef.current.find(w => w.id === workspaceId)?.layout
    if (!current) return
    // A refusal counts against the local edit only while main's grid holds the same cards: a card main itself opened
    // or removed since (several files dropped at once, each moving the rev) is not another writer of the grid, and
    // three of those in a row showed the "mudou em outro lugar" error with nothing lost (F3 close).
    const cards = [...leaves(saved.root).flatMap(cell => cell.nodeId ?? []), ...saved.out].sort().join()
    const before = retries.current.get(workspaceId), tried = before?.cards === cards ? before.count : 0
    // Saves already queued on the old rev when the first one was refused are refused too: they are not the retry
    // failing (it goes on main's rev, after them, with the grid as it is now), so they neither count nor retry again.
    if (!accepted && before && sentRev !== before.rev) return
    const settled = settleGrid(current.grid, sent, saved, accepted, tried)
    if (accepted) retries.current.delete(workspaceId)
    if (settled.retry) {
      // The local edit again, on main's rev and reconciled with the cards as they are now (main's new card goes in, a
      // removed one leaves), sent again.
      retries.current.set(workspaceId, { count: tried + 1, cards, rev: saved.rev })
      updateIn(workspaceId, reconcile({ ...current, grid: settled.grid }))
      return
    }
    if (settled.gaveUp) {
      retries.current.delete(workspaceId)
      console.warn('[grade] a grade mudou em outro lugar; a edição local foi descartada')
      setError('A grade deste projeto mudou em outro lugar e a sua última mudança nela não foi salva.')
    }
    const grid = settled.grid
    if (grid === current.grid || sameGrid(grid, current.grid)) return
    replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout: { ...w.layout, grid } } : w))
  }
  const retries = useRef(new Map<string, { count: number; cards: string; rev: number }>())
  // layout:save returns the titles main saved that differ from the ones sent (a new card renamed unique, an old save
  // that lost to a rename): applied over the CURRENT state, only to data.title, without another save.
  const applyTitles = (workspaceId: string, titles: Record<string, string> | undefined) => {
    if (!titles || !Object.keys(titles).length) return
    replaceWorkspaces(rows => rows.map(w => w.id !== workspaceId ? w : { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(node => node.id in titles && node.data.title !== titles[node.id] ? { ...node, data: { ...node.data, title: titles[node.id] } } : node) } }))
  }
  const layouts: Layouts = { get: workspaceId => workspacesRef.current.find(w => w.id === workspaceId)?.layout, set: updateIn, settled }
  // Shown only over its own workspace: switching while a card is created leaves its modal there.
  // linkTo: the card the new one is connected to as soon as it exists.
  type Target = OptionsTarget & { linkTo?: string }
  const [options, setOptions] = useState<Target | null>(null), made = useRef<Target | null>(null)
  const [closing, setClosing] = useState<{ node: string; title: string; close(interrupt: boolean): Promise<void> } | null>(null)
  // Every canvas stays mounted while its workspace is open (A4): switching shows another one, its terminals and their
  // screens untouched. Each one's actions are bound to its own workspace, and stay the same objects (so its canvas and
  // cards are not drawn again) until something they show changes: which one is on screen, the component summaries and
  // actions, the grid and, for the lists of connections, the cards' names and edges. The rest they read when called.
  const scopes = useRef(new Map<string, { about: unknown[]; scope: ReturnType<typeof scoped> }>())
  const scopeOf = ({ id, layout }: Workspace) => {
    const visible = id === active, about = [visible, visible && summary, visible && actionsView, layout.view?.mode, layout.edges, JSON.stringify(layout.nodes.map(node => [node.id, node.data.title]))]
    const kept = scopes.current.get(id)
    if (kept?.about.every((value, index) => value === about[index])) return kept.scope
    const scope = scoped(id)
    scopes.current.set(id, { about, scope })
    return scope
  }
  const scoped = (workspaceId: string) => {
    // A connection is the whole permission (5.34): adding or removing an edge in the saved layout is all there is.
    const edges = {
      async remove(edgeId: string) {
        await settled()
        const layout = layouts.get(workspaceId)
        if (layout) updateIn(workspaceId, { ...layout, edges: layout.edges.filter(edge => edge.id !== edgeId) })
        await settled()
      }
    }
    const connect = (source: string | null, target: string | null) => {
      if (!source || !target) return
      void connectCards(layouts, workspaceId, source, target).catch(error => setError(error instanceof Error ? error.message : String(error)))
    }
    const rename = (nodeId: string, input: string) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const result = normalizeTitle(input, layout.nodes.filter(node => node.id !== nodeId).map(node => String(node.data.title)))
      if ('error' in result) return setError(result.error)
      // The name is main's: the local title changes only after card:rename saved it (a refusal leaves it as it was).
      void layouts.settled().then(() => api.renameCard(workspaceId, nodeId, result.title)).then(({ title }) => {
        const current = layouts.get(workspaceId)
        if (current) updateIn(workspaceId, { ...current, nodes: current.nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, title } } : node) })
      }, error => setError(ipcMessage(error)))
    }
    const links = (nodeId: string): CardMenuItem[] => {
      const layout = layouts.get(workspaceId)
      return layout ? linkTargets(layout, nodeId).map(target => ({ label: target.title, hint: target.hint, disabled: Boolean(target.hint), onSelect: () => connect(nodeId, target.id) })) : []
    }
    // The card's menu lists its connections, each with Remover conexão (the edges carry no label; the grid tags its headers with them, G5).
    const connections = (nodeId: string): CardMenuItem[] => {
      const layout = layouts.get(workspaceId)
      if (!layout) return []
      const title = (id: string) => String(layout.nodes.find(node => node.id === id)?.data.title ?? '')
      return layout.edges.filter(edge => edge.source === nodeId || edge.target === nodeId).map(edge => ({
        label: `↔ ${title(edge.source === nodeId ? edge.target : edge.source)}`, children: () => [{ label: 'Remover conexão', onSelect: () => void edges.remove(edge.id) }]
      }))
    }
    // A drawn area (A1a) places and sizes the card, and its options open next. A Terminal is created by main from its
    // options instead (CardOptions, A1c): the canvas's component menu is the only way to create one.
    const addNote = (area: Area) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'note', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: freeName(layout, 'Nota'), content: '', revision: 0 } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      setOptions({ workspaceId, nodeId: node.id })
    }
    // A Portal (§6.3) is drawn like a note; its page is chosen in its own URL bar.
    const addPortal = (area: Area) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'portal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: freeName(layout, 'Portal') } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    }
    // An agent card is made by its form (CardOptions), always: how its first conversation runs goes in the node's data,
    // which main reads to make that conversation (contrato 6.10), so the agent never runs any other way. Its agent's name
    // in the engine is made here, once (engine/model). cwd: a worktree (contrato 6.8), else the project's folder.
    const addAgent = (area: Area, wanted: string, start: AgentStart, cwd: string) => {
      const layout = layouts.get(workspaceId)
      if (!layout) return
      const id = crypto.randomUUID(), title = freeName(layout, wanted)
      const node: CanvasNode = { id, type: 'agent', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title, engineAgent: agentName(AUTOMATIC_NAME.test(title) ? 'Agente' : title, id), ...startData(start), ...(cwd ? { cwd } : {}) } }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      return id
    }
    // A File (plano-arquivos F1, contrato 6.6) is main's from the start: its picker chooses the file (no path comes back
    // here), main saves node and association together and also announces the card (canvas:card); whichever arrives
    // first adds it, the other finds it there. Cancelling the picker creates nothing.
    const addFile = async (area: Area, cancelled?: () => void) => {
      await layouts.settled()
      const created = await api.fileOpen({ workspaceId, position: { x: area.x, y: area.y }, width: area.width, height: area.height })
      if (!created) { cancelled?.(); return }
      replaceWorkspaces(rows => rows.map(w => w.id !== workspaceId || w.layout.nodes.some(node => node.id === created.node.id) ? w : { ...w, layout: { ...w.layout, nodes: [...w.layout.nodes, created.node] } }))
      return created.node.id
    }
    // A new agent card beside a card and connected to it, through the agent form; cancelling the form creates nothing.
    const addLinkedAgent = (nodeId: string) => {
      const layout = layouts.get(workspaceId)
      if (layout) setOptions({ workspaceId, area: besideCard(layout, nodeId, DEFAULT_SIZE.agent), agent: true, linkTo: nodeId })
    }
    // The empty canvas's "Trabalhar com um arquivo": the File card, then its agent.
    const startWithFile = (area: Area) => void addFile(area).then(nodeId => { if (nodeId) addLinkedAgent(nodeId) }).catch(error => setError(ipcMessage(error)))
    // A custom component (§6.4) is drawn the same way, named after its manifest; its package gives it its page.
    const addComponent = async (componentId: string, area: Area) => {
      const listed = (await api.componentsList().catch(() => [])).find(item => item.id === componentId)
      const name = listed?.name ?? componentId
      const layout = layouts.get(workspaceId)
      if (!layout) return
      // A user copy keeps its factory id (C1): Voltar ao original still works if the copy is deleted.
      const node: CanvasNode = { id: crypto.randomUUID(), type: 'component', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { title: freeName(layout, name), componentId, ...(listed?.origin ? { componentOrigin: listed.origin } : {}) } }
      // T1: a new card with a required setting or secret without a value opens its dialog once (component-fresh).
      markFreshComponent(node.id)
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
    }
    // Duplicar (§6): a new card of the same kind beside it. A Terminal is created by main from the same options; a note takes the name, color and text; a Portal its name only (the URL is
    // main's, chosen again in its bar); a component its package.
    const duplicate = async (nodeId: string) => {
      const layout = layouts.get(workspaceId), node = layout?.nodes.find(item => item.id === nodeId)
      // A File's association (contrato 6.6) and a Vitrine's items (6.11) are main's: never copied here; those cards offer
      // no Duplicar.
      if (!layout || !node || node.type === 'file' || node.type === 'showcase') return
      const measured =document.querySelector<HTMLElement>(`.react-flow__node[data-id="${nodeId}"]`)
      const width = node.width ?? measured?.offsetWidth ?? 420, height = node.height ?? measured?.offsetHeight ?? 250
      const area = { x: node.position.x + width + 24, y: node.position.y, width, height }
      // Automatic name: the origin's own, numbered " #N" ("X #2" → "X #3"); main has the last word (title/titles).
      const title = freeName(layout, String(node.data.title))
      if (node.type === 'terminal') {
        const data = node.data as Record<string, unknown>
        await layouts.settled()
        const options = { title, startup: typeof data.startup === 'string' ? data.startup : '', autoRun: data.autoRun === true, ...(typeof data.cwd === 'string' && data.cwd ? { cwd: data.cwd } : {}) }
        const created = await api.createTerminal(workspaceId, { ...options, naming: 'auto' }, area)
        const current = layouts.get(workspaceId)
        if (current) layouts.set(workspaceId, { ...current, nodes: [...current.nodes, { id: created.nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width, height, data: { ...options, title: created.title, program: 'pwsh', sessionId: created.sessionId } }] })
        return
      }
      // An agent card's copy is another agent, with the same CLI, model, role and options and a conversation of its own.
      if (node.type === 'agent') {
        const id = crypto.randomUUID(), from = conversations.current(nodeId)
        updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, { id, type: 'agent', schemaVersion: 1, position: { x: area.x, y: area.y }, width, height, data: { title, engineAgent: agentName(title, id), adapter: from?.adapter ?? 'claude', ...(from?.model ? { model: from.model } : {}), ...(from?.role ? { role: from.role } : {}), ...(from?.cwd ? { cwd: from.cwd } : {}), ...from?.options } } as CanvasNode] })
        return
      }
      const data = node.type === 'note' ? { title, content: node.data.content ?? '', revision: 0, ...(node.data.color ? { color: node.data.color } : {}) }
        : node.type === 'component' ? { title, componentId: node.data.componentId, ...(typeof node.data.componentOrigin === 'string' ? { componentOrigin: node.data.componentOrigin } : {}) } : { title }
      updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, { id: crypto.randomUUID(), type: node.type, schemaVersion: 1, position: { x: area.x, y: area.y }, width, height, data } as CanvasNode] })
    }
    const context: CardContext = {
      cardSummary: nodeId => nodeSummary(summary, workspaceId, nodeId),
      actionFor: nodeId => actionsView?.workspaceId === workspaceId ? actionsView.pending.find(each => each.target.nodeId === nodeId) : undefined,
      decideAction: (proposal, approve) => (approve ? api.componentActionApprove(workspaceId, proposal.id, proposal.digest) : api.componentActionDeny(workspaceId, proposal.id, proposal.digest))
        .catch(error => setError(`Ação ${proposal.action.label}: ${String(error).match(/\bcomponent_[a-z_]+/)?.[0] ?? 'falhou'}`)),
      duplicate: nodeId => duplicate(nodeId).catch(error => setError(String(error))),
      workspace: workspaceId, visible: workspaceId === active, error: setError, rename, links, settled,
      grid: layouts.get(workspaceId)?.view?.mode === 'grid', connections,
      async reopen(nodeId) {
        await reopenCard(api, layouts, workspaceId, nodeId).then(message => { if (message) setError(message) }, error => setError(String(error)))
        await settled()
      },
      // The person removed it here: a write without it is a removal now, even of a card main added (F4).
      // An agent card's conversations stay in the project (contrato 6.10); interrupt stops those at work first, and a stop
      // that fails leaves the card. Without options, a card with one at work asks the person first (CloseAgentCard).
      async remove(nodeId, options) {
        if (!options) {
          const { working, waiting } = conversations.counts(nodeId)
          if (working + waiting) return setClosing({ node: nodeId, title: String(layouts.get(workspaceId)?.nodes.find(node => node.id === nodeId)?.data.title ?? 'Agente'), close: interrupt => context.remove(nodeId, { interrupt }) })
        }
        if (options?.interrupt) await conversations.interruptCard(nodeId); forgetCard(pending.current.get(workspaceId), nodeId); await removeCard(layouts, workspaceId, nodeId); await settled()
      },
      // C1: the card to its factory original or a copy of it (main checks the relation); the error is the caller's.
      switchComponent: (nodeId, componentId) => switchCard(api, layouts, workspaceId, nodeId, componentId),
      noteSaved: (id, content, revision) => replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout: { ...w.layout, nodes: w.layout.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, content, revision } } : n) } } : w)),
      // K1: a note's Ler/Editar mode is the renderer's own data (like its color), saved with the layout.
      setNoteMode: (nodeId, mode) => { const layout = layouts.get(workspaceId); if (layout) layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, mode } } : n) }) },
      // How the conversation the card shows runs. An agent card still with its automatic name follows its CLI (Claude #2 →
      // Codex).
      configureAgent: (nodeId, patch) => {
        const conversation = conversations.current(nodeId), layout = layouts.get(workspaceId), name = patch.adapter && CLI_NAMES[patch.adapter], node = layout?.nodes.find(n => n.id === nodeId)
        if (conversation) void conversations.configure(conversation.id, patch).then(() => {
          if (layout && name && node && AUTOMATIC_NAME.test(String(node.data.title))) rename(nodeId, freeName({ nodes: layout.nodes.filter(n => n !== node) }, name))
        }, error => setError(error.message))
      },
      options: nodeId => setOptions({ workspaceId, nodeId }),
      agentCards: nodeId => {
        const layout = layouts.get(workspaceId)
        return layout ? layout.nodes.filter(node => node.type === 'agent').map(node => ({ id: node.id, title: String(node.data.title), linked: connected(layout, nodeId, node.id) })) : []
      },
      linkAgent: connect, createAgent: addLinkedAgent,
      // The text first, in its own record (a layout save never carries it): a refused one leaves no empty card. Named by its
      // first line, as main names a note an agent creates.
      saveAsNote: async (nodeId, text) => {
        const id = crypto.randomUUID(), { revision } = await api.saveNote(workspaceId, id, text, 0).catch(error => { throw new Error(ipcMessage(error)) })
        const layout = layouts.get(workspaceId)
        if (!layout) return
        const { x, y, width, height } = besideCard(layout, nodeId, { width: 320, height: 240 })
        const name = (text.split('\n').find(line => /[\p{L}\p{N}]/u.test(line)) ?? '').replace(/^[\s#>*+-]+/, '').replace(/[*_`]/g, '').trim().slice(0, 60) || 'Nota'
        const node: CanvasNode = { id, type: 'note', schemaVersion: 1, position: { x, y }, width, height, data: { title: freeName(layout, name), content: text, revision } }
        updateIn(workspaceId, { ...layout, nodes: [...layout.nodes, node] })
      }
    }
    const create = (tool: string, area: Area, cancelled?: () => void) => {
      if (tool.startsWith('component:')) return void addComponent(tool.slice('component:'.length), area)
      if (tool === 'file') return void addFile(area, cancelled).catch(error => { cancelled?.(); setError(ipcMessage(error)) })
      return tool === 'note' ? addNote(area) : tool === 'portal' ? addPortal(area) : setOptions({ workspaceId, area, cancelled, ...(tool === 'agent' ? { agent: true } : {}) })
    }
    const change: ChangeLayout = (make, passing) => writer.change(workspaceId, make, passing)
    return { context, connect, create, startWithFile, addAgent, change }
  }
  // A4: the folder's project (a closed one opens again), its modal, Fechar (it leaves the sidebar, nothing is deleted),
  // the closed ones opened again or removed.
  const show = (workspace: Workspace) => { replaceWorkspaces(rows => rows.some(w => w.id === workspace.id) ? rows.map(w => w.id === workspace.id ? workspace : w) : [...rows, workspace]); setActive(workspace.id) }
  const createWorkspace = () => void api.createWorkspace().then(workspace => { if (workspace) show(workspace) }).catch(error => setError(String(error)))
  const [workspaceModal, setWorkspaceModal] = useState<{ kind: 'options' | 'remove' | 'worktrees'; id: string } | null>(null)
  const modalWorkspace = workspaces.find(w => w.id === workspaceModal?.id)
  const closed = (workspaceId: string) => {
    replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, closed: true } : w))
    if (active === workspaceId) setActive(workspacesRef.current.find(w => !w.closed)?.id ?? '')
  }
  const reopenWorkspace = (workspaceId: string) => void api.reopenWorkspace(workspaceId).then(show, error => setError(String(error)))
  const removed = (workspaceId: string) => replaceWorkspaces(rows => rows.filter(w => w.id !== workspaceId))
  const open = workspaces.filter(w => !w.closed)
  const [themeEditor, setThemeEditor] = useState(false), [settings, setSettings] = useState(false), [resources, setResources] = useState(false), [history, setHistory] = useState(false)
  // The sidebar's collapsed state is the user's, kept in this renderer's localStorage.
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('stcore.sidebar') === 'collapsed' } catch { return false } })
  const toggleSidebar = () => setCollapsed(value => { try { localStorage.setItem('stcore.sidebar', value ? 'open' : 'collapsed') } catch { /* kept for this run */ } return !value })
  return <div className="app">{!collapsed && <WorkspaceNav workspaces={workspaces} active={active} live={live} onSelect={setActive} onCreate={createWorkspace} onReopen={reopenWorkspace} onRemove={id => setWorkspaceModal({ kind: 'remove', id })}
      onRename={id => setWorkspaceModal({ kind: 'options', id })} onSettings={() => setSettings(true)}/>}
    <main><Toolbar collapsed={collapsed} onSidebar={toggleSidebar} workspace={current?.id} name={current?.name} cwd={current?.cwd} onReveal={reveal} onResources={() => setResources(true)} onConversations={current ? () => setHistory(true) : undefined} onOptions={current ? () => setWorkspaceModal({ kind: 'options', id: current.id }) : undefined}/>
    {error && <div role="alert" className="error">{error}<button onClick={() => setError('')}>Fechar</button></div>}
    {actionsView && actionsView.workspaceId === active && actionsView.pending.length > 0 && <div className="action-queue" role="status" aria-live="polite">
      {actionsView.pending.length === 1 ? '1 aprovação pendente' : `${actionsView.pending.length} aprovações pendentes`} neste projeto: veja a faixa sobre o card</div>}
    {open.length ? open.map(workspace => {
      const { context, connect, create, startWithFile, addAgent, change } = scopeOf(workspace)
      return <div key={workspace.id} className="workspace-canvas" hidden={workspace.id !== active}>
        <Context.Provider value={context}>
          <Canvas workspace={workspace.id} layout={workspace.layout} onChange={change} connect={connect} create={create} startWithFile={startWithFile}/>
          {options?.workspaceId === workspace.id && workspace.id === active && <CardOptions target={options} workspaceCwd={workspace.cwd} layouts={layouts} warn={setError} addAgent={addAgent} onCreated={node => { made.current = options; if (options.linkTo) connect(options.linkTo, node); if ('cwd' in options) reveal(workspace.id, node) }}
            onClose={() => { if ('area' in options && made.current !== options) options.cancelled?.(); setOptions(null) }}/>}
          <div className="canvas-hint">Arraste da bolinha na lateral de um card até outro para conectá-los: a IA só enxerga os cards ligados ao dela · Ctrl+clique ou Shift+arrastar seleciona vários</div>
        </Context.Provider>
      </div>
    }) : <div className="empty"><h2>Peça à IA para trabalhar com os seus arquivos</h2><p>Abra planilhas e documentos ao lado da IA e peça para ela ler, resumir ou comentar.</p>
      <button className="primary" onClick={createWorkspace}>Escolher pasta…</button><p><small>Comece pela pasta onde estão os seus arquivos.</small></p></div>}
    {workspaceModal?.kind === 'options' && modalWorkspace && <WorkspaceOptions workspace={modalWorkspace} live={live[modalWorkspace.id] ?? 0} onSaved={show} onClosed={() => closed(modalWorkspace.id)} onWorktrees={() => setWorkspaceModal({ kind: 'worktrees', id: modalWorkspace.id })} onClose={() => setWorkspaceModal(null)}/>}
    {workspaceModal?.kind === 'worktrees' && modalWorkspace && <WorktreesPanel workspace={modalWorkspace.id} onClose={() => setWorkspaceModal(null)} onOpen={(type, cwd) => {
      setWorkspaceModal(null); setActive(modalWorkspace.id)
      setOptions({ workspaceId: modalWorkspace.id, area: besideCards(modalWorkspace.layout, { width: 520, height: 360 }), cwd, ...(type === 'agent' ? { agent: true } : {}) })
    }}/>}
    {workspaceModal?.kind === 'remove' && modalWorkspace && <RemoveWorkspace workspace={modalWorkspace} onRemoved={() => removed(modalWorkspace.id)} onClose={() => setWorkspaceModal(null)}/>}
    <CommandPalette workspaces={open} onSelect={setActive} onCreate={createWorkspace} onThemeEditor={() => setThemeEditor(true)} onSettings={() => setSettings(true)} onConversations={current ? () => setHistory(true) : undefined} onWorktrees={current ? () => setWorkspaceModal({ kind: 'worktrees', id: current.id }) : undefined}/>
    {resources && <Resources onClose={() => setResources(false)} onShow={(workspace, node, conversation) => { setResources(false); reveal(workspace, node, conversation) }}/>}
    {history && current && <Conversations key={current.id} workspace={current.id} cards={current.layout.nodes.flatMap(node => node.type === 'agent' ? [{ id: node.id, title: String(node.data.title) }] : [])} onClose={() => setHistory(false)}
      onShow={conversation => { setHistory(false); reveal(conversation.workspaceId, conversation.nodeId, conversation.id) }}/>}
    {closing && <CloseAgentCard {...closing} onClose={() => setClosing(null)}/>}
    {themeEditor && <ThemeEditor onClose={() => setThemeEditor(false)}/>}
    {settings && <Settings workspace={current} onClose={() => setSettings(false)} onThemeEditor={() => { setSettings(false); setThemeEditor(true) }}
      onConnectionsChanged={(workspaceId, layout) => replaceWorkspaces(rows => rows.map(w => w.id === workspaceId ? { ...w, layout } : w))}/>}
    {/* The component studio (T5): which package a card shows, so a change on disk reaches the studio editing it. */}
    <StudioHost workspaceId={current?.id} componentOf={(workspaceId, nodeId) => {
      const data = workspacesRef.current.find(w => w.id === workspaceId)?.layout.nodes.find(node => node.id === nodeId)?.data as { componentId?: unknown } | undefined
      return typeof data?.componentId === 'string' ? data.componentId : undefined
    }}
      // C1 (decision 5): the active workspace's cards showing a component, and switching them one by one; how many failed.
      cardsUsing={componentId => current ? cardsUsing(layouts.get(current.id), componentId).length : 0}
      switchCards={async (from, to) => {
        const workspaceId = current?.id
        if (!workspaceId) return { switched: 0, failed: 0 }
        let switched = 0, failed = 0
        for (const nodeId of cardsUsing(layouts.get(workspaceId), from)) {
          try { await switchCard(api, layouts, workspaceId, nodeId, to); switched++ } catch { failed++ }
        }
        return { switched, failed }
      }}/>
  </main></div>
}
applyTheme(loadTheme(), false)
createRoot(document.getElementById('root')!).render(<App/> )
