import { afterEach, expect, it, vi } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentRecord, Command, EngineEvent, TaskRecord } from 'staticrelay/protocol'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Conversations } from './conversations'
import { EngineAccess } from './engine-access'
import { EngineClient, applyEngineEvent, agentPids, agentState, emptyMirror, engineOrigin, type EngineSocket } from './engine-client'
import { commandOutput } from '../cli/commands'
import type { FileAskAgentInput } from '../../packages/protocol/file'

// A fake staticRelay engine behind fake sockets: auth, subscribe (a snapshot, or the events after a cursor) and the
// commands main sends (task.start, message.send), with the events they cause.
type Change = { type: 'agent'; record: AgentRecord } | { type: 'task'; record: TaskRecord }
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
    if (command.type === 'task.start') {
      if (!this.agents.has(command.to)) return refuse(`unknown agent ${command.to}`)
      const task: TaskRecord = { id: this.tasks.size + 1, from: 'user', to: command.to, messageId: 100 + this.tasks.size, text: command.text, status: 'running', createdAt: Date.now(), delivered: false }
      this.tasks.set(task.id, task)
      this.emit({ type: 'task', record: task })
      return reply({ type: 'task.start', taskId: task.id, messageId: task.messageId })
    }
    if (command.type === 'message.send') return reply({ type: 'message.send', messageId: 7, delivery: this.agents.get(command.to)?.busy ? 'queued' : 'started' })
    refuse('unexpected')
  }
}

const node = (id: string, type: string, title: string, data: Record<string, unknown> = {}) => ({ id, type, schemaVersion: 1 as const, position: { x: 400, y: 0 }, data: { title, ...data } })
const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const each of cleanup.splice(0).reverse()) await each() })

// Workspace W: the agent card "Autora" and the File card "Relatório" linked to the agent card "Agente"; "Autora" also to
// "Fantasma" (whose agent the engine does not have); the agent card "Solta" is linked to nothing.
function setup(names = ['agente-1', 'solta-1']) {
  const store = new Store(':memory:'), requests = new Requests(store.db), registry = new SessionRegistry('pipe')
  const W = store.create('w', process.cwd()).id
  const AGENT = randomUUID(), LOOSE = randomUUID(), GHOST = randomUUID(), MINE = randomUUID(), FILE = randomUUID()
  store.saveLayout(W, {
    nodes: [node(MINE, 'agent', 'Autora', { engineAgent: 'autora-1' }), node(FILE, 'file', 'Relatório'), node(AGENT, 'agent', 'Agente', { engineAgent: 'agente-1' }), node(LOOSE, 'agent', 'Solta', { engineAgent: 'solta-1' }), node(GHOST, 'agent', 'Fantasma', { engineAgent: 'fantasma-1' })],
    edges: [{ id: 'a', source: MINE, target: AGENT }, { id: 'g', source: GHOST, target: MINE }, { id: 'f', source: FILE, target: AGENT }]
  })
  requests.connections = edgeConnections(store, registry).connected
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(each =>
    each.type === 'agent' || each.type === 'file' ? [{ nodeId: each.id, title: each.data.title, type: each.type, ...(each.type === 'agent' ? { engineAgent: conversations.current(workspaceId, each.id)?.engineAgent } : {}) }] : [])
  const dispatcher = new Dispatcher(registry, requests, { names: workspaceNames })
  const conversations = registry.conversations = new Conversations(store)
  const access = new EngineAccess({ registry, secret: randomBytes(32), conversations: () => conversations.live(), server: () => ({ command: 'node', args: ['cli.cjs', 'mcp'] }) })
  access.grant()
  const engine = new FakeEngine(names)
  let up = false
  const target = { port: 1, token: 'secret' }
  const client = new EngineClient({ running: () => up ? Promise.resolve(target) : undefined, start: () => { up = true; return Promise.resolve(target) }, socket: engine.socket, retryMs: () => 5 })
  dispatcher.useEngine(client, (workspaceId, nodeId) => store.workspace(workspaceId).layout.nodes.find(each => each.id === nodeId)?.data.title)
  // What a person asks in the File card, of the conversation the card "Agente" shows now.
  const ask = (requestId: string, body: string) => {
    const session = registry.engineSession(W, AGENT)!
    dispatcher.fileDispatch({ workspaceId: W, nodeId: FILE, requestId, target: { nodeId: AGENT, agentId: session.id, generation: session.generation } } as FileAskAgentInput, body)
    return vi.waitFor(() => expect(requests.get(requestId).delivery_phase).toBe('confirmed'))
  }
  cleanup.push(() => { client.close(); void dispatcher.close(); registry.close(); store.close() })
  return { store, conversations, access, requests, registry, dispatcher, engine, client, ask, mine: registry.engineSession(W, MINE)!, W, AGENT, LOOSE, GHOST, FILE, agentSession: registry.engineSession(W, AGENT)! }
}

it('lists the agent cards linked to an agent card, with their state and the name to reach them by, and not the others', async () => {
  const t = setup()
  // The engine does not run: the card is there, stopped; listing never starts the engine.
  let rows = await t.dispatcher.rpc(t.mine, 'list', {}) as { title: string; type: string; state: string; self?: boolean; engine?: unknown }[]
  expect(rows.filter(row => row.type === 'agent' && !row.self).map(row => [row.title, row.state])).toEqual([['Agente', 'stopped'], ['Fantasma', 'stopped']])
  expect(t.engine.sockets).toHaveLength(0)
  await t.client.connect(true)
  t.engine.emit({ type: 'agent', record: { ...t.engine.agents.get('agente-1')!, busy: true } })
  await vi.waitFor(() => expect(t.client.mirror.agents.get('agente-1')?.busy).toBe(true))
  rows = await t.dispatcher.rpc(t.mine, 'list', {}) as typeof rows
  expect(rows.filter(row => row.type === 'agent' && !row.self)).toEqual([
    expect.objectContaining({ title: 'Agente', state: 'working', engine: { adapter: 'claude', model: 'opus' } }),
    expect.objectContaining({ title: 'Fantasma', state: 'missing' })
  ])
  expect(rows.some(row => row.title === 'Solta')).toBe(false)
  expect(commandOutput('list', rows)).toContain('Connected agent cards:\n  - name: "Agente"; state: "working"; cli: "claude"; model: "opus"; reach it with the relay server\'s ask, send or delegate, agent: "agente-1"\n  - name: "Fantasma"; state: "missing"; reach it')
})

it('reconnects from its cursor without applying anything twice, and a watched task still settles once', async () => {
  const t = setup()
  await t.ask('ask-reconnect-1', 'trabalho')
  const reply = vi.spyOn(t.requests, 'engineReply')
  // The engine drops the connection; the task ends meanwhile; the reconnection gets the last events again.
  t.engine.overlap = 3
  for (const socket of t.engine.open()) socket.close()
  t.engine.finish(1, 'completed', 'feito')
  await vi.waitFor(() => expect(t.requests.get('ask-reconnect-1')).toMatchObject({ outcome: 'replied', result: 'feito' }))
  expect(t.engine.sockets).toHaveLength(2)
  expect(t.engine.open()).toHaveLength(1)
  expect(reply).toHaveBeenCalledTimes(1)
})

it('is ready only once the snapshot after the answer to subscribe is applied', async () => {
  const t = setup()
  t.engine.lateCatchUp = true
  await t.ask('ask-first-1', 'primeiro')
  expect(t.engine.commands[0]).toMatchObject({ type: 'task.start', to: 'agente-1' })
})

it('a watched task that ends after 200 newer ones still settles its request', async () => {
  const t = setup()
  await t.ask('ask-old-1', 'antiga')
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

it('the same request again is the same task; with another text, a conflict', async () => {
  const t = setup()
  await t.ask('ask-replay-1', 'um')
  await t.ask('ask-replay-1', 'um')
  expect(() => t.ask('ask-replay-1', 'outro')).toThrow('Conflito de requestId')
  expect(t.engine.commands.filter(command => command.type === 'task.start')).toHaveLength(1)
})

it('a task that fails is the request\'s own failure, with the engine\'s reason', async () => {
  const t = setup()
  await t.ask('ask-fail-1', 'x')
  t.engine.finish(1, 'failed', 'Claude saiu com erro')
  await vi.waitFor(() => expect(t.requests.get('ask-fail-1')).toMatchObject({ outcome: 'failed', reason: 'engine_task_failed', result: 'Claude saiu com erro' }))
})

it('a component dispatch and a File card request reach a linked agent card through the engine', async () => {
  const t = setup()
  const FILE = t.FILE, COMP = randomUUID(), layout = t.store.workspace(t.W).layout
  t.store.saveLayout(t.W, { nodes: [...layout.nodes, node(COMP, 'component', 'Quadro')],
    edges: [...layout.edges, { id: 'c', source: t.AGENT, target: COMP }, { id: 'cg', source: COMP, target: t.GHOST }] })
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

it('the mirror skips events already seen, and an agent whose child waits for the user waits too', () => {
  const m = emptyMirror()
  const agent = { name: 'a', adapter: 'codex', busy: true } as AgentRecord
  applyEngineEvent(m, { seq: 1, ts: 0, type: 'agent', record: agent })
  applyEngineEvent(m, { seq: 2, ts: 0, type: 'agent', record: { name: 'filho', adapter: 'codex', busy: true, parent: 'a' } })
  applyEngineEvent(m, { seq: 3, ts: 0, type: 'request', record: { id: 5, ts: 0, agent: 'filho', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} } })
  applyEngineEvent(m, { seq: 3, ts: 0, type: 'agent', record: { ...agent, busy: false } })
  expect(m.agents.get('a')?.busy).toBe(true)
  expect(agentState(m, 'a')).toBe('waiting')
  applyEngineEvent(m, { seq: 4, ts: 0, type: 'request', record: { id: 5, ts: 0, agent: 'filho', turn: 1, status: 'resolved', kind: 'approval', tool: 'Bash', input: {} } })
  expect(agentState(m, 'a')).toBe('working')
})

it('names an origin the engine takes, whatever the title has, and counts the process of the side question', () => {
  expect(engineOrigin('A\u0085B\u009f\u0000\u007f\nC')).toBe('A B C')
  expect(engineOrigin('\u0085')).toBe('staticCore')
  const m = emptyMirror()
  for (const [name, pid, parent] of [['ana', 1], ['ana--sub-1', 2], ['ana--btw-1', 3], ['kid', 4, 'ana'], ['beto', 5], ['beto--btw-1', 6]] as [string, number, string?][]) m.agents.set(name, { name, adapter: 'claude', busy: false, pid, ...(parent ? { parent } : {}) })
  expect(agentPids(m, 'ana')).toEqual([1, 2, 3, 4])
})

it('hands what is sent to a card to the conversation it shows then, and keeps an ask with the one that took it', async () => {
  const t = setup()
  await t.ask('ask-first-1', 'um')
  const first = t.conversations.current(t.W, t.AGENT)!, second = t.conversations.create(t.W, t.AGENT)
  t.access.grant()
  t.engine.agents.set(second.engineAgent, { name: second.engineAgent, adapter: 'claude', busy: false })
  t.engine.emit({ type: 'agent', record: t.engine.agents.get(second.engineAgent)! })
  await vi.waitFor(() => expect(t.client.mirror.agents.has(second.engineAgent)).toBe(true))
  await t.ask('ask-second-1', 'dois')
  expect(t.engine.commands.map(command => command.type === 'task.start' && command.to)).toEqual(['agente-1', second.engineAgent])
  // A component's goes there too; list tells of it.
  const COMP = randomUUID(), layout = t.store.workspace(t.W).layout
  t.store.saveLayout(t.W, { nodes: [...layout.nodes, node(COMP, 'component', 'Quadro')], edges: [...layout.edges, { id: 'c', source: COMP, target: t.AGENT }] })
  const sent = t.dispatcher.componentDispatch(t.W, COMP, t.registry.engineSession(t.W, t.AGENT)!.id, 'oi', randomUUID())
  await vi.waitFor(() => expect(t.dispatcher.componentDispatchState(sent)).toBe('delivered'))
  expect(t.engine.commands.at(-1)).toMatchObject({ type: 'message.send', to: second.engineAgent })
  expect((await t.dispatcher.rpc(t.mine, 'list', {}) as { title: string; engine?: object }[]).find(row => row.title === 'Agente')?.engine).toEqual({ adapter: 'claude' })
  // The answer of the first is still the first's.
  t.engine.finish(1, 'completed', 'do primeiro')
  await vi.waitFor(() => expect(t.requests.get('ask-first-1')).toMatchObject({ outcome: 'replied', result: 'do primeiro' }))
  t.conversations.move(first.id, null)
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
