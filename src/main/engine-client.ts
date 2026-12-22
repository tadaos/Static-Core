import { randomUUID } from 'node:crypto'
import { invokedParent, parentOf } from '../../packages/protocol/invoked'
import type { AgentRecord, Command, ConversationRecord, EngineEvent, RequestRecord, ServerFrame, Snapshot, TaskRecord, TurnRecord } from 'staticrelay/protocol'

// Contrato 6.7, Terminais e cards de agente: main's own client of the agent engine (staticRelay), so that a Terminal
// (anything that goes through the dispatcher) reaches an agent card linked to it. The renderer keeps its own client
// for the cards; this one only reads what the dispatcher needs (agents, tasks, pending requests, the last turn and the
// last text blocks of each agent, capped) and sends task.start, task.cancel and message.send. No deltas.
// It connects only to an engine that already runs (an ask or a send may start one: start()); it never adds agents
// (the renderer does, from the cards), so an agent card whose agent is not in the engine is an error for its sender; the
// only ones main adds are those a card's own agent starts (engine-children.ts).
export const ENGINE_PROTOCOL = 1
const TEXTS_PER_AGENT = 6, TEXT_MAX = 4000, ENDED_TASKS_KEPT = 200
const OPEN_TIMEOUT = 10_000, CALL_TIMEOUT = 15_000, CANCEL_TIMEOUT = 30_000

export type AgentText = { id: number; turn: number; text: string }
export type EngineMirror = {
  seq: number
  agents: Map<string, AgentRecord>
  tasks: Map<number, TaskRecord>
  // The latest turn of each agent, and the last text blocks it wrote (any turn, newest last).
  lastTurn: Map<string, TurnRecord>
  texts: Map<string, AgentText[]>
  // Requests waiting for the person (approvals, questions, secrets), by id.
  pending: Map<number, RequestRecord>
  // Who has a message in the queue (held ones too), by message, and who has a schedule that is on, by schedule.
  queued: Map<number, string>
  scheduled: Map<number, string>
}
export const emptyMirror = (): EngineMirror => ({ seq: 0, agents: new Map(), tasks: new Map(), lastTurn: new Map(), texts: new Map(), pending: new Map(), queued: new Map(), scheduled: new Map() })

function putTurn(m: EngineMirror, turn: TurnRecord) {
  const last = m.lastTurn.get(turn.agent)
  if (!last || last.id <= turn.id) m.lastTurn.set(turn.agent, turn)
}
function putRequest(m: EngineMirror, request: RequestRecord) {
  if (request.status === 'pending') m.pending.set(request.id, request); else m.pending.delete(request.id)
}
const putMessage = (m: EngineMirror, message: { id: number; to: string; status: string }) => { if (message.status === 'queued') m.queued.set(message.id, message.to); else m.queued.delete(message.id) }
const putSchedule = (m: EngineMirror, schedule: { id: number; agent: string; enabled: boolean; removed?: boolean }) => { if (schedule.enabled && !schedule.removed) m.scheduled.set(schedule.id, schedule.agent); else m.scheduled.delete(schedule.id) }
function putItem(m: EngineMirror, item: { id: number; agent: string; turn: number; event: { type: string; text?: unknown; parent?: string } }) {
  // What a subagent of its CLI says is not the agent's.
  if (item.event.parent) return
  if (item.event.type !== 'text' || typeof item.event.text !== 'string' || !item.event.text.trim()) return
  const list = m.texts.get(item.agent) ?? []
  if (list.some(each => each.id === item.id)) return
  list.push({ id: item.id, turn: item.turn, text: item.event.text.slice(0, TEXT_MAX) })
  list.sort((a, b) => a.id - b.id)
  m.texts.set(item.agent, list.slice(-TEXTS_PER_AGENT))
}
// Ended tasks are kept for a while (a watcher registered late still finds its outcome), then the oldest go. A watched
// task is never pruned: an old task ending after 200 newer ones would otherwise vanish before its watcher sees it. Nor
// is the last one of an invoked agent, which holds its answer (engine-children.ts).
export type KeepTask = (taskId: number) => boolean
function pruneTasks(m: EngineMirror, keep?: KeepTask) {
  if (m.tasks.size <= ENDED_TASKS_KEPT) return
  const last = new Map<string, number>()
  for (const task of m.tasks.values()) if (invokedParent({ name: task.to })) last.set(task.to, Math.max(task.id, last.get(task.to) ?? 0))
  const ended = [...m.tasks.values()].filter(task => task.status !== 'running' && !keep?.(task.id) && last.get(task.to) !== task.id)
  if (ended.length <= ENDED_TASKS_KEPT) return
  for (const task of ended.sort((a, b) => a.id - b.id).slice(0, ended.length - ENDED_TASKS_KEPT)) m.tasks.delete(task.id)
}
export function mirrorSnapshot(snapshot: Snapshot, keep?: KeepTask): EngineMirror {
  const m = emptyMirror()
  for (const agent of snapshot.agents) m.agents.set(agent.name, agent)
  for (const task of snapshot.tasks) m.tasks.set(task.id, task)
  for (const turn of snapshot.turns) putTurn(m, turn)
  for (const request of snapshot.requests) putRequest(m, request)
  for (const item of snapshot.items) putItem(m, item)
  for (const message of snapshot.messages ?? []) if (recordOk('message', message)) putMessage(m, message)
  for (const schedule of snapshot.schedules ?? []) if (recordOk('schedule', schedule)) putSchedule(m, schedule)
  pruneTasks(m, keep)
  m.seq = snapshot.seq
  return m
}
// The shape of what the mirror reads from a frame, checked before any field is read: a frame that is not JSON of this
// shape (null, an event without its record, an item without its event) is ignored instead of throwing in onmessage.
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const RECORD_OK: Record<string, (record: Record<string, unknown>) => boolean> = {
  agent: r => typeof r.name === 'string',
  task: r => typeof r.id === 'number' && typeof r.status === 'string',
  turn: r => typeof r.id === 'number' && typeof r.agent === 'string',
  request: r => typeof r.id === 'number' && typeof r.agent === 'string' && typeof r.status === 'string',
  message: r => typeof r.id === 'number' && typeof r.to === 'string' && typeof r.status === 'string',
  schedule: r => typeof r.id === 'number' && typeof r.agent === 'string' && typeof r.enabled === 'boolean',
  conversation: r => typeof r.agent === 'string' && typeof r.used === 'number' && typeof r.lastUsedAt === 'number' && (r.title === undefined || typeof r.title === 'string'),
  item: r => typeof r.id === 'number' && typeof r.agent === 'string' && typeof r.turn === 'number' && isObject(r.event) && typeof r.event.type === 'string'
}
const recordOk = (type: string, record: unknown) => isObject(record) && RECORD_OK[type](record)
// Records of other types only move the cursor, so only seq and type matter for them.
export function eventOk(event: unknown): event is EngineEvent {
  return isObject(event) && typeof event.seq === 'number' && typeof event.type === 'string' && (!(event.type in RECORD_OK) || recordOk(event.type, event.record))
}
const SNAPSHOT_LISTS = { agents: 'agent', tasks: 'task', turns: 'turn', requests: 'request', items: 'item' } as const
export function snapshotOk(snapshot: unknown): snapshot is Snapshot {
  return isObject(snapshot) && typeof snapshot.seq === 'number' && Object.entries(SNAPSHOT_LISTS).every(([list, type]) => {
    const records = snapshot[list]
    return Array.isArray(records) && records.every(record => recordOk(type, record))
  })
}
// Every event carries its whole record; one already seen (a replay after a reconnection) changes nothing.
export function applyEngineEvent(m: EngineMirror, event: EngineEvent, keep?: KeepTask): EngineMirror {
  if (event.seq <= m.seq) return m
  if (event.type === 'agent') m.agents.set(event.record.name, event.record)
  else if (event.type === 'task') { m.tasks.set(event.record.id, event.record); pruneTasks(m, keep) }
  else if (event.type === 'turn') putTurn(m, event.record)
  else if (event.type === 'request') putRequest(m, event.record)
  else if (event.type === 'item') putItem(m, event.record)
  else if (event.type === 'message') putMessage(m, event.record)
  else if (event.type === 'schedule') putSchedule(m, event.record)
  m.seq = event.seq
  return m
}

// idle, working (a turn runs), waiting (it or a child of it waits for the person), missing (not in the engine).
export type EngineAgentState = 'idle' | 'working' | 'waiting' | 'missing'
function descends(m: EngineMirror, agent: string, root: string) {
  for (let name: string | undefined = agent, depth = 0; name && depth < 16; name = parentOf(m.agents.get(name)), depth++) if (name === root) return true
  return false
}
// The open sessions' processes of an agent, of every agent below it (delegated or invoked) and of the copy that answers
// its side question (renderer/engine/model.ts asideFork), each the root of a tree.
export const agentPids = (m: EngineMirror, name: string) => [...m.agents.values()].flatMap(agent => agent.pid && !agent.removed && (descends(m, agent.name, name) || !agent.parent && agent.name.replace(/--btw-\d+$/, '') === name) ? [agent.pid] : [])
// Whether the agent, or one below it, has a process, something to do now, or something to do later by itself (a queued or
// held message, a schedule): its folder is still needed.
export const agentHolds = (m: EngineMirror, name: string) => {
  const own = (agent: string) => descends(m, agent, name)
  return agentPids(m, name).length > 0 || [...m.agents.values()].some(agent => agent.busy && !agent.removed && own(agent.name)) || [...m.queued.values(), ...m.scheduled.values()].some(own)
    || waitingFor(m, name).length > 0 || [...m.tasks.values()].some(task => task.status === 'running' && (own(task.from) || own(task.to)))
}
const waitingFor = (m: EngineMirror, name: string) => [...m.pending.values()].filter(request => descends(m, request.agent, name))
export function agentState(m: EngineMirror, name: string | undefined): EngineAgentState {
  const agent = name ? m.agents.get(name) : undefined
  if (!name || !agent || agent.removed) return 'missing'
  if (waitingFor(m, name).length) return 'waiting'
  return agent.busy ? 'working' : 'idle'
}

// What `stcore check` shows of an agent card, instead of a screen: its state, what it waits for, its last turn and
// the text blocks of that turn. undefined mirror: the engine does not run.
export function engineSummary(m: EngineMirror | undefined, name: string | undefined, title: string): string[] {
  const card = `Agent card ${JSON.stringify(title)}`
  if (!m) return [`${card}: the agent engine is not running (an ask or a send to it starts it).`]
  const agent = name ? m.agents.get(name) : undefined
  if (!name || !agent || agent.removed) return [`${card}: its agent is not in the agent engine (the card has not started it yet).`]
  const model = agent.model ?? agent.status?.model
  const lines = [`${card} (engine agent, ${agent.adapter}${model ? `, model ${model}` : ''}): ${agentState(m, name)}`]
  const waiting = waitingFor(m, name)
  if (waiting.length) lines.push(`Waiting for the user: ${waiting.map(request => request.kind === 'approval' ? `approval of ${request.tool}` : request.kind === 'question' ? 'a question' : 'a secret').join(', ')}; the user answers it in the card.`)
  const tasks = [...m.tasks.values()].filter(task => task.to === name && task.status === 'running').length
  if (tasks) lines.push(`Tasks queued or running for it: ${tasks}`)
  const turn = m.lastTurn.get(name)
  if (!turn) return [...lines, 'No turn yet.']
  const why = turn.status === 'failed' || turn.status === 'interrupted' ? turn.text?.replace(/\s+/g, ' ').slice(0, 300) : undefined
  lines.push(`Last turn: ${turn.status}${why ? ` (${why})` : ''}`)
  const texts = (m.texts.get(name) ?? []).filter(each => each.turn === turn.id)
  lines.push('', texts.length ? 'Its text in that turn, latest last:' : 'No text yet in that turn.')
  for (const each of texts) lines.push('', ...each.text.split(/\r?\n/))
  return lines
}

// What an agent card receives from another card. Whom it is from is the engine's to say: the message goes with `origin`
// (engineOrigin) and the agent reads "[relay from=external origin="<title>" kind=...]", without the user's authority, and
// the text never runs as a command. This line adds only what the engine cannot know: how the answer goes back, and
// what the person did ask for or approve.
// file: a request the person made in a File card (an engine task; its observations go back with file_comment_add).
// component: an approved message of a component card (a send; nobody waits).
export function engineFrame(kind: 'ask' | 'send', from: string, body: string, origin: 'terminal' | 'file' | 'component' = 'terminal') {
  if (origin === 'file') return '[stcore kind=file] The user made this request in that staticCore File card. ' +
    'Work on it with the file tools of your stcore MCP server (file_info, file_read, file_comment_add), not the stcore CLI, and record each observation with file_comment_add and the request_id below. Your final message of this turn is kept as the answer to the request.\n' + body
  if (origin === 'component') return '[stcore kind=component] The user approved this message of that staticCore component card. ' +
    'Nobody waits for an answer; to read or act on the component use the component tools of your stcore MCP server (component_read, component_send), not the stcore CLI.\n' + body
  const how = kind === 'ask'
    ? 'That staticCore Terminal card is waiting for your answer: your final message of this turn goes back to it as the answer, so make it complete; do not reply through stcore.'
    : `Nobody waits for an answer; if one is needed, send it with the send tool of your stcore server to ${JSON.stringify(from)}.`
  return `[stcore kind=${kind}] ${how}\n${body}`
}
// A card's title as the engine takes it: one line, up to 100 characters.
export const engineOrigin = (title: string) => title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, 100) || 'staticCore'

export type EngineTarget = { port: number; token: string }
// The part of a WebSocket the client uses (the global one of Node and Electron; a fake one in tests).
export type EngineSocket = {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((message: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
}
export type EngineClientDeps = {
  // The engine as it runs now, or undefined when it does not run (never starts it).
  running(): Promise<EngineTarget> | undefined
  // Starts it when it does not run.
  start(): Promise<EngineTarget>
  socket?(url: string): EngineSocket
  retryMs?(attempt: number): number
}
// A refusal the engine answered (unknown agent, already settled...): final, unlike a connection that dropped.
export class EngineRefusal extends Error { constructor(readonly code: string, message: string) { super(message) } }
// What the dispatcher uses (EngineClient, or a fake in tests).
export type EngineLink = {
  readonly mirror: EngineMirror
  readonly connected: boolean
  // Connected to the engine (start: starting it first). false: it does not run, or did not answer in time.
  connect(start: boolean): Promise<boolean>
  command(command: Command): Promise<unknown>
  // settled gets the task once it ended, or undefined when the engine no longer has it (its state was replaced).
  watchTask(taskId: number, settled: (task: TaskRecord | undefined) => void): void
  // Called after the agents of the mirror changed.
  onAgents?: () => void
}
const OPEN = 1

export class EngineClient implements EngineLink {
  mirror = emptyMirror()
  onAgents?: () => void
  // The conversations of the agents' histories that changed (all of them after a snapshot), the last used last: they are
  // not kept in the mirror.
  onConversations?: (records: ConversationRecord[]) => void
  private phase: 'off' | 'connecting' | 'ready' = 'off'
  private socket?: EngineSocket
  private opening?: Promise<void>
  private calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private next = 1
  private watchers = new Map<number, (task: TaskRecord | undefined) => void>()
  private attempts = 0
  private retry?: ReturnType<typeof setTimeout>
  private closed = false
  // Snapshots applied so far, and the catch-up a subscribe waits for (see subscribe).
  private snapshots = 0
  private catching?: { ready(): boolean; done(error?: Error): void }
  private keep: KeepTask = id => this.watchers.has(id)
  constructor(private deps: EngineClientDeps) {}
  get connected() { return this.phase === 'ready' }
  // The engine started (engine:connect): connect now, so the first list already knows the agents.
  wake() { void this.connect(false).catch(() => {}) }
  async connect(start: boolean): Promise<boolean> {
    if (this.phase === 'ready') return true
    if (this.closed) return false
    if (!this.opening) {
      let target: Promise<EngineTarget> | undefined
      try { target = start ? this.deps.start() : this.deps.running() } catch (error) { if (start) throw error; return false }
      if (!target) return false
      const opening = this.open(target)
      this.opening = opening
      void opening.then(() => { if (this.opening === opening) this.opening = undefined }, () => { if (this.opening === opening) this.opening = undefined })
    }
    await this.opening
    return this.connected
  }
  command(command: Command): Promise<unknown> {
    return this.call('command', { commandId: randomUUID(), command }, command.type === 'task.cancel' ? CANCEL_TIMEOUT : CALL_TIMEOUT)
  }
  watchTask(taskId: number, settled: (task: TaskRecord | undefined) => void) {
    this.watchers.set(taskId, settled)
    this.settle(taskId)
  }
  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.watchers.clear()
    const socket = this.socket
    this.dropped(socket)
    socket?.close()
  }
  private async open(pending: Promise<EngineTarget>) {
    const target = await pending
    if (this.closed) throw new Error('O cliente do motor de agentes foi encerrado.')
    this.phase = 'connecting'
    const socket = (this.deps.socket ?? (url => new WebSocket(url) as unknown as EngineSocket))(`ws://127.0.0.1:${target.port}`)
    this.socket = socket
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('O motor de agentes não aceitou a conexão.')); socket.close(); this.dropped(socket) }, OPEN_TIMEOUT)
      socket.onopen = () => { clearTimeout(timer); resolve() }
      socket.onclose = () => { clearTimeout(timer); reject(new Error('O motor de agentes recusou a conexão.')); this.dropped(socket) }
      socket.onerror = () => {}
    })
    socket.onmessage = message => this.receive(socket, message.data)
    socket.onclose = () => this.dropped(socket)
    try {
      await this.call('auth', { token: target.token, protocol: ENGINE_PROTOCOL })
      // Only what came after the last event seen; a cursor the engine no longer reaches gets a snapshot instead.
      const cursor = this.mirror.seq
      const result = await this.subscribe(cursor ? { afterSequence: cursor } : {})
      if (result.mode === 'events' && result.seq < cursor) await this.subscribe({})
    } catch (error) { socket.close(); this.dropped(socket); throw error }
    if (this.socket !== socket) throw new Error('A conexão com o motor de agentes caiu.')
    this.phase = 'ready'
    this.attempts = 0
  }
  // The engine answers subscribe before the snapshot or the catch-up events it then sends (its server: "the answer
  // goes first"). Ready only once the mirror holds them up to the announced cursor, so that the first ask after a
  // connection never finds an empty mirror and refuses an agent that exists.
  private async subscribe(params: { afterSequence?: number }) {
    const snapshots = this.snapshots
    const result = await this.call('subscribe', params)
    if (!isObject(result) || typeof result.seq !== 'number' || (result.mode !== 'snapshot' && result.mode !== 'events')) throw new Error('O motor de agentes respondeu fora do protocolo.')
    const seq = result.seq
    await this.until(result.mode === 'snapshot' ? () => this.snapshots > snapshots : () => this.mirror.seq >= seq)
    return { mode: result.mode, seq }
  }
  private until(ready: () => boolean) {
    if (ready()) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const entry = { ready, done: (error?: Error) => { clearTimeout(timer); if (this.catching === entry) this.catching = undefined; if (error) reject(error); else resolve() } }
      const timer = setTimeout(() => entry.done(new Error('O motor de agentes não mandou o estado.')), CALL_TIMEOUT)
      this.catching = entry
    })
  }
  private call(method: string, params: unknown, timeout = CALL_TIMEOUT): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = this.socket
      if (!socket || socket.readyState !== OPEN) return reject(new Error('O motor de agentes não está conectado.'))
      const id = this.next++
      const timer = setTimeout(() => { this.calls.delete(id); reject(new Error('O motor de agentes não respondeu.')) }, timeout)
      this.calls.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  private receive(socket: EngineSocket, data: unknown) {
    if (this.socket !== socket) return
    let parsed: unknown
    try { parsed = JSON.parse(String(data)) } catch { return }
    if (!isObject(parsed)) return
    const frame = parsed as ServerFrame
    if ('stream' in frame) {
      // Deltas are not asked for; any other stream is a newer engine's.
      const item: unknown = frame.item
      if (frame.stream !== 'events' || !isObject(item)) return
      // Watched tasks survive the prune (keep) until settle hands them over.
      if (item.kind === 'snapshot') {
        if (!snapshotOk(item.snapshot)) return
        this.mirror = mirrorSnapshot(item.snapshot, this.keep)
        this.snapshots++
        for (const id of [...this.watchers.keys()]) this.settle(id, true)
        this.onAgents?.()
        this.onConversations?.(((item.snapshot.conversations ?? []) as unknown[]).filter((record): record is ConversationRecord => recordOk('conversation', record)).sort((a, b) => a.used - b.used))
      } else if (item.kind === 'event') {
        const event = item.event
        if (!eventOk(event)) return
        applyEngineEvent(this.mirror, event, this.keep)
        if (event.type === 'task') this.settle(event.record.id)
        else if (event.type === 'agent') this.onAgents?.()
        else if (event.type === 'conversation') this.onConversations?.([event.record])
      } else return
      if (this.catching?.ready()) this.catching.done()
    } else if (typeof frame.id === 'number') {
      const call = this.calls.get(frame.id)
      if (!call) return
      this.calls.delete(frame.id)
      clearTimeout(call.timer)
      if ('error' in frame) {
        const error: unknown = frame.error
        call.reject(isObject(error) ? new EngineRefusal(String(error.code), String(error.message)) : new EngineRefusal('unknown', 'O motor de agentes recusou sem dizer o motivo.'))
      } else call.resolve(frame.result)
    }
  }
  private settle(taskId: number, snapshot = false) {
    const watcher = this.watchers.get(taskId), task = this.mirror.tasks.get(taskId)
    if (!watcher || (task ? task.status === 'running' : !snapshot)) return
    this.watchers.delete(taskId)
    watcher(task)
  }
  private dropped(socket: EngineSocket | undefined) {
    if (!socket || this.socket !== socket) return
    this.socket = undefined
    this.phase = 'off'
    for (const call of this.calls.values()) { clearTimeout(call.timer); call.reject(new Error('A conexão com o motor de agentes caiu.')) }
    this.calls.clear()
    this.catching?.done(new Error('A conexão com o motor de agentes caiu.'))
    this.schedule()
  }
  // Back while the engine runs, or while a task is watched (the renderer starts the engine again when it died); the
  // same one socket at a time, from the cursor: nothing is applied twice, and each watcher is called once.
  private schedule() {
    if (this.closed || this.retry || (!this.watchers.size && !this.deps.running())) return
    const delay = this.deps.retryMs?.(this.attempts) ?? Math.min(5000, 500 * 2 ** this.attempts)
    this.attempts++
    this.retry = setTimeout(() => {
      this.retry = undefined
      void this.connect(false).then(ok => ok, () => false).then(ok => { if (!ok) this.schedule() })
    }, delay)
    this.retry.unref?.()
  }
}
