import { afterEach, expect, it, vi } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine, startServer, type AgentAdapter, type SessionInput, type TurnResult } from 'staticrelay'
import { Store } from './store'
import { removeTemp } from './test-temp'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Conversations } from './conversations'
import { EngineAccess } from './engine-access'
import { EngineClient, applyEngineEvent } from './engine-client'
import { MAX_KEPT, MAX_RUNNING } from './engine-children'
import { invokedSettings, type InvokedView } from '../../packages/protocol/invoked'
import { conversation, delegations, desiredAgents, fromSnapshot, syncCommands, withAccess } from '../renderer/engine/model'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const each of cleanup.splice(0).reverse()) await each() })

// The real engine and its real server, in memory, with fake CLIs: a turn answers at once, or waits (a prompt with
// "espera") until it is let go or interrupted.
type Turn = { agent: string; prompt: string; end(result: TurnResult): void }
async function setup() {
  const turns: Turn[] = [], opened: SessionInput[] = []
  const adapter = (kind: string): AgentAdapter => ({
    kind, capabilities: { interrupt: true, approvals: true, planMode: true, modes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'], mcp: { stdio: true, http: true, userMcp: true } },
    open(input) {
      opened.push(input)
      let alive = true, current: Turn | undefined
      return {
        get alive() { return alive },
        runTurn: prompt => new Promise(resolve => {
          current = { agent: input.agent, prompt, end: resolve }
          turns.push(current)
          if (!prompt.split('\n').at(-1)!.includes('espera')) resolve({ text: `feito: ${prompt.split('\n').at(-1)}`, sessionId: 's' } as TurnResult)
        }),
        interrupt() { current?.end({ text: 'interrupted', isError: true, interrupted: true } as TurnResult) },
        close() { alive = false }
      } as ReturnType<AgentAdapter['open']>
    }
  })
  const workDir = mkdtempSync(join(tmpdir(), 'stcore-engine-'))
  cleanup.push(() => removeTemp(workDir))
  const engine = new Engine({ approvals: true, workDir })
  await engine.start()
  const server = await startServer(engine, { token: 'secret', adapters: { claude: () => adapter('claude'), codex: () => adapter('codex') } })
  const store = new Store(':memory:'), requests = new Requests(store.db), registry = new SessionRegistry('pipe')
  const W = store.create('w', process.cwd()).id, ANA = randomUUID(), BETO = randomUUID()
  const node = (id: string, title: string, engineAgent: string, adapter: string) => ({ id, type: 'agent', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title, engineAgent, adapter } })
  store.saveLayout(W, { nodes: [node(ANA, 'Revisora', 'ana-1', 'claude'), node(BETO, 'Beto', 'beto-1', 'codex')], edges: [{ id: 'e', source: ANA, target: BETO }] })
  requests.connections = edgeConnections(store, registry).connected
  const dispatcher = new Dispatcher(registry, requests, { names: workspaceId => store.workspace(workspaceId).layout.nodes.map(each => ({ nodeId: each.id, title: each.data.title, type: 'agent', engineAgent: each.data.engineAgent }) as WorkspaceName) })
  const conversations = registry.conversations = new Conversations(store)
  const access = new EngineAccess({ registry, secret: randomBytes(32), conversations: () => conversations.live(), server: () => ({ command: 'node', args: [] }) })
  access.grant()
  const target = Promise.resolve({ port: server.port, token: 'secret' })
  const client = new EngineClient({ running: () => target, start: () => target })
  dispatcher.useEngine(client)
  await client.connect(true)
  // As the renderer's sync does.
  const desired = desiredAgents([{ id: W, cwd: process.cwd(), layout: store.workspace(W).layout }], conversations.list())
  const sync = async (want = desired) => { for (const command of syncCommands(want, client.mirror.agents.values())) await client.command(command) }
  await sync()
  const rpc = (card: string, method: string, params: unknown = {}) => dispatcher.rpc(registry.engineSession(W, card)!, method, params) as Promise<InvokedView>
  const settled = (agent: string, state: string, card = ANA) => vi.waitFor(async () => { const row = await rpc(card, 'agent.status', { agent }); expect(row.state).toBe(state); return row })
  cleanup.push(async () => { client.close(); await dispatcher.close(); registry.close(); store.close(); await server.close(); await engine.stop() })
  return { engine, client, turns, opened, rpc, settled, sync, desired, ANA, BETO, dispatcher, registry, W, store, conversations, access }
}

it('starts an agent of the other provider, returns its answer and keeps its conversation', async () => {
  const t = await setup()
  const started = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'revise isto', model: 'gpt-x', effort: 'high' })
  expect(started).toMatchObject({ agent: 'ana-1--sub-1', provider: 'codex', model: 'gpt-x', task: 'revise isto' })
  expect((await t.settled(started.agent, 'completed')).result).toBe('feito: revise isto')
  const record = t.client.mirror.agents.get(started.agent)!
  // It talks to nobody but the person, and gets neither the card's server nor its credential.
  expect(record).toMatchObject({ adapter: 'codex', mode: 'approval-required', options: { effort: 'high' }, peers: ['user'], cwd: t.client.mirror.agents.get('ana-1')!.cwd })
  expect(record.mcpServers).toBeUndefined()
  // The renderer's sync leaves it alone while its card is there, and takes it out with the card.
  expect(syncCommands(t.desired, t.client.mirror.agents.values())).toEqual([])
  await t.rpc(t.ANA, 'agent.ask', { agent: started.agent, text: 'e isto?' })
  expect((await t.settled(started.agent, 'completed')).result).toBe('feito: e isto?')
  // What the card shows: one row for it, and in its conversation its parent as who asks.
  const state = fromSnapshot(t.engine.snapshot())
  expect(delegations(state, 'ana-1')).toMatchObject([{ agent: started.agent, from: 'ana-1', state: 'completed', task: { text: 'e isto?' } }])
  expect(delegations(state, 'beto-1')).toEqual([])
  expect(conversation(state, started.agent)[0]).toMatchObject({ kind: 'message', from: 'ana-1', origin: 'agent' })
  await t.sync(t.desired.slice(1))
  expect(t.client.mirror.agents.get(started.agent)?.removed).toBe(true)
})

it('lets an agent see and control only the agents it started itself', async () => {
  const t = await setup()
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'espera' })
  // The other card is even connected to this one: a connection gives nothing over its agents.
  for (const [method, params] of [['agent.status', { agent }], ['agent.cancel', { agent }], ['agent.ask', { agent, text: 'oi' }]] as const) await expect(t.rpc(t.BETO, method, params)).rejects.toThrow('not an agent you started')
  expect(await t.rpc(t.BETO, 'agent.status')).toEqual([])
  // Neither a card's agent, nor its parent, nor one the engine made itself under a name of that form.
  for (const other of ['beto-1', 'ana-1', 'nada']) await expect(t.rpc(t.ANA, 'agent.cancel', { agent: other })).rejects.toThrow('not an agent you started')
  t.client.mirror.agents.set('ana-1--sub-9', { name: 'ana-1--sub-9', adapter: 'claude', busy: false, parent: 'beto-1' })
  await expect(t.rpc(t.ANA, 'agent.status', { agent: 'ana-1--sub-9' })).rejects.toThrow('not an agent you started')
  // A Terminal has none of these methods, and the input cannot name another parent.
  await expect(t.dispatcher.rpc(t.registry.createTerminal(t.W), 'agent.status', {})).rejects.toThrow('Unknown RPC method')
  await expect(t.rpc(t.BETO, 'agent.spawn', { provider: 'claude', task: 'x', parent: 'ana-1' })).rejects.toThrow()
  expect(await t.rpc(t.ANA, 'agent.status')).toMatchObject([{ agent, state: 'running' }])
  expect(await t.rpc(t.ANA, 'agent.cancel', { agent })).toMatchObject({ state: 'cancelled' })
})

it('limits how many work at once, also for calls side by side, and puts the oldest idle one away', async () => {
  const t = await setup()
  const calls = await Promise.allSettled(Array.from({ length: MAX_RUNNING + 2 }, () => t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'espera' })))
  expect(calls.filter(call => call.status === 'fulfilled')).toHaveLength(MAX_RUNNING)
  expect(String((calls.find(call => call.status === 'rejected') as PromiseRejectedResult).reason)).toContain('the most allowed')
  await expect(t.rpc(t.ANA, 'agent.ask', { agent: 'ana-1--sub-1', text: 'x' })).rejects.toThrow('still working')
  // The limit is each card's own.
  await t.settled((await t.rpc(t.BETO, 'agent.spawn', { provider: 'claude', task: 'oi' })).agent, 'completed', t.BETO)
  for (let n = 1; n <= MAX_RUNNING; n++) await t.rpc(t.ANA, 'agent.cancel', { agent: `ana-1--sub-${n}` })
  for (let n = MAX_RUNNING + 1; n <= MAX_KEPT + 1; n++) await t.settled((await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'oi' })).agent, 'completed')
  expect(await t.rpc(t.ANA, 'agent.status')).toHaveLength(MAX_KEPT)
  expect(t.client.mirror.agents.get('ana-1--sub-1')?.removed).toBe(true)
  // Asked again, it comes back.
  await t.rpc(t.ANA, 'agent.ask', { agent: 'ana-1--sub-1', text: 'voltou' })
  expect((await t.settled('ana-1--sub-1', 'completed')).result).toBe('feito: voltou')
})

it('never gives more than the parent has, and follows it when it narrows', async () => {
  const claude = (permissionMode?: string, said?: string) => ({ name: 'a', adapter: 'claude', busy: true, options: { permissionMode }, ...(said ? { status: { permissionMode: said } } : {}) })
  const codex = (sandbox?: string, approvalPolicy?: string) => ({ name: 'a', adapter: 'codex', busy: true, options: { sandbox, approvalPolicy } })
  const mode = (parent: Parameters<typeof invokedSettings>[0], child: string) => invokedSettings(parent, child).mode
  expect([mode(claude(), 'codex'), mode(claude('acceptEdits'), 'codex'), mode(claude('acceptEdits'), 'claude'), mode(claude('auto'), 'codex'), mode(claude('bypassPermissions'), 'codex'), mode(claude('novo'), 'codex')])
    .toEqual(['approval-required', 'approval-required', 'auto-accept-edits', 'auto', 'full-access', 'approval-required'])
  // The CLI did not take the wide mode the card asks for; a parent that plans has children that plan.
  expect(mode(claude('bypassPermissions', 'default'), 'codex')).toBe('approval-required')
  expect(invokedSettings(claude('plan'), 'codex')).toEqual({ mode: 'approval-required', interaction: 'plan' })
  expect([mode(codex(), 'claude'), mode(codex('workspace-write'), 'claude'), mode(codex('danger-full-access', 'on-request'), 'claude'), mode(codex('danger-full-access', 'untrusted'), 'claude')])
    .toEqual(['approval-required', 'auto-accept-edits', 'full-access', 'approval-required'])

  // A Codex parent in plan mode, too.
  expect(invokedSettings({ ...codex('danger-full-access'), interaction: 'plan' }, 'claude')).toEqual({ mode: 'approval-required', interaction: 'plan' })

  const t = await setup()
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: 'bypassPermissions' } })
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'oi' })
  await t.settled(agent, 'completed')
  expect(t.client.mirror.agents.get(agent)?.mode).toBe('full-access')
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: null } })
  // Idle, it follows at once, by main alone.
  await vi.waitFor(() => expect(t.client.mirror.agents.get(agent)?.mode).toBe('approval-required'))
  await t.rpc(t.ANA, 'agent.ask', { agent, text: 'de novo' })
  await t.settled(agent, 'completed')
  expect(t.opened.filter(input => input.agent === agent).at(-1)?.mode).toBe('approval-required')
})

it('tells an agent card the name its relay knows a connected card by', async () => {
  const t = await setup()
  const rows = await t.rpc(t.BETO, 'list') as unknown as { title: string; relay?: string }[]
  expect(rows).toContainEqual(expect.objectContaining({ title: 'Revisora', relay: 'ana-1' }))
})

it('stops an agent at work that may do more than its parent now may, and goes on with the new permissions', async () => {
  const t = await setup()
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: 'acceptEdits' } })
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'claude', task: 'espera' })
  const other = (await t.rpc(t.BETO, 'agent.spawn', { provider: 'claude', task: 'espera' })).agent
  await vi.waitFor(() => expect(t.turns).toHaveLength(2))
  // Wider: nothing to stop.
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: 'bypassPermissions' } })
  await new Promise(resolve => setTimeout(resolve, 50))
  expect((await t.rpc(t.ANA, 'agent.status', { agent })).state).toBe('running')
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: 'plan' } })
  expect((await t.settled(agent, 'interrupted')).result).toContain('permissions were narrowed')
  await vi.waitFor(() => expect(t.client.mirror.agents.get(agent)).toMatchObject({ mode: 'approval-required', interaction: 'plan', busy: false }))
  expect(delegations(fromSnapshot(t.engine.snapshot()), 'ana-1')).toMatchObject([{ narrowed: true }])
  // Another card's is left alone.
  expect((await t.rpc(t.BETO, 'agent.status', { agent: other })).state).toBe('running')
  await t.rpc(t.ANA, 'agent.ask', { agent, text: 'segue' })
  expect((await t.settled(agent, 'completed')).result).toBe('feito: segue')
  expect(t.opened.filter(input => input.agent === agent).at(-1)?.interaction).toBe('plan')
  expect(delegations(fromSnapshot(t.engine.snapshot()), 'ana-1')[0].narrowed).toBeUndefined()
})

it('keeps the limit of those kept for calls side by side and for one that comes back', async () => {
  const t = await setup()
  const spawn = () => t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'oi' })
  for (let n = 0; n < MAX_KEPT; n++) await t.settled((await spawn()).agent, 'completed')
  // Three at once put three different ones away, and none fails.
  for (const { agent } of await Promise.all([spawn(), spawn(), spawn()])) await t.settled(agent, 'completed')
  const live = async () => (await t.rpc(t.ANA, 'agent.status') as unknown as InvokedView[]).map(row => row.agent)
  expect(await live()).toHaveLength(MAX_KEPT)
  expect(await live()).not.toContain('ana-1--sub-3')
  await t.rpc(t.ANA, 'agent.ask', { agent: 'ana-1--sub-1', text: 'voltou' })
  await t.settled('ana-1--sub-1', 'completed')
  expect(await live()).toHaveLength(MAX_KEPT)
  expect(await live()).not.toContain('ana-1--sub-4')
})

// The engine's own MCP server, as the CLI of that session reaches it.
const relay = async (input: SessionInput, method: string, params: object) => (await fetch(input.mcp!.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).text()

it('wakes the parent with the answer, says who asks, and leaves no schedules nor the last answer out', async () => {
  const t = await setup()
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: '/compact' })
  // It reads its parent as who asks, never the user, and the text runs as no command.
  await vi.waitFor(() => expect(t.turns[0]).toMatchObject({ agent, prompt: '[relay from=ana-1 kind=task]\n/compact' }))
  await t.settled(agent, 'completed')
  await vi.waitFor(() => expect(t.turns.find(turn => turn.agent === 'ana-1')?.prompt).toMatch(new RegExp(`^\\[relay from=${agent} kind=task_result\\][^]*feito: /compact`)))
  await vi.waitFor(() => expect(t.turns.filter(turn => turn.agent === 'ana-1')).toHaveLength(1))
  const child = t.opened.find(input => input.agent === agent)!, card = t.opened.find(input => input.agent === 'ana-1')!
  expect(await relay(card, 'tools/list', {})).toContain('schedule_message')
  const tools = await relay(child, 'tools/list', {})
  expect(tools).toContain('delegate'); expect(tools).not.toContain('schedule')
  for (let id = 1000; id < 1300; id++) applyEngineEvent(t.client.mirror, { seq: t.client.mirror.seq + 1, ts: 0, type: 'task', record: { id, from: 'user', to: 'beto-1', messageId: id, text: 'x', status: 'completed', createdAt: 0, delivered: true } })
  expect((await t.rpc(t.ANA, 'agent.status', { agent })).result).toBe('feito: /compact')
})

it('stops with the turn of its parent that started it', async () => {
  const t = await setup()
  await t.client.command({ type: 'message.send', to: 'ana-1', text: 'espera' })
  await vi.waitFor(() => expect(t.turns).toHaveLength(1))
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'espera' })
  await t.client.command({ type: 'turn.interrupt', agent: 'ana-1', tasks: true })
  await t.settled(agent, 'cancelled')
})

it('gives the children the engine makes none of the servers of the card', async () => {
  const t = await setup()
  const server = { type: 'stdio' as const, command: 'node', args: [], env: { STCORE_TOKEN: 'segredo' } }
  await t.sync(withAccess(t.desired, { 'ana-1': server, 'beto-1': server }))
  expect(syncCommands(withAccess(t.desired, { 'ana-1': server, 'beto-1': server }), t.client.mirror.agents.values())).toEqual([])
  await t.client.command({ type: 'message.send', to: 'ana-1', text: 'espera' })
  await vi.waitFor(() => expect(t.turns).toHaveLength(1))
  await relay(t.opened[0], 'tools/call', { name: 'delegate', arguments: { task: 'espera' } })
  await vi.waitFor(() => expect(t.opened).toHaveLength(2))
  expect(t.opened[0].mcpServers).toHaveProperty('stcore')
  expect(t.opened[1].mcpServers?.stcore).toBeUndefined()
  expect(JSON.stringify([...t.client.mirror.agents.values()].find(record => record.parent === 'ana-1'))).not.toContain('segredo')
})

it('holds a narrowing asked in the middle of the parent turn for its children at once, and a widening only when it has it', async () => {
  const t = await setup()
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: 'bypassPermissions' } })
  await t.client.command({ type: 'message.send', to: 'ana-1', text: 'espera' })
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'espera' })
  await vi.waitFor(() => expect(t.turns).toHaveLength(2))
  expect(t.client.mirror.agents.get(agent)?.mode).toBe('full-access')
  await t.client.command({ type: 'agent.update', name: 'ana-1', options: { permissionMode: null } })
  await t.settled(agent, 'interrupted')
  await vi.waitFor(() => expect(t.client.mirror.agents.get(agent)?.mode).toBe('approval-required'))
  // The parent's own turn still runs with what it began with.
  expect(t.client.mirror.agents.get('ana-1')).toMatchObject({ busy: true, options: { permissionMode: 'bypassPermissions' } })
  const next = await t.rpc(t.ANA, 'agent.spawn', { provider: 'claude', task: 'oi' })
  expect(t.client.mirror.agents.get(next.agent)?.mode).toBe('approval-required')
  const parent = { name: 'a', adapter: 'claude', busy: true, options: {} }
  expect(invokedSettings({ ...parent, pendingUpdate: { options: { permissionMode: 'bypassPermissions' } } }, 'codex').mode).toBe('approval-required')
  expect(invokedSettings({ ...parent, pendingUpdate: { options: { permissionMode: 'plan' } } }, 'codex').interaction).toBe('plan')
})

it('a conversation goes on when it leaves its card or changes it, with the agents it started; deleted, it goes with them', async () => {
  const t = await setup()
  const wanted = () => desiredAgents([{ id: t.W, cwd: process.cwd(), layout: t.store.workspace(t.W).layout }], t.conversations.list())
  const ana = t.conversations.current(t.W, t.ANA)!, session = t.registry.engineSession(t.W, t.ANA)!, record = (name: string) => t.client.mirror.agents.get(name)!
  await t.client.command({ type: 'message.send', to: 'ana-1', text: 'espera' })
  const { agent } = await t.rpc(t.ANA, 'agent.spawn', { provider: 'codex', task: 'espera' })
  // The card is closed in the middle of the turn: nothing is taken out, and what it started is still its own.
  const { layout } = t.store.workspace(t.W)
  t.store.saveLayout(t.W, { nodes: layout.nodes.filter(node => node.id !== t.ANA), edges: [] })
  await t.sync(wanted())
  expect([record('ana-1').busy, record('ana-1').peers, record(agent).busy]).toEqual([true, ['user'], true])
  expect(await t.dispatcher.rpc(session, 'agent.status', {})).toMatchObject([{ agent, state: 'running' }])
  await expect(t.rpc(t.BETO, 'agent.status', { agent })).rejects.toThrow('not an agent you started')
  await expect(t.dispatcher.rpc(session, 'list', {})).rejects.toThrow('in no card')
  // Onto the other card, still in the middle of it: the card's own conversation neither sees nor stops what it started.
  t.conversations.move(ana.id, t.BETO)
  await t.sync(wanted())
  expect(record('ana-1').busy).toBe(true)
  expect(t.registry.engineSession(t.W, t.BETO)).toBe(session)
  expect(await t.rpc(t.BETO, 'agent.status')).toMatchObject([{ agent }])
  t.conversations.setCurrent(t.conversations.list().find(each => each.engineAgent === 'beto-1')!.id)
  expect(await t.rpc(t.BETO, 'agent.status')).toEqual([])
  // Its turn over, it is out of the engine while its project is closed and comes back where it was.
  t.turns[0].end({ text: 'pronto', sessionId: 'sessao-ana' } as TurnResult)
  await vi.waitFor(() => expect(record('ana-1').sessionId).toBe('sessao-ana'))
  await t.sync([])
  expect(record('ana-1').removed).toBe(true)
  await t.sync(wanted())
  expect([record('ana-1').removed, record('ana-1').sessionId]).toEqual([undefined, 'sessao-ana'])
  t.conversations.remove(ana.id); t.access.forget(ana.id)
  await t.sync(wanted())
  expect([record('ana-1').removed, session.active]).toEqual([true, false])
})
