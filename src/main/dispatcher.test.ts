import { expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Requests } from './requests'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { EngineRefusal, type EngineLink } from './engine-client'
import { SessionRegistry } from './session-registry'
import { testAgent } from './test-agent'

function setup() {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe'), W = randomUUID()
  const [CARD, TERM, OLD, LOOSE, OTHER] = Array.from({ length: 5 }, () => randomUUID())
  const agent = testAgent(registry, W, CARD), shell = registry.createTerminal(W), loose = registry.createTerminal(W)
  const names: WorkspaceName[] = [{ nodeId: CARD, title: 'Agente', type: 'agent', engineAgent: 'agente-1' }, { nodeId: OTHER, title: 'Outro', type: 'agent', engineAgent: 'outro-1' },
    { nodeId: TERM, title: 'Servidor', type: 'terminal', sessionId: shell.id }, { nodeId: OLD, title: 'De ontem', type: 'terminal', sessionId: randomUUID() }, { nodeId: LOOSE, title: 'Solto', type: 'terminal', sessionId: loose.id }]
  requests.connections = (_origin, target) => target !== LOOSE
  requests.linkActivity = vi.fn()
  const state = { exited: false, prefilling: false, lastTypedAt: null, atPrompt: false, promptRevision: 2 }
  const terminals = {
    guard: (id: string) => id === shell.id ? { ...state } : undefined, write: vi.fn(), prefill: vi.fn(), submit: vi.fn(),
    inspect: async (id: string) => ({ sessionId: id, generation: 1, lines: ['PS C:\\> npm run dev', 'ready'], cols: 90, rows: 24, exited: state.exited, atPrompt: state.atPrompt, promptRevision: state.promptRevision })
  }
  const dispatcher = new Dispatcher(registry, requests, { names: () => names, terminals })
  return { registry, requests, dispatcher, agent, shell, state, terminals, TERM, call: (method: string, params: unknown) => dispatcher.rpc(agent, method, params), close: () => { dispatcher.close(); registry.close(); db.close() } }
}
it('lets an agent card list, type into and read a terminal connected to it, and no other', async () => {
  const t = setup()
  try {
    const states = async () => (await t.call('list', {}) as { title: string; type: string; state: string }[]).filter(row => row.type === 'terminal').map(row => [row.title, row.state])
    expect(await states()).toEqual([['Servidor', 'running'], ['De ontem', 'exited']])
    t.state.atPrompt = true
    expect((await states())[0]).toEqual(['Servidor', 'idle'])
    t.state.atPrompt = false
    // By its name, its node or its session.
    for (const target of ['Servidor', t.TERM, t.shell.id]) expect(await t.call('send', { target, text: 'q' })).toEqual({ atPrompt: false, promptRevision: 2 })
    expect(t.terminals.write.mock.calls).toEqual([[t.shell.id, 'q\r'], [t.shell.id, 'q\r'], [t.shell.id, 'q\r']])
    expect(await t.call('check', { target: 'Servidor' })).toMatchObject({ lines: ['PS C:\\> npm run dev', 'ready'], exited: false, promptRevision: 2 })
    expect(t.requests.linkActivity).toHaveBeenLastCalledWith(t.agent.id, t.TERM)
    for (const method of ['send', 'check']) {
      const input = (target: string) => ({ target, ...(method === 'send' ? { text: 'x' } : {}) })
      await expect(t.call(method, input('Solto'))).rejects.toThrow('Agente não está conectado a Solto')
      await expect(t.call(method, input('De ontem'))).rejects.toThrow('not running')
      await expect(t.call(method, input('Outro'))).rejects.toThrow('relay server, agent "outro-1"')
      await expect(t.call(method, input('nada'))).rejects.toThrow('Unknown target')
    }
    for (const text of ['a\x03', 'a\tb', 'é'.repeat(16385)]) await expect(t.call('send', { target: 'Servidor', text })).rejects.toThrow('plain text up to 32 KB')
    expect(t.terminals.write).toHaveBeenCalledTimes(3)
  } finally { t.close() }
})
it('records a request as attempted before its command leaves for the engine, and still takes its refusal', async () => {
  const t = setup()
  try {
    const COMP = randomUUID(), phases: string[] = []
    let refuse!: (error: Error) => void
    const command = vi.fn(() => { phases.push(t.requests.get(id).delivery_phase); return new Promise<unknown>((_, reject) => { refuse = reject }) })
    t.dispatcher.useEngine({ connected: true, connect: async () => true, mirror: { agents: new Map([[t.agent.engineAgent, {}]]) }, command, watchTask: vi.fn() } as unknown as EngineLink)
    const id: string = randomUUID()
    t.dispatcher.componentDispatch(t.agent.workspaceId, COMP, t.agent.id, 'oi', id)
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(1))
    expect(phases).toEqual(['attempted'])
    expect(t.dispatcher.componentDispatchState(id)).toBe('pending')
    refuse(new EngineRefusal('x', 'não'))
    await vi.waitFor(() => expect(t.requests.get(id)).toMatchObject({ outcome: 'failed', delivery_phase: 'failed', reason: 'engine_refused' }))
  } finally { t.close() }
})
it('serves only a conversation of the engine, and only its methods', async () => {
  const t = setup()
  try {
    for (const method of ['raw', 'reply', 'status', 'cancel', 'pause', 'hook.event', 'invocation.reserve', 'terminal.create', 'role.set', 'delivery.resolve', 'note.delete', 'file.propose'])
      await expect(t.call(method, {})).rejects.toThrow('Unknown RPC method')
    await expect(t.dispatcher.rpc(t.shell, 'list', {})).rejects.toThrow('Unknown RPC method')
  } finally { t.close() }
})
