import { describe, expect, it } from 'vitest'
import { agentQueue, agentTerminal, deliveryQueueState, NO_AGENT } from './agent-queue'
import { Requests } from './requests'
import { DatabaseSync } from 'node:sqlite'
import { SessionRegistry } from './session-registry'
import type { Request } from './requests'
import type { Inspection } from './terminals'

const WORKSPACE = '00000000-0000-4000-8000-000000000001', CONVERSATION = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b'
const row = (id: string, target: string): Request => ({ id, origin: 'origin', target, body: 'x', body_hash: 'x', delivery_state: 'queued', outcome: 'pending', reason: null, result: null, late_result: null, turn: null, candidate: null, created_at: 1 })
function setup() {
  const registry = new SessionRegistry('\\\\.\\pipe\\test'), rows: Request[] = []
  const requests = { list: (actor?: string) => rows.filter(row => row.origin === actor || row.target === actor), get: (id: string) => { const found = rows.find(row => row.id === id); if (!found) throw new Error('Pedido inexistente'); return found } }
  const queue = agentQueue({ registry, requests, delivery: () => ({ enabled: true, reason: null }) })
  const shell = registry.create(WORKSPACE, 'pwsh')
  // Reserved, then started and confirmed by SessionStart, as the invocation service and the dispatcher do.
  const run = (provider: 'claude' | 'codex' = 'claude') => { const agent = registry.reserveInvocation(shell.id, provider, 'C:\\repo'); return { agent, start: () => { agent.invocationState = 'running'; registry.invocationStarted(agent.id); registry.bind(agent.id, CONVERSATION) } } }
  return { registry, rows, queue, shell, run }
}

describe('queue(cardId) by the card\'s current agent (L4.4 F3)', () => {
  it('keeps both projections starting when SessionStart arrives before started, then active only after running', () => {
    const { registry, queue, shell, run } = setup()
    const { agent } = run('codex')
    const db = new DatabaseSync(':memory:'), requests = new Requests(db)
    const binding = { workspaceId: WORKSPACE, nodeId: CONVERSATION, cardId: shell.id, agentId: agent.id, generation: agent.generation }
    const state = () => deliveryQueueState(requests, WORKSPACE, CONVERSATION, { agent, binding }).agent?.state
    try {
      registry.bind(agent.id, CONVERSATION)
      expect(queue.snapshot(shell.id).agent?.state).toBe('starting')
      expect(state()).toBe('starting')
      agent.invocationState = 'running'
      registry.invocationStarted(agent.id)
      expect(queue.snapshot(shell.id).agent?.state).toBe('active')
      expect(state()).toBe('active')
    } finally { db.close() }
  })
  it('an idle shell has no agent, no requests and delivery off, as its normal state; an ended one says so', () => {
    const { registry, queue, shell } = setup()
    expect(queue.snapshot(shell.id)).toEqual({ agent: null, paused: false, requests: [], delivery: { enabled: false, reason: NO_AGENT } })
    expect(() => queue.agent(shell.id, shell.id)).toThrow('agent_changed')
    registry.revoke(shell.id)
    expect(queue.snapshot(shell.id).delivery.reason).toBe('Sessão encerrada.')
  })
  it('an invocation is starting until started and SessionStart, its own requests only, delivery gated on eligibility and pause', () => {
    const { registry, rows, queue, shell, run } = setup()
    const { agent, start } = run()
    rows.push(row('mine', agent.id), row('shell', shell.id), row('sent', 'other'))
    rows[2].origin = agent.id
    const starting = queue.snapshot(shell.id)
    expect(starting.agent).toEqual({ invocationId: agent.id, generation: agent.generation, provider: 'claude', state: 'starting', version: null })
    expect(starting.requests.map(request => request.id)).toEqual(['mine'])
    // The provider gates said yes; not eligible before started + SessionStart.
    expect(starting.delivery).toEqual({ enabled: false, reason: 'Aguardando o hook SessionStart do agente.' })
    start()
    expect(queue.snapshot(shell.id)).toMatchObject({ agent: { state: 'active' }, delivery: { enabled: true } })
    agent.paused = true
    expect(queue.snapshot(shell.id)).toMatchObject({ paused: true, delivery: { enabled: false, reason: 'Entregas pausadas.' } })
    // The snapshot contains neither credentials nor the invocation's working directory.
    const text = JSON.stringify(queue.snapshot(shell.id))
    expect(text).not.toContain(agent.token)
    expect(text).not.toContain('C:\\\\repo')
  })
  it('actions name the agent seen: another agent, or none, refuses them with agent_changed; a row of another Fila is refused', () => {
    const { registry, rows, queue, shell, run } = setup()
    const first = run().agent
    rows.push(row('old', first.id), row('shell', shell.id))
    expect(queue.row(shell.id, first.id, 'old').id).toBe('old')
    expect(() => queue.row(shell.id, first.id, 'shell')).toThrow('Pedido não pertence a esta fila')
    registry.revoke(first.id)
    expect(() => queue.row(shell.id, first.id, 'old')).toThrow('agent_changed')
    const second = run('codex').agent
    expect(() => queue.agent(shell.id, first.id)).toThrow('agent_changed')
    expect(queue.agent(shell.id, second.id)).toBe(second)
    // The earlier agent's history stays in the database, out of the new agent's Fila.
    expect(queue.snapshot(shell.id)).toMatchObject({ agent: { invocationId: second.id, provider: 'codex' }, requests: [] })
  })
  it('a legacy agent card is its own agent', () => {
    const { registry, queue } = setup()
    const legacy = registry.create(WORKSPACE, 'claude', { version: '2.1.305' })
    expect(queue.snapshot(legacy.id).agent).toEqual({ invocationId: legacy.id, generation: 1, provider: 'claude', state: 'starting', version: '2.1.305' })
    registry.bind(legacy.id, CONVERSATION)
    expect(queue.snapshot(legacy.id).agent?.state).toBe('active')
    expect(queue.agent(legacy.id, legacy.id)).toBe(legacy)
  })
})

describe('the agent\'s screen is its shell\'s PTY while it is the current invocation', () => {
  const screen = (sessionId: string, generation: number): Inspection => ({ sessionId, generation, seq: 1, exited: false, lines: [], cursor: { x: 0, y: 0 }, cols: 80, rows: 24, bracketedPaste: true, altScreen: true, lastHumanInputAt: null, lastOutputAt: 0 } as unknown as Inspection)
  it('maps inspect and write to the shell with the invocation\'s generation; ended or replaced, none', async () => {
    const { registry, shell, run } = setup()
    const writes: [string, string][] = []
    let gate: Promise<void> = Promise.resolve()
    const inspected: Array<{id:string;options?:{styled?:number[]}}> = []
    const terminals = { inspect: async (id: string, options?:{styled?:number[]}) => { inspected.push({id,options}); await gate; return screen(id, registry.get(id).generation) }, write: (id: string, data: string) => { writes.push([id, data]) } }
    const agents = agentTerminal(registry, terminals)
    const { agent } = run()
    agent.generation = 7
    expect(await agents.inspect(agent.id, {styled:[2,3]})).toMatchObject({ sessionId: agent.id, generation: 7, exited: false })
    expect(inspected[0]).toEqual({id:shell.id,options:{styled:[2,3]}})
    agents.write(agent.id, 'x')
    expect(writes).toEqual([[shell.id, 'x']])
    // Ended while the inspection was in flight: exited, and a generation no delivery holds.
    let release!: () => void
    gate = new Promise(resolve => { release = resolve })
    const pending = agents.inspect(agent.id)
    registry.revoke(agent.id)
    release()
    expect(await pending).toMatchObject({ generation: -1, exited: true })
    await expect(agents.inspect(agent.id)).rejects.toThrow('agent_changed')
    expect(() => agents.write(agent.id, 'y')).toThrow('agent_changed')
    expect(writes).toHaveLength(1)
    // A legacy agent card is its own PTY.
    const legacy = registry.create(WORKSPACE, 'claude')
    expect(await agents.inspect(legacy.id)).toMatchObject({ sessionId: legacy.id, generation: 1 })
  })
})
