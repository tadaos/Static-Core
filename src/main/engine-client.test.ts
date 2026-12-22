import { afterEach, expect, it, vi } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentRecord, Command, EngineEvent, TaskRecord } from 'staticrelay/protocol'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { sessionServices } from './session-services'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Conversations } from './conversations'
import { EngineAccess } from './engine-access'
import { EngineClient, applyEngineEvent, agentPids, emptyMirror, engineOrigin, engineSummary, type EngineSocket } from './engine-client'
import { commandOutput, runCommand } from '../cli/commands'
import type { RpcCall } from '../hooks/dispatch'
import type { FileAskAgentInput } from '../../packages/protocol/file'

// A fake staticRelay engine behind fake sockets: auth, subscribe (a snapshot, or the events after a cursor) and the
// commands main sends (task.start, task.cancel, message.send), with the events they cause.
type Change = { type: 'agent'; record: AgentRecord } | { type: 'task'; record: TaskRecord } | { type: 'item'; record: { id: number; ts: number; agent: string; turn: number; event: { type: 'text'; text: string } } } | { type: 'turn'; record: { id: number; agent: string; messageId: number; status: 'running' | 'completed'; startedAt: number } }
class FakeEngine {
  seq = 0
  log: EngineEvent[] = []
  agents = new Map<string, AgentRecord>()
  tasks = new Map<number, TaskRecord>()
  commands: Command[] = []
  sockets: (EngineSocket & { subscribed: boolean })[] = []
  // A reconnection gets this many already-seen events again (a replay must not duplicate anything).
  overlap = 0
  // The snapshot or the catch-up comes in a later tick than the answer to subscribe (a real socket may split them).
  lateCatchUp = false
  refuseCancel = false
  slowStart = false
  constructor(names: string[]) { for (const name of names) this.agents.set(name, { name, adapter: 'claude', model: 'opus', busy: false }) }
  socket = (_url: string) => {
    const engine = this
    const socket = {
      readyState: 0, subscribed: false, onopen: null, onmessage: null, onclose: null, onerror: null,
      send(data: string) { setImmediate(() => engine.handle(socket, JSON.parse(data))) },
      close() { if (socket.readyState === 3) return; socket.readyState = 3; setImmediate(() => socket.onclose?.()) }
    } as EngineSocket & { readyState: number; subscribed: boolean }
    this.sockets.push(socket)
    setImmediate(() => { socket.readyState = 1; socket.onopen?.() })
    return socket
  }
  open() { return this.sockets.filter(socket => socket.readyState === 1) }
  private out(socket: EngineSocket, frame: unknown) { if (socket.readyState === 1) socket.onmessage?.({ data: JSON.stringify(frame) }) }
  emit(change: Change) {
    const event = { seq: ++this.seq, ts: Date.now(), ...change } as EngineEvent
    this.log.push(event)
    for (const socket of this.open()) if (socket.subscribed) this.out(socket, { stream: 'events', item: { kind: 'event', event } })
  }
  finish(taskId: number, status: TaskRecord['status'], result: string) {
    const task = { ...this.tasks.get(taskId)!, status, result, endedAt: Date.now() }
    this.tasks.set(taskId, task)
    this.emit({ type: 'task', record: task })
  }
  private handle(socket: EngineSocket & { subscribed: boolean }, frame: { id: number; method: string; params: any }) {
    const reply = (result: unknown) => this.out(socket, { id: frame.id, result })
    const refuse = (message: string) => this.out(socket, { id: frame.id, error: { code: 'rejected', message } })
    if (frame.method === 'auth') return frame.params.token === 'secret' && frame.params.protocol === 1 ? reply({ ok: true, protocol: 1, version: '0.18.0', adapters: {} }) : refuse('unauthorized')
    if (frame.method === 'subscribe') {
      socket.subscribed = true
      const after = frame.params.afterSequence
      reply({ mode: after ? 'events' : 'snapshot', seq: this.seq })
      const snapshot = { seq: this.seq, agents: [...this.agents.values()], messages: [], turns: [], requests: [], items: [], commands: [], conversations: [], tasks: [...this.tasks.values()], schedules: [], models: [] }
      const events = this.log.filter(each => each.seq > after - this.overlap)
      const catchUp = () => {
        if (!after) return this.out(socket, { stream: 'events', item: { kind: 'snapshot', snapshot } })
        for (const event of events) this.out(socket, { stream: 'events', item: { kind: 'event', event } })
      }
      if (this.lateCatchUp) setTimeout(catchUp, 20); else catchUp()
      return
    }
    const command = frame.params.command as Command
    this.commands.push(command)
    if (command.type === 'task.cancel' && this.refuseCancel) return this.out(socket, { id: frame.id, error: { code: 'rejected', message: 'no' } })
    if (command.type === 'task.start') {
      if (!this.agents.has(command.to)) return refuse(`unknown agent ${command.to}`)
      const task: TaskRecord = { id: this.tasks.size + 1, from: 'user', to: command.to, messageId: 100 + this.tasks.size, text: command.text, status: 'running', createdAt: Date.now(), delivered: false }
      this.tasks.set(task.id, task)
      this.emit({ type: 'task', record: task })
      const answer = () => reply({ type: 'task.start', taskId: task.id, messageId: task.messageId })
      if (this.slowStart) return void setTimeout(answer, 100)
      return answer()
    }
    if (command.type === 'task.cancel') { this.finish(command.taskId, 'cancelled', 'cancelled by the user'); return reply({ type: 'task.cancel', task: this.tasks.get(command.taskId) }) }
    if (command.type === 'message.send') return reply({ type: 'message.send', messageId: 7, delivery: this.agents.get(command.to)?.busy ? 'queued' : 'started' })
    refuse('unexpected')
  }
}

const node = (id: string, type: string, title: string, data: Record<string, unknown> = {}) => ({ id, type, schemaVersion: 1 as const, position: { x: 400, y: 0 }, data: { title, ...data } })
const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const each of cleanup.splice(0).reverse()) await each() })

// Workspace W: the Terminal "Codex" linked to the agent card "Agente" and to "Fantasma" (whose agent the engine does
// not have); the agent card "Solta" is not linked to anything.
function setup(names = ['agente-1', 'solta-1']) {
  const store = new Store(':memory:'), requests = new Requests(store.db), registry = new SessionRegistry('pipe')
  const W = store.create('w', process.cwd()).id
  const AGENT = randomUUID(), LOOSE = randomUUID(), GHOST = randomUUID(), TERM = randomUUID()
  const codex = registry.create(W, 'codex')
  store.saveLayout(W, {
    nodes: [node(TERM, 'terminal', 'Codex', { sessionId: codex.id }), node(AGENT, 'agent', 'Agente', { engineAgent: 'agente-1' }), node(LOOSE, 'agent', 'Solta', { engineAgent: 'solta-1' }), node(GHOST, 'agent', 'Fantasma', { engineAgent: 'fantasma-1' })],
    edges: [{ id: 'a', source: TERM, target: AGENT }, { id: 'g', source: GHOST, target: TERM }]
  })
  requests.connections = edgeConnections(store, registry).connected
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(each =>
    each.type === 'terminal' || each.type === 'agent' || each.type === 'file' ? [{ nodeId: each.id, title: each.data.title, type: each.type, ...(each.data.sessionId ? { sessionId: each.data.sessionId } : {}), ...(each.type === 'agent' ? { engineAgent: conversations.current(workspaceId, each.id)?.engineAgent } : {}) }] : [])
  const dispatcher = new Dispatcher(registry, requests, sessionServices(store, requests, () => []), workspaceNames)
  const conversations = registry.conversations = new Conversations(store)
  const access = new EngineAccess({ registry, secret: randomBytes(32), conversations: () => conversations.live(), server: () => ({ command: 'node', args: ['cli.cjs', 'mcp'] }) })
  access.grant()
  const engine = new FakeEngine(names)
  let up = false
  const target = { port: 1, token: 'secret' }
  const client = new EngineClient({ running: () => up ? Promise.resolve(target) : undefined, start: () => { up = true; return Promise.resolve(target) }, socket: engine.socket, retryMs: () => 5 })
  dispatcher.useEngine(client, (workspaceId, nodeId) => store.workspace(workspaceId).layout.nodes.find(each => each.id === nodeId)?.data.title)
  const call: RpcCall = <T>(_credentials: unknown, method: string, params: unknown) => dispatcher.rpc(codex, method, params) as Promise<T>
  cleanup.push(() => { client.close(); void dispatcher.close(); registry.close(); store.close() })
  return { store, conversations, access, requests, registry, dispatcher, engine, client, call, codex, W, AGENT, LOOSE, GHOST, TERM, agentSession: registry.engineSession(W, AGENT)! }
}
const credentials = { pipe: 'pipe', sessionId: randomUUID(), generation: 1, token: 'x'.repeat(64) }

it('lists the agent cards linked to a Terminal, with their state, and not the others', async () => {
  const t = setup()
  // The engine does not run: the card is there, stopped; listing never starts the engine.
  let rows = await t.dispatcher.rpc(t.codex, 'list', {}) as { title: string; type: string; state: string; engine?: unknown }[]
  expect(rows.filter(row => row.type === 'agent').map(row => [row.title, row.state])).toEqual([['Agente', 'stopped'], ['Fantasma', 'stopped']])
  expect(t.engine.sockets).toHaveLength(0)
  await t.client.connect(true)
  t.engine.emit({ type: 'agent', record: { ...t.engine.agents.get('agente-1')!, busy: true } })
  await vi.waitFor(() => expect(t.client.mirror.agents.get('agente-1')?.busy).toBe(true))
  rows = await t.dispatcher.rpc(t.codex, 'list', {}) as typeof rows
  expect(rows.filter(row => row.type === 'agent')).toEqual([
    expect.objectContaining({ title: 'Agente', state: 'working', engine: { adapter: 'claude', model: 'opus' } }),
    expect.objectContaining({ title: 'Fantasma', state: 'missing' })
  ])
  expect(rows.some(row => row.title === 'Solta')).toBe(false)
  expect(commandOutput('list', rows)).toContain('Connected agent cards:\n  - name: "Agente"; state: "working"; cli: "claude"; model: "opus"\n  - name: "Fantasma"; state: "missing"\n')
  // "Fantasma" is not linked to this agent card: it sees only itself.
  const own = await t.dispatcher.rpc(t.agentSession, 'list', {}) as { type: string; self?: boolean }[]
  expect(own.filter(row => row.type === 'agent')).toEqual([expect.objectContaining({ self: true })])
  await expect(t.dispatcher.rpc(t.agentSession, 'send', { target: 'Fantasma', body: 'oi', requestId: randomUUID() })).rejects.toThrow('relay server')
})

it('ask starts the engine, hands a task and returns its result through the CLI', async () => {
  const t = setup()
  let finished = false
  const sleep = async () => { if (!finished && t.engine.tasks.size) { finished = true; t.engine.finish(1, 'completed', 'resposta completa\nem duas linhas') } await new Promise(resolve => setImmediate(resolve)) }
  const row = await runCommand(['ask', 'Agente', 'qual o estado?'], credentials, t.call, { readStdin: async () => '', sleep }) as { outcome: string; result: string; turn: string }
  expect(row).toMatchObject({ outcome: 'replied', result: 'resposta completa\nem duas linhas', turn: 'engine-task:1' })
  expect(commandOutput('ask', row)).toBe('resposta completa\nem duas linhas\n')
  const start = t.engine.commands[0] as Extract<Command, { type: 'task.start' }>
  expect(start).toMatchObject({ type: 'task.start', to: 'agente-1' })
  expect(start.origin).toBe('Codex')
  expect(start.text).toMatch(/^\[stcore kind=ask\] [^\n]*your final message of this turn goes back to it as the answer[^\n]*\nqual o estado\?$/)
})

it('ask fails with the engine reason; cancel stops the task; a replay never starts it twice', async () => {
  const t = setup()
  const failing = await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'x', requestId: 'ask-fail-1', askBack: true }) as { delivery_state: string; outcome: string }
  expect(failing).toMatchObject({ delivery_state: 'submitted', delivery_phase: 'confirmed', outcome: 'pending' })
  t.engine.finish(1, 'failed', 'Claude saiu com erro')
  await vi.waitFor(() => expect(t.requests.get('ask-fail-1')).toMatchObject({ outcome: 'failed', reason: 'engine_task_failed', result: 'Claude saiu com erro' }))
  expect(await runCommand(['status', 'ask-fail-1'], credentials, t.call, { readStdin: async () => '' })).toMatchObject({ outcome: 'failed' })

  await t.dispatcher.rpc(t.codex, 'send', { target: t.AGENT, body: 'longa', requestId: 'ask-cancel-1', askBack: true })
  // The same request again (a retry after a lost answer) is the same task.
  await t.dispatcher.rpc(t.codex, 'send', { target: t.AGENT, body: 'longa', requestId: 'ask-cancel-1', askBack: true })
  expect(t.engine.commands.filter(command => command.type === 'task.start')).toHaveLength(2)
  const cancelled = await t.dispatcher.rpc(t.codex, 'cancel', { requestId: 'ask-cancel-1' })
  expect(cancelled).toMatchObject({ outcome: 'cancelled', reason: 'origin_cancelled' })
  expect(t.engine.commands.at(-1)).toEqual({ type: 'task.cancel', taskId: 2 })
  // The task's own end afterwards changes nothing of the request.
  await vi.waitFor(() => expect(t.engine.tasks.get(2)?.status).toBe('cancelled'))
  expect(t.requests.get('ask-cancel-1')).toMatchObject({ outcome: 'cancelled', result: null })
  await expect(t.dispatcher.rpc(t.codex, 'cancel', { requestId: 'ask-cancel-1' })).rejects.toThrow('already settled')
})

it('send hands a message in auto mode and says whether it started or was queued', async () => {
  const t = setup()
  const sent = await runCommand(['send', 'Agente', 'aviso'], credentials, t.call, { readStdin: async () => '', sleep: async () => {} }) as { outcome: string; reason: string; note: string }
  expect(sent).toMatchObject({ outcome: 'replied', reason: 'engine_started', delivery_state: 'submitted' })
  expect(sent.note).toMatch(/^delivered/)
  expect(t.engine.commands[0]).toMatchObject({ type: 'message.send', to: 'agente-1', mode: 'auto' })
  expect(t.engine.commands[0]).toMatchObject({ origin: 'Codex' })
  expect((t.engine.commands[0] as { text: string }).text).toMatch(/^\[stcore kind=send\] [^\n]*send tool of your stcore server to "Codex"\.\naviso$/)
  t.engine.agents.get('agente-1')!.busy = true
  const queued = await runCommand(['send', 'Agente', 'outro'], credentials, t.call, { readStdin: async () => '', sleep: async () => {} }) as { reason: string; note: string }
  expect(queued.reason).toBe('engine_queued')
  expect(queued.note).toMatch(/^queued/)
})

it('refuses without an edge, and says so clearly when the engine lacks the card\'s agent', async () => {
  const t = setup()
  await expect(t.dispatcher.rpc(t.codex, 'send', { target: 'Solta', body: 'oi', requestId: randomUUID(), askBack: true })).rejects.toThrow('Peça ao usuário para ligar os dois cards')
  await expect(t.dispatcher.rpc(t.codex, 'check', { target: 'Solta' })).rejects.toThrow('não está conectado')
  const id = randomUUID()
  await expect(t.dispatcher.rpc(t.codex, 'send', { target: 'Fantasma', body: 'oi', requestId: id, askBack: true })).rejects.toThrow('"Fantasma" has no agent in the agent engine yet')
  expect(() => t.requests.get(id)).toThrow('Pedido inexistente')
  await expect(t.dispatcher.rpc(t.codex, 'raw', { target: 'Agente', keys: 'x' })).rejects.toThrow()
  // The card's session revoked (its project closed): unreachable.
  t.registry.revoke(t.agentSession.id)
  await expect(t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'oi', requestId: randomUUID() })).rejects.toThrow('not running now')
  expect(t.engine.commands).toEqual([])
})

it('check prints the agent card\'s state and its text of the last turn', async () => {
  const t = setup()
  let check = await t.dispatcher.rpc(t.codex, 'check', { target: 'Agente' }) as { agentCard: boolean; lines: string[] }
  expect(check.lines[0]).toContain('the agent engine is not running')
  await t.client.connect(true)
  t.engine.emit({ type: 'turn', record: { id: 3, agent: 'agente-1', messageId: 1, status: 'running', startedAt: 1 } })
  t.engine.emit({ type: 'item', record: { id: 1, ts: 1, agent: 'agente-1', turn: 2, event: { type: 'text', text: 'turno velho' } } })
  t.engine.emit({ type: 'item', record: { id: 2, ts: 2, agent: 'agente-1', turn: 3, event: { type: 'text', text: 'lendo os arquivos' } } })
  await vi.waitFor(() => expect(t.client.mirror.texts.get('agente-1')).toHaveLength(2))
  check = await t.dispatcher.rpc(t.codex, 'check', { target: 'Agente' }) as typeof check
  const text = commandOutput('check', check)
  expect(text).toContain('Agent card "Agente" (engine agent, claude, model opus): idle')
  expect(text).toContain('Last turn: running')
  expect(text).toContain('lendo os arquivos')
  expect(text).not.toContain('turno velho')
})

it('reconnects from its cursor without applying anything twice, and a watched task still settles once', async () => {
  const t = setup()
  await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'trabalho', requestId: 'ask-reconnect-1', askBack: true })
  t.engine.emit({ type: 'item', record: { id: 9, ts: 1, agent: 'agente-1', turn: 1, event: { type: 'text', text: 'parte um' } } })
  await vi.waitFor(() => expect(t.client.mirror.texts.get('agente-1')).toHaveLength(1))
  const reply = vi.spyOn(t.requests, 'engineReply')
  // The engine drops the connection; the task ends meanwhile; the reconnection gets the last events again.
  t.engine.overlap = 3
  for (const socket of t.engine.open()) socket.close()
  t.engine.finish(1, 'completed', 'feito')
  await vi.waitFor(() => expect(t.requests.get('ask-reconnect-1')).toMatchObject({ outcome: 'replied', result: 'feito' }))
  expect(t.engine.sockets).toHaveLength(2)
  expect(t.engine.open()).toHaveLength(1)
  expect(t.client.mirror.texts.get('agente-1')).toHaveLength(1)
  expect(reply).toHaveBeenCalledTimes(1)
})

it('is ready only once the snapshot after the answer to subscribe is applied', async () => {
  const t = setup()
  t.engine.lateCatchUp = true
  const row = await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'primeiro', requestId: 'ask-first-1', askBack: true })
  expect(row).toMatchObject({ outcome: 'pending', delivery_phase: 'confirmed' })
  expect(t.engine.commands[0]).toMatchObject({ type: 'task.start', to: 'agente-1' })
})

it('a watched task that ends after 200 newer ones still settles its request', async () => {
  const t = setup()
  await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'antiga', requestId: 'ask-old-1', askBack: true })
  for (let id = 2; id <= 205; id++) t.engine.emit({ type: 'task', record: { id, from: 'user', to: 'agente-1', messageId: id, text: 'x', status: 'completed', createdAt: 0, delivered: true } })
  t.engine.finish(1, 'completed', 'enfim')
  await vi.waitFor(() => expect(t.requests.get('ask-old-1')).toMatchObject({ outcome: 'replied', result: 'enfim' }))
  // Once handed over, it is pruned like any other.
  t.engine.emit({ type: 'task', record: { id: 206, from: 'user', to: 'agente-1', messageId: 206, text: 'x', status: 'completed', createdAt: 0, delivered: true } })
  await vi.waitFor(() => expect(t.client.mirror.tasks.has(1)).toBe(false))
})

it('ignores frames of another shape instead of throwing', async () => {
  const t = setup()
  await t.client.connect(true)
  const socket = t.engine.open()[0], seq = t.client.mirror.seq
  for (const data of ['null', '7', '{"stream":"events"}', '{"stream":"events","item":{"kind":"event","event":{"seq":99,"type":"item"}}}',
    '{"stream":"events","item":{"kind":"event","event":{"seq":99,"type":"item","record":{"id":1,"agent":"a","turn":1}}}}', '{"stream":"events","item":{"kind":"snapshot","snapshot":null}}', '{"id":999,"error":null}'])
    expect(() => socket.onmessage?.({ data })).not.toThrow()
  expect(t.client.mirror.seq).toBe(seq)
  t.engine.emit({ type: 'agent', record: { ...t.engine.agents.get('agente-1')!, busy: true } })
  await vi.waitFor(() => expect(t.client.mirror.agents.get('agente-1')?.busy).toBe(true))
})

it('status of an ask to an agent card needs the edge now; cancel does not', async () => {
  const t = setup()
  await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'x', requestId: 'ask-edge-1', askBack: true })
  const layout = t.store.workspace(t.W).layout
  t.store.saveLayout(t.W, { ...layout, edges: layout.edges.filter(edge => edge.id !== 'a') })
  await expect(t.dispatcher.rpc(t.codex, 'status', { requestId: 'ask-edge-1' })).rejects.toThrow('não está conectado')
  expect(await t.dispatcher.rpc(t.codex, 'cancel', { requestId: 'ask-edge-1' })).toMatchObject({ outcome: 'cancelled' })
})

it('a replayed request id with another body is a conflict', async () => {
  const t = setup()
  await t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'um', requestId: 'ask-replay-1', askBack: true })
  await expect(t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'outro', requestId: 'ask-replay-1', askBack: true })).rejects.toThrow('Conflito de requestId')
  expect(t.engine.commands.filter(command => command.type === 'task.start')).toHaveLength(1)
})

it('a cancel during task.start whose task.cancel fails says so in the request', async () => {
  const t = setup()
  await t.client.connect(true)
  t.engine.refuseCancel = true
  t.engine.slowStart = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const sending = t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body: 'x', requestId: 'ask-race-1', askBack: true })
  await vi.waitFor(() => expect(t.engine.commands).toHaveLength(1), { interval: 5 })
  // task.start is in flight: the request has no task yet, so the cancel itself sends nothing.
  expect(await t.dispatcher.rpc(t.codex, 'cancel', { requestId: 'ask-race-1' })).toMatchObject({ outcome: 'cancelled', turn: null })
  await sending
  await vi.waitFor(() => expect(t.requests.get('ask-race-1')).toMatchObject({ outcome: 'cancelled', reason: 'engine_cancel_failed', turn: 'engine-task:1' }))
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('task.cancel failed'), expect.objectContaining({ taskId: 1 }))
  warn.mockRestore()
})

it('a component dispatch and a File card request reach a linked agent card through the engine', async () => {
  const t = setup()
  const FILE = randomUUID(), COMP = randomUUID(), layout = t.store.workspace(t.W).layout
  t.store.saveLayout(t.W, { nodes: [...layout.nodes, node(FILE, 'file', 'Relatório'), node(COMP, 'component', 'Quadro')],
    edges: [...layout.edges, { id: 'f', source: FILE, target: t.AGENT }, { id: 'c', source: t.AGENT, target: COMP }, { id: 'cg', source: COMP, target: t.GHOST }] })
  // The component's approved text: a send, delivered once the engine took it.
  const dispatched = t.dispatcher.componentDispatch(t.W, COMP, t.agentSession.id, 'mover o cartão', randomUUID())
  await vi.waitFor(() => expect(t.dispatcher.componentDispatchState(dispatched)).toBe('delivered'))
  const message = t.engine.commands[0] as Extract<Command, { type: 'message.send' }>
  expect(message).toMatchObject({ type: 'message.send', to: 'agente-1', mode: 'auto', origin: 'Quadro' })
  expect(message.text).toMatch(/^\[stcore kind=component\] [^\n]*component_read[^\n]*\nmover o cartão$/)
  // The engine lacks the agent of a linked card: not sent, nothing handed over.
  const ghost = t.registry.engineSession(t.W, t.GHOST)!
  const missing = t.dispatcher.componentDispatch(t.W, COMP, ghost.id, 'oi', randomUUID())
  await vi.waitFor(() => expect(t.dispatcher.componentDispatchState(missing)).toBe('not_sent'))
  expect(t.requests.get(missing).reason).toBe('engine_agent_missing')
  expect(() => t.dispatcher.componentDispatch(t.W, COMP, t.registry.engineSession(t.W, t.LOOSE)!.id, 'oi', randomUUID())).toThrow('component_not_connected')
  // The File card's request: a task, bound to the agent node, whose result is the answer.
  const requestId = randomUUID(), target = { nodeId: t.AGENT, agentId: t.agentSession.id, generation: t.agentSession.generation }
  expect(() => t.dispatcher.fileDispatch({ workspaceId: t.W, nodeId: FILE, requestId: randomUUID(), target: { ...target, generation: 9 } } as FileAskAgentInput, 'x')).toThrow('file_agent_changed')
  t.dispatcher.fileDispatch({ workspaceId: t.W, nodeId: FILE, requestId, target } as FileAskAgentInput, 'corpo do pedido')
  await vi.waitFor(() => expect(t.requests.get(requestId)).toMatchObject({ delivery_phase: 'confirmed', turn: 'engine-task:1' }))
  expect(JSON.parse(t.requests.get(requestId).target_binding!)).toMatchObject({ workspaceId: t.W, nodeId: t.AGENT, agentId: t.agentSession.id })
  const start = t.engine.commands.at(-1) as Extract<Command, { type: 'task.start' }>
  expect(start.origin).toBe('Relatório')
  expect(start.text).toMatch(/^\[stcore kind=file\] The user made this request [^\n]*file_comment_add[^\n]*\ncorpo do pedido$/)
  t.engine.finish(1, 'completed', 'li e anotei')
  await vi.waitFor(() => expect(t.requests.get(requestId)).toMatchObject({ outcome: 'replied', result: 'li e anotei' }))
})

it('the mirror skips events already seen and summarizes an agent waiting for the user', () => {
  const m = emptyMirror()
  const agent = { name: 'a', adapter: 'codex', busy: true } as AgentRecord
  applyEngineEvent(m, { seq: 1, ts: 0, type: 'agent', record: agent })
  applyEngineEvent(m, { seq: 2, ts: 0, type: 'agent', record: { name: 'filho', adapter: 'codex', busy: true, parent: 'a' } })
  applyEngineEvent(m, { seq: 3, ts: 0, type: 'request', record: { id: 5, ts: 0, agent: 'filho', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} } })
  applyEngineEvent(m, { seq: 3, ts: 0, type: 'agent', record: { ...agent, busy: false } })
  expect(m.agents.get('a')?.busy).toBe(true)
  expect(engineSummary(m, 'a', 'A')).toEqual(expect.arrayContaining(['Agent card "A" (engine agent, codex): waiting', 'Waiting for the user: approval of Bash; the user answers it in the card.']))
  applyEngineEvent(m, { seq: 4, ts: 0, type: 'request', record: { id: 5, ts: 0, agent: 'filho', turn: 1, status: 'resolved', kind: 'approval', tool: 'Bash', input: {} } })
  expect(engineSummary(m, 'a', 'A')[0]).toBe('Agent card "A" (engine agent, codex): working')
})

it('names an origin the engine takes, whatever the title has, and counts the process of the side question', () => {
  expect(engineOrigin('A\u0085B\u009f\u0000\u007f\nC')).toBe('A B C')
  expect(engineOrigin('\u0085')).toBe('staticCore')
  const m = emptyMirror()
  for (const [name, pid, parent] of [['ana', 1], ['ana--sub-1', 2], ['ana--btw-1', 3], ['kid', 4, 'ana'], ['beto', 5], ['beto--btw-1', 6]] as [string, number, string?][]) m.agents.set(name, { name, adapter: 'claude', busy: false, pid, ...(parent ? { parent } : {}) })
  expect(agentPids(m, 'ana')).toEqual([1, 2, 3, 4])
})

it('hands what is sent to a card to the conversation it shows then, and keeps an ask with the one that took it', async () => {
  const t = setup(), ask = (requestId: string, body = requestId) => t.dispatcher.rpc(t.codex, 'send', { target: 'Agente', body, requestId, askBack: true })
  await ask('ask-first-1')
  const first = t.conversations.current(t.W, t.AGENT)!, second = t.conversations.create(t.W, t.AGENT)
  t.access.grant()
  t.engine.agents.set(second.engineAgent, { name: second.engineAgent, adapter: 'claude', busy: false })
  t.engine.emit({ type: 'agent', record: t.engine.agents.get(second.engineAgent)! })
  await vi.waitFor(() => expect(t.client.mirror.agents.has(second.engineAgent)).toBe(true))
  await ask('ask-second-1')
  expect(t.engine.commands.map(command => command.type === 'task.start' && command.to)).toEqual(['agente-1', second.engineAgent])
  // A component's and a File card's go there too; check and list tell of it.
  const COMP = randomUUID(), layout = t.store.workspace(t.W).layout
  t.store.saveLayout(t.W, { nodes: [...layout.nodes, node(COMP, 'component', 'Quadro')], edges: [...layout.edges, { id: 'c', source: COMP, target: t.AGENT }] })
  const sent = t.dispatcher.componentDispatch(t.W, COMP, t.registry.engineSession(t.W, t.AGENT)!.id, 'oi', randomUUID())
  await vi.waitFor(() => expect(t.dispatcher.componentDispatchState(sent)).toBe('delivered'))
  expect(t.engine.commands.at(-1)).toMatchObject({ type: 'message.send', to: second.engineAgent })
  expect((await t.dispatcher.rpc(t.codex, 'list', {}) as { title: string; engine?: object }[]).find(row => row.title === 'Agente')?.engine).toEqual({ adapter: 'claude' })
  // The answer of the first is still the first's, and read while its card is connected.
  t.engine.finish(1, 'completed', 'do primeiro')
  await vi.waitFor(async () => expect(await t.dispatcher.rpc(t.codex, 'status', { requestId: 'ask-first-1' })).toMatchObject({ outcome: 'replied', result: 'do primeiro' }))
  t.conversations.move(first.id, null)
  await expect(t.dispatcher.rpc(t.codex, 'status', { requestId: 'ask-first-1' })).rejects.toThrow('não está conectado')
  // Sent to the card and moved before the engine took it: it goes with the conversation it was sent to.
  t.conversations.move(first.id, t.AGENT)
  const target = t.registry.engineSession(t.W, t.AGENT)!
  expect(target.engineAgent).toBe('agente-1')
  t.dispatcher.componentDispatch(t.W, COMP, target.id, 'logo antes', randomUUID())
  t.conversations.setCurrent(second.id)
  await vi.waitFor(() => expect(t.engine.commands.at(-1)).toMatchObject({ type: 'message.send', to: 'agente-1' }))
})

it('tells of the conversations the engine recorded, all of them after a snapshot', async () => {
  const t = setup(), heard: string[] = []
  t.client.onConversations = records => heard.push(records.map(record => `${record.agent}:${record.title}`).join())
  await t.client.connect(true)
  t.engine.emit({ type: 'conversation', record: { id: 1, agent: 'agente-1', adapter: 'claude', sessionId: 's', title: 'oi', createdAt: 1, lastUsedAt: 2, used: 1 } } as never)
  t.engine.emit({ type: 'conversation', record: { id: 2, agent: 'agente-1' } } as never)
  await vi.waitFor(() => expect(heard).toEqual(['', 'agente-1:oi']))
})

it('a request that waited for the engine to start does not reach a conversation deleted or taken off its card meanwhile', async () => {
  for (const [leave, reason] of [['remove', 'engine_agent_missing'], ['detach', 'edge_revoked']] as const) {
    const t = setup(), COMP = randomUUID(), layout = t.store.workspace(t.W).layout, mine = t.conversations.current(t.W, t.AGENT)!
    t.store.saveLayout(t.W, { nodes: [...layout.nodes, node(COMP, 'component', 'Quadro')], edges: [...layout.edges, { id: 'c', source: COMP, target: t.AGENT }] })
    const sent = t.dispatcher.componentDispatch(t.W, COMP, t.agentSession.id, 'oi', randomUUID())
    // The engine is still starting, and will have the agent.
    if (leave === 'remove') { t.conversations.remove(mine.id); t.access.forget(mine.id) } else t.conversations.move(mine.id, null)
    await vi.waitFor(() => expect(t.requests.get(sent)).toMatchObject({ outcome: 'failed', reason }))
    expect(t.client.mirror.agents.has('agente-1')).toBe(true)
    expect(t.engine.commands).toEqual([])
  }
})
