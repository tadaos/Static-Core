import { api } from '../api'
import { ipcMessage } from '../card-title'
import { reportRequests } from '../agent-count'
import { applyEvent, asideFork, asideOf, asideParent, cardAgent, childLabel, concerned, emptyState, fromSnapshot, pendingRequests, requestSummary, syncCommands, withAccess, type Desired, type EngineState } from './model'
import { PROTOCOL, type Command, type McpServer, type RequestRecord, type ServerFrame } from './protocol'

// The renderer's one connection to the agent engine (staticRelay): main starts the engine and hands its port and
// token (engine:connect); this keeps a WebSocket to it, the engine's state built from its events, and the engine's
// agents in step with the conversations of the open projects (contrato 6.10). Nothing starts until a canvas has an agent
// card, or someone wants to read a conversation that is on none (wake).
// phase: off (no agent card yet), connecting (also between attempts), ready, failed (main could not start the engine;
// retried only on request).
// refused: why the engine did not take what a card asks of its agent, by agent; gone once it takes it.
export type EngineView = { phase: 'off' | 'connecting' | 'ready' | 'failed'; error?: string; state: EngineState; refused: ReadonlyMap<string, string> }
let view: EngineView = { phase: 'off', state: emptyState(), refused: new Map() }
const listeners = new Set<() => void>()
// The view as each card has it: the same object until something its agent shows changes (concerned), so the events of the
// other agents do not draw it again.
const views = new Map<string, EngineView>()
const set = (change: Partial<EngineView>, names?: Set<string>) => {
  view = { ...view, ...change }
  if (names) for (const name of names) views.delete(name); else views.clear()
  attend()
  for (const listener of listeners) listener()
}

let socket: WebSocket | null = null
let nextId = 1
const waiting = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>()
let attempts = 0
let desired: Desired[] = []
let titles = new Map<string, string>()

// What an agent waits for the person to answer must reach them wherever they are: an agent nobody answers stays
// stopped. Besides the card itself, each pending request marks its project in the sidebar (the Terminals' own
// attention mark) and counts in the topbar; and one whose card is not in front of the person when it comes (another
// project, off the canvas's view, the window hidden or without focus) gives a system notification, once. A request of
// an agent without a card (a child an agent created with `delegate`) belongs to the card of its nearest ancestor.
const watched = new Set<string>(), notified = new Set<number>(), marked = new Map<string, string>()
// The copy that answers a side question only reads and answers: whatever it asks of the person is refused at once.
const refusing = new Set<number>()
function refuseAsides(pending: RequestRecord[]) {
  for (const request of pending) {
    if (refusing.has(request.id) || view.phase !== 'ready' || !asideParent(view.state.agents.get(request.agent))) continue
    refusing.add(request.id)
    void command(request.kind !== 'approval' ? { type: 'request.answer', requestId: request.id, answers: null } : { type: 'request.resolve', requestId: request.id, decision: { type: 'decline', message: 'This is a side question: only read and answer.' } })
      .catch(error => { refusing.delete(request.id); console.warn('[engine] aside', error) })
  }
}
let asking: { agent: string; workspace: string; node: string | null }[] = []
function attend() {
  const pending = view.phase === 'off' ? [] : pendingRequests(view.state)
  refuseAsides(pending)
  const cards = new Map(desired.map(agent => [agent.name, agent])), names = new Set(cards.keys())
  const owner = (request: RequestRecord) => { const name = cardAgent(view.state, request.agent, names); return name ? cards.get(name) : undefined }
  const owned = pending.flatMap(request => { const card = owner(request); return card ? [{ request, card }] : [] })
  // By card, whichever of its conversations asks; one without a card stands for itself.
  const place = (agent: Desired) => agent.node ?? agent.conversation, nodes = new Map(desired.map(agent => [place(agent), agent.canvas]))
  for (const [node, workspace] of nodes) {
    reportRequests(workspace, node, owned.filter(({ card }) => place(card) === node).map(({ request }) => ({ id: String(request.id), outcome: 'waiting' })))
    marked.set(node, workspace)
  }
  for (const [node, workspace] of marked) if (!nodes.has(node)) { reportRequests(workspace, node, null); marked.delete(node) }
  const next = owned.map(({ card }) => ({ agent: card.name, workspace: card.canvas, node: card.node }))
  const changed = JSON.stringify(next) !== JSON.stringify(asking)
  if (changed) asking = next
  for (const { request, card } of owned) {
    if (notified.has(request.id)) continue
    notified.add(request.id)
    if (watched.has(card.name) && document.hasFocus()) continue
    const summary = requestSummary(request)
    void api.engineNotify({ agent: card.name, title: `${card.title} espera a sua resposta`, body: request.agent === card.name ? summary : `Subagente ${childLabel(view.state, request.agent) ?? request.agent}: ${summary}` }).catch(() => {})
  }
  return changed
}

function call(method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return reject(new Error('O motor de agentes não está conectado.'))
    const id = nextId++
    waiting.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
// The same id is sent again by nobody here; it is what lets the engine drop a repeat.
const command = (body: Command) => call('command', { commandId: crypto.randomUUID(), command: body })

// The host's MCP server of each conversation's agent (stcore), from main: asked again only when the set of them changes
// (one created or deleted, their project closed or opened; not one that changed cards), never in a loop. Main without the
// handler, or failing, means no server: the agents run without it and nothing is retried until the set changes.
let access: Record<string, McpServer> = {}, accessKey: string | undefined, accessing: Promise<void> = Promise.resolve()
function askAccess() {
  const key = desired.map(agent => agent.conversation).sort().join()
  if (key === accessKey || (accessKey === undefined && !key)) return
  accessKey = key
  accessing = (async () => {
    let next: Record<string, McpServer> = {}
    try { next = (typeof api.engineAccess === 'function' ? await api.engineAccess() : undefined) ?? {} } catch (error) { console.warn('[engine] access', ipcMessage(error)) }
    // A later call (the set changed meanwhile) wins.
    if (key === accessKey) access = next
  })()
  void accessing.then(() => sync())
}

// The engine's agents follow the agent cards: after every change of either side, one round at a time. A round that
// changes something is followed by the engine's own events, which start the next one; in step, there is nothing to send.
// A round waits for the stcore servers asked for the current cards, so an agent is added with its server.
let syncing = false, again = false
// What each refusal was about: another choice on the card (or none) makes it old.
const refusedFor = new Map<string, string>()
const choice = (name: string) => { const agent = desired.find(agent => agent.name === name); return agent && JSON.stringify([agent.adapter, agent.model, agent.role, agent.options]) }
const refusal = (name: string, message?: string) => {
  if (view.refused.get(name) === message) return
  const refused = new Map(view.refused)
  if (message) refused.set(name, message); else refused.delete(name)
  set({ refused })
}
async function sync() {
  if (view.phase !== 'ready') return
  if (syncing) { again = true; return }
  syncing = true
  try {
    await accessing
    for (const [name, about] of refusedFor) if (choice(name) !== about) { refusedFor.delete(name); refusal(name) }
    for (const each of syncCommands(withAccess(desired, access), view.state.agents.values())) {
      const name = each.type === 'agent.update' ? each.name : undefined, about = name && choice(name)
      await command(each).then(() => { if (name) refusal(name) }, error => {
        console.warn('[engine]', each.type, error)
        // Unknown there for a moment (the engine just started): the next round adds it.
        if (name && about && !/is unknown or/.test(String(error))) { refusedFor.set(name, about); refusal(name, error instanceof Error ? error.message : String(error)) }
      })
    }
  } finally {
    syncing = false
    if (again) { again = false; void sync() }
  }
}

async function connect() {
  set({ phase: 'connecting', error: undefined })
  let target: { port: number; token: string }
  try { target = await api.engineConnect() } catch (error) { return set({ phase: 'failed', error: ipcMessage(error) }) }
  const ws = new WebSocket(`ws://127.0.0.1:${target.port}`)
  socket = ws
  ws.onopen = async () => {
    try {
      // With the protocol version, an engine that speaks another refuses clearly (incompatible) instead of misreading.
      await call('auth', { token: target.token, protocol: PROTOCOL })
      // What was seen before a reconnection is kept: the engine sends only what came after it. A cursor the engine does
      // not reach (its log pruned, its state replaced) gets a snapshot instead.
      const cursor = view.state.seq
      const result = await call('subscribe', cursor ? { afterSequence: cursor } : {}) as { mode: string; seq: number }
      if (result.mode === 'events' && result.seq < cursor) await call('subscribe', {})
      attempts = 0
      set({ phase: 'ready' })
      void sync()
    } catch (error) {
      // An engine of another protocol would refuse every attempt: failed, retried only on request.
      if (error instanceof Error && /protocol|incompatib/i.test(error.message)) {
        socket = null
        for (const pending of waiting.values()) pending.reject(error)
        waiting.clear()
        set({ phase: 'failed', error: `O motor de agentes fala outra versão do protocolo: ${error.message}` })
      }
      ws.close()
    }
  }
  ws.onmessage = message => {
    const frame = JSON.parse(String(message.data)) as ServerFrame
    if ('stream' in frame) {
      // Pieces of text (deltas) are not asked for; any other stream is a newer engine's.
      if (frame.stream !== 'events') return
      const before = view.state, item = frame.item
      const state = item.kind === 'snapshot' ? fromSnapshot(item.snapshot) : applyEvent(before, item.event)
      if (state === before) return
      set({ state }, item.kind === 'event' ? concerned(state, item.event) : undefined)
      if (item.kind === 'snapshot' || item.event.type === 'agent') void sync()
    } else if (typeof frame.id === 'number') {
      const pending = waiting.get(frame.id)
      waiting.delete(frame.id)
      if ('error' in frame) pending?.reject(new Error(frame.error.message)); else pending?.resolve(frame.result)
    }
  }
  ws.onclose = () => {
    if (socket !== ws) return
    socket = null
    for (const pending of waiting.values()) pending.reject(new Error('A conexão com o motor de agentes caiu.'))
    waiting.clear()
    // Main starts the engine again if it died; the state kept here catches up from its cursor.
    set({ phase: 'connecting' })
    setTimeout(() => { if (!socket && view.phase === 'connecting') void connect() }, Math.min(5000, 500 * 2 ** attempts++))
  }
}

const opening = new Map<string, Promise<string>>()
function openAside(name: string): Promise<string> {
  const fork = asideFork(view.state, name)
  const made = command(fork).then(() => fork.agent.name).finally(() => opening.delete(name))
  opening.set(name, made)
  return made
}
const listed = new Set<string>(), unlisted = new Map<string, string>()
export const engine = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  view: () => view,
  viewOf: (name: string) => views.get(name) ?? views.set(name, view).get(name)!,
  // The conversations as they are now, of every open project.
  want(next: Desired[]) {
    desired = next
    titles = new Map(next.map(agent => [agent.name, agent.title]))
    if (attend()) for (const listener of listeners) listener()
    askAccess()
    if (view.phase === 'off' && next.some(agent => agent.node)) void connect(); else void sync()
  },
  retry() { if (view.phase === 'failed') void connect() },
  // Before showing conversations that are on no card: the engine does not start for those alone.
  wake() { if (view.phase === 'off') void connect() },
  command,
  // A side question to the agent's copy, made with the first one. The copy stays for the next ones until it is closed.
  async aside(name: string, text: string) {
    // As a command it would act instead of answering.
    if (/^\/\S/.test(text)) throw new Error('uma pergunta à parte não roda comandos.')
    const open = asideOf(view.state, name)?.name ?? await (opening.get(name) ?? openAside(name))
    await command({ type: 'message.send', to: open, text })
  },
  // The models of a CLI, asked once when the engine has no list yet (it starts the CLI, without a turn or tokens);
  // again: also after it failed.
  wantModels(adapter: string, again = false) {
    if (view.phase !== 'ready' || view.state.models.has(adapter) || listed.has(adapter) && !(again && unlisted.has(adapter))) return
    listed.add(adapter)
    void command({ type: 'models.refresh', adapter }).then(() => { unlisted.delete(adapter) }, error => {
      console.warn('[engine] models', error)
      unlisted.set(adapter, error instanceof Error ? error.message : String(error))
      // Whoever reads modelsError reads it again; no card shows it.
      set({}, new Set())
    })
  },
  // Why the last request for them failed, if it did.
  modelsError: (adapter: string) => unlisted.get(adapter),
  // The card's title of an engine agent, for who a message came from; a child without a card keeps its engine name.
  title: (name: string) => titles.get(name) ?? name,
  // The cards whose agents wait for the person, oldest request first (the same array until it changes).
  waiting: () => asking,
  // Where an agent's card is (workspace: the canvas project; node null: its conversation is on none).
  card: (name: string) => { const agent = desired.find(agent => agent.name === name); return agent && { workspace: agent.canvas, node: agent.node, conversation: agent.conversation } },
  // A card says whether it is in front of the person (on screen, its project shown, the window not hidden).
  watch(name: string, onScreen: boolean) { if (onScreen) watched.add(name); else watched.delete(name) }
}
