import { afterEach, expect, it, vi } from 'vitest'
import type { AgentRecord, Command } from './protocol'

vi.mock('../api', () => ({ api: { engineConnect: async () => ({ port: 1, token: 't' }), engineAccess: async () => ({}) } }))
vi.mock('../card-title', () => ({ ipcMessage: String }))
vi.mock('../agent-count', () => ({ reportRequests: () => {} }))
afterEach(() => vi.unstubAllGlobals())

// An engine as the card sees it: it refuses an update in the middle of a turn, and with messages in the queue the next
// turn starts before anything a client sends at the end of the last one.
it('applies a change made in the middle of a turn with a queue, once asked to, and lets the queue go on', async () => {
  const sent: Command[] = []
  let push = (_change: Partial<AgentRecord>) => {}
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    readyState = 1
    onopen?: () => void
    onmessage?: (message: { data: string }) => void
    seq = 1
    agent: AgentRecord = { name: 'ana', adapter: 'claude', busy: true, peers: ['user'] }
    constructor() { push = change => this.change(change); setTimeout(() => this.onopen?.()) }
    frame(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
    change(change: Partial<AgentRecord>) { this.agent = { ...this.agent, ...change }; this.frame({ stream: 'events', item: { kind: 'event', event: { seq: ++this.seq, ts: 1, type: 'agent', record: this.agent } } }) }
    send(data: string) {
      const { id, method, params } = JSON.parse(data) as { id: number; method: string; params: { command: Command } }
      queueMicrotask(() => {
        if (method === 'subscribe') { this.frame({ id, result: { mode: 'snapshot', seq: 1 } }); return this.frame({ stream: 'events', item: { kind: 'snapshot', snapshot: { seq: 1, agents: [this.agent], messages: [], turns: [], requests: [], items: [], commands: [], conversations: [], tasks: [], schedules: [], models: [] } } }) }
        const command = method === 'command' ? params.command : undefined
        if (command) sent.push(command)
        if (command?.type === 'agent.update') {
          if (command.model === 'ruim') return this.frame({ id, error: { code: 'rejected', message: 'modelo recusado' } })
          if (this.agent.busy) return this.frame({ id, error: { code: 'rejected', message: 'ana is unknown or in the middle of a turn' } })
          this.change({ options: command.options as Record<string, unknown> })
        }
        if (command?.type === 'turn.interrupt') this.change({ held: true })
        if (command?.type === 'agent.resume') this.change({ held: undefined })
        this.frame({ id, result: {} })
      })
    }
  })
  const { engine } = await import('./client')
  const types = () => sent.map(command => command.type).filter(type => type !== 'agent.add')
  const card = { name: 'ana', title: 'Ana', adapter: 'claude', cwd: 'p', node: 'n', peers: ['user'], options: { permissionMode: 'bypassPermissions' } }
  engine.want([card])
  await vi.waitFor(() => expect(engine.view().state.agents.get('ana')?.busy).toBe(true))
  // The turn ends and the next of the queue starts at once: the update comes too late, which is no refusal to show.
  push({ busy: false }); push({ busy: true })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(engine.view().state.agents.get('ana')?.options).toBeUndefined()
  expect(engine.view().refused.size).toBe(0)
  sent.length = 0
  await engine.applyNow('ana')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(types()).toEqual(['turn.interrupt'])
  push({ busy: false })
  await vi.waitFor(() => expect(types()).toEqual(['turn.interrupt', 'agent.update', 'agent.resume']))
  expect(engine.view().state.agents.get('ana')).toMatchObject({ options: { permissionMode: 'bypassPermissions' }, busy: false })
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
})
