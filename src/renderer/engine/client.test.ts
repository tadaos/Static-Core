import { afterEach, expect, it, vi } from 'vitest'
import type { AgentRecord, Command } from './protocol'

vi.mock('../api', () => ({ api: { engineConnect: async () => ({ port: 1, token: 't' }), engineAccess: async () => ({}) } }))
vi.mock('../card-title', () => ({ ipcMessage: String }))
vi.mock('../agent-count', () => ({ reportRequests: () => {} }))
afterEach(() => vi.unstubAllGlobals())

// An engine as the card sees it: an update in the middle of a turn waits for its end (pendingUpdate).
it('sends a change made in the middle of a turn once, shows a refusal until the choice changes, and asks beside', async () => {
  const sent: Command[] = []
  let push = (_change: Partial<AgentRecord>) => {}, ask = (_record: object) => {}
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    readyState = 1
    onopen?: () => void
    onmessage?: (message: { data: string }) => void
    seq = 1
    agent: AgentRecord = { name: 'ana', adapter: 'claude', busy: true, peers: ['user'] }
    constructor() { push = change => this.change(change); ask = record => this.ask(record); setTimeout(() => this.onopen?.()) }
    frame(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
    change(change: Partial<AgentRecord>) { this.agent = { ...this.agent, ...change }; this.frame({ stream: 'events', item: { kind: 'event', event: { seq: ++this.seq, ts: 1, type: 'agent', record: this.agent } } }) }
    other(record: AgentRecord) { this.frame({ stream: 'events', item: { kind: 'event', event: { seq: ++this.seq, ts: 1, type: 'agent', record } } }) }
    ask(record: object) { this.frame({ stream: 'events', item: { kind: 'event', event: { seq: ++this.seq, ts: 1, type: 'request', record } } }) }
    send(data: string) {
      const { id, method, params } = JSON.parse(data) as { id: number; method: string; params: { command: Command } }
      queueMicrotask(() => {
        if (method === 'subscribe') { this.frame({ id, result: { mode: 'snapshot', seq: 1 } }); return this.frame({ stream: 'events', item: { kind: 'snapshot', snapshot: { seq: 1, agents: [this.agent], messages: [], turns: [], requests: [], items: [], commands: [], conversations: [], tasks: [], schedules: [], models: [] } } }) }
        const command = method === 'command' ? params.command : undefined
        if (command) sent.push(command)
        if (command?.type === 'agent.update') {
          if (command.model === 'ruim') return this.frame({ id, error: { code: 'rejected', message: 'modelo recusado' } })
          this.change(this.agent.busy ? { pendingUpdate: { options: command.options as Record<string, unknown> } } : { options: command.options as Record<string, unknown> })
        }
        if (command?.type === 'agent.fork') { this.other({ name: command.agent.name, adapter: 'claude', busy: false, peers: [] }) }
        if (command?.type === 'models.refresh') return this.frame({ id, error: { code: 'rejected', message: 'spawn claude ENOENT' } })
        this.frame({ id, result: {} })
      })
    }
  })
  const { engine } = await import('./client')
  const types = () => sent.map(command => command.type).filter(type => type !== 'agent.add')
  const card = { name: 'ana', title: 'Ana', adapter: 'claude', cwd: 'p', node: 'n', canvas: 'w', conversation: 'c', current: true, peers: ['user'], options: { permissionMode: 'bypassPermissions' } }
  engine.want([card])
  await vi.waitFor(() => expect(engine.view().state.agents.get('ana')?.busy).toBe(true))
  await vi.waitFor(() => expect(types()).toEqual(['agent.update']))
  push({ status: { model: 'x' } })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(types()).toEqual(['agent.update'])
  push({ busy: false, pendingUpdate: undefined, options: { permissionMode: 'bypassPermissions' } })
  // A refusal is shown until the card asks for something else.
  engine.want([{ ...card, model: 'ruim' }])
  await vi.waitFor(() => expect(engine.view().refused.get('ana')).toBe('modelo recusado'))
  engine.want([card])
  await vi.waitFor(() => expect(engine.view().refused.size).toBe(0))
  // Another agent's card keeps its view while only this one changes.
  const ana = engine.viewOf('ana'), other = engine.viewOf('beto')
  push({ busy: true })
  expect(engine.viewOf('ana')).not.toBe(ana)
  expect(engine.viewOf('beto')).toBe(other)
  // Two side questions at once make one copy; whatever it asks is refused.
  sent.length = 0
  await Promise.all([engine.aside('ana', 'por quê?'), engine.aside('ana', 'e isto?')])
  expect(sent.map(command => command.type === 'message.send' ? command.to : command.type)).toEqual(['agent.fork', 'ana--btw-1', 'ana--btw-1'])
  await expect(engine.aside('ana', '/clear')).rejects.toThrow('comandos')
  sent.length = 0
  ask({ id: 7, ts: 1, agent: 'ana--btw-1', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} })
  await vi.waitFor(() => expect(sent).toMatchObject([{ type: 'request.resolve', requestId: 7, decision: { type: 'decline' } }]))
  // A list of models that did not come says why, and is asked for again only on request.
  sent.length = 0
  engine.wantModels('claude')
  await vi.waitFor(() => expect(engine.modelsError('claude')).toContain('ENOENT'))
  engine.wantModels('claude')
  expect(sent).toHaveLength(1)
  engine.wantModels('claude', true)
  await vi.waitFor(() => expect(sent).toHaveLength(2))
})
