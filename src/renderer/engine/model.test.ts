import { describe, expect, it } from 'vitest'
import type { Layout } from '../../../packages/protocol'
import type { Conversation } from '../../../packages/protocol/conversations'
import { EXPLAIN_MAX, PAGE, explainQuestion, agentCost, agentData, agentName, activity, agentPhase, applyEvent, approvalTitle, approvalView, asideFork, asideOf, cardAgent, childLabel, commandMatches, concerned, conversation, conversationPage, conversationRows, conversationStates, delegations, descendants, desiredAgents, doingLine, duration, emptyState, failureText, fromSnapshot, lineage, lineageCount, lineageSpent, moveBefore, nativeSubagents, pendingRequests, queue, requestSummary, rows, statusView, subagentConversation, syncCommands, toolView, unapplied, unappliedPermission, withAccess } from './model'
import type { AgentRecord, Command, EngineEvent, ItemRecord, Snapshot, ToolDetail } from './protocol'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const node = (n: number, type: string, data: Record<string, unknown> = {}) => ({ id: uuid(n), type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: `Card ${n}`, ...data } })
const card = (n: number, name: string, data: Record<string, unknown> = {}) => node(n, 'agent', { engineAgent: name, adapter: 'claude', ...data })
const edge = (a: number, b: number) => ({ id: `${a}-${b}`, source: uuid(a), target: uuid(b) })
const record = (name: string, more: Partial<AgentRecord> = {}): AgentRecord => ({ name, adapter: 'claude', busy: false, peers: ['user'], ...more })
// The conversations main makes of these layouts (contrato 6.10): one per card, with the card's own data.
const seeds = (workspaces: { id?: string; layout: Layout }[]): Conversation[] => workspaces.flatMap(({ id = 'w', layout }) => layout.nodes.flatMap(node => { const data = node.type === 'agent' ? agentData(node.data) : undefined; return data ? [{ ...data, id: `c-${data.engineAgent}`, workspaceId: id, nodeId: node.id, current: true, title: null, createdAt: 1, usedAt: null }] : [] }))
const wanted = (workspaces: { id?: string; cwd: string; closed?: boolean; layout: Layout }[]) => desiredAgents(workspaces.map(each => ({ id: 'w', ...each })), seeds(workspaces))
// The records of a snapshot an engine from 0.7 on always sends, empty.
const NEW = { conversations: [], tasks: [], schedules: [], models: [] }
const stateOf = (more: Partial<Snapshot>) => fromSnapshot({ seq: 1, agents: [], messages: [], turns: [], requests: [], items: [], commands: [], ...NEW, ...more })

describe('agent names and data', () => {
  it('makes an engine name from the title and the node id', () => {
    expect(agentName('Revisão de Código #2', 'abcdef12-3456-4000-8000-000000000000')).toBe('revisao-de-codigo-2-abcdef')
    expect(agentName('★', uuid(7))).toBe('agente-000000')
    expect(agentName('x'.repeat(60), uuid(7))).toMatch(/^x{24}-000000$/)
  })
  it('reads the card data, refusing a name the engine would not take', () => {
    expect(agentData({ title: 'A', engineAgent: 'ana-1', adapter: 'codex', model: ' gpt ', role: '' })).toEqual({ engineAgent: 'ana-1', adapter: 'codex', model: 'gpt' })
    expect(agentData({ engineAgent: 'ana-1' })).toEqual({ engineAgent: 'ana-1', adapter: 'claude' })
    expect(agentData({ engineAgent: 'ana 1' })).toBeUndefined()
    expect(agentData({})).toBeUndefined()
  })
  it('reads only the options of the card\'s own CLI', () => {
    const data = { engineAgent: 'ana', effort: 'high', permissionMode: 'plan', sandbox: 'workspace-write', approvalPolicy: ' ' }
    expect(agentData(data)?.options).toEqual({ effort: 'high', permissionMode: 'plan' })
    expect(agentData({ ...data, adapter: 'codex' })?.options).toEqual({ effort: 'high', sandbox: 'workspace-write' })
    expect(agentData({ engineAgent: 'ana', effort: 3 })).toEqual({ engineAgent: 'ana', adapter: 'claude' })
  })
})

describe('the agents the canvas asks for', () => {
  const layout: Layout = { nodes: [card(1, 'ana', { role: 'coordena' }), card(2, 'beto', { adapter: 'codex' }), card(3, 'caio'), node(4, 'note')], edges: [edge(2, 1), edge(1, 4), edge(3, 4)] }
  it('takes peers from the connections between agent cards, in either direction', () => {
    expect(wanted([{ id: 'w', cwd: 'C:\\p', layout }])).toEqual([
      { name: 'ana', title: 'Card 1', canvas: 'w', conversation: `c-${['ana', 'beto', 'caio'][1 - 1]}`, node: uuid(1), current: true, adapter: 'claude', role: 'coordena', cwd: 'C:\\p', peers: ['beto', 'user'] },
      { name: 'beto', title: 'Card 2', canvas: 'w', conversation: `c-${['ana', 'beto', 'caio'][2 - 1]}`, node: uuid(2), current: true, adapter: 'codex', cwd: 'C:\\p', peers: ['ana', 'user'] },
      { name: 'caio', title: 'Card 3', canvas: 'w', conversation: `c-${['ana', 'beto', 'caio'][3 - 1]}`, node: uuid(3), current: true, adapter: 'claude', cwd: 'C:\\p', peers: ['user'] }
    ])
  })
  it('keeps every conversation of a project, and lets a card\'s reach the one each connected card shows', () => {
    const [ana, beto, caio] = seeds([{ layout }]), more = (id: string, nodeId: string | null) => ({ ...beto, id, engineAgent: id, nodeId, current: false, cwd: 'D:\\c' })
    const found = desiredAgents([{ id: 'w', cwd: 'p', layout }], [ana, { ...beto, current: false }, more('bia', uuid(2)), { ...more('bel', uuid(2)), current: true }, more('solta', null), caio])
    expect(found.map(({ name, node, title, cwd, peers }) => [name, node, title, cwd, peers.join()])).toEqual([['ana', uuid(1), 'Card 1', 'p', 'bel,user'], ['beto', uuid(2), 'Card 2', 'p', 'ana,user'], ['bia', uuid(2), 'Card 2', 'D:\\c', 'ana,user'], ['bel', uuid(2), 'Card 2', 'D:\\c', 'ana,user'],
      ['solta', null, 'Conversa sem card', 'D:\\c', 'user'], ['caio', uuid(3), 'Card 3', 'p', 'user']])
  })
  it('leaves out closed projects', () => {
    const other: Layout = { nodes: [card(6, 'dora')], edges: [] }
    expect(wanted([{ id: 'a', cwd: 'a', layout }, { id: 'b', cwd: 'b', layout: other }, { id: 'c', cwd: 'c', closed: true, layout: { nodes: [card(7, 'eva')], edges: [] } }]).map(agent => agent.name)).toEqual(['ana', 'beto', 'caio', 'dora'])
  })
  it('tells the engine only what differs', () => {
    const desired = wanted([{ cwd: 'C:\\p', layout }])
    expect(syncCommands(desired, [])).toEqual(desired.map(({ title: _title, canvas: _canvas, conversation: _conversation, node: _node, current: _current, ...agent }) => ({ type: 'agent.add', agent })))
    expect(JSON.stringify(syncCommands(desired, []))).not.toMatch(/title|workspace|canvas|node/)
    const engine = [record('ana', { role: 'coordena', peers: ['user', 'beto'], cwd: 'c:/other/form' }), record('beto', { adapter: 'codex', peers: ['user'] }), record('caio', { model: 'old', sessionId: 's' }), record('zed'), record('gone', { removed: true })]
    expect(syncCommands(desired, engine)).toEqual([
      { type: 'agent.remove', name: 'zed' },
      { type: 'agent.setPeers', name: 'beto', peers: ['ana', 'user'] },
      { type: 'agent.update', name: 'caio', model: null }
    ])
    // In step: nothing to say (which also ends the sync the engine's own events restart).
    const inStep = desired.map(agent => record(agent.name, { adapter: agent.adapter, role: agent.role, peers: agent.peers }))
    expect(syncCommands(desired, inStep)).toEqual([])
  })
  it('updates model, role and options of the same CLI, keeping the conversation, also in the middle of a turn', () => {
    const want = (data: Record<string, unknown>) => wanted([{ cwd: 'p', layout: { nodes: [card(1, 'ana', data)], edges: [] } }])
    expect(syncCommands(want({ model: 'haiku', role: 'revisa', effort: 'high' }), [record('ana', { model: 'sonnet', sessionId: 's' })])).toEqual([
      { type: 'agent.update', name: 'ana', model: 'haiku', role: 'revisa', options: { effort: 'high' } }
    ])
    // Only the card's options are compared; one cleared on the card is taken out of the engine's.
    const engine = record('ana', { options: { effort: 'high', permissionMode: 'plan', isolated: true } })
    expect(syncCommands(want({ effort: 'high', permissionMode: 'plan' }), [engine])).toEqual([])
    expect(syncCommands(want({ effort: 'low' }), [engine])).toEqual([{ type: 'agent.update', name: 'ana', options: { effort: 'low', permissionMode: null } }])
    // In the middle of a turn the engine keeps it for the end: sent once, and again only for another choice.
    const update = { type: 'agent.update', name: 'ana', options: { effort: 'low', permissionMode: null } }
    expect(syncCommands(want({ effort: 'low' }), [{ ...engine, busy: true }])).toEqual([update])
    const deferred = { ...engine, busy: true, model: 'old', pendingUpdate: { model: null, options: { effort: 'low', isolated: true } } }
    expect(syncCommands(want({ effort: 'low' }), [deferred])).toEqual([])
    expect(syncCommands(want({ model: 'old', effort: 'low' }), [deferred])).toEqual([{ type: 'agent.update', name: 'ana', model: 'old' }])
  })
  it('starts a new conversation when the card changes to another CLI, also over a removed record', () => {
    const [ana] = wanted([{ cwd: 'p', layout: { nodes: [card(1, 'ana', { adapter: 'codex' })], edges: [] } }])
    expect(syncCommands([ana], [record('ana', { sessionId: 's-1' })]).map(command => command.type)).toEqual(['agent.remove', 'agent.add', 'session.reset'])
    expect(syncCommands([ana], [record('ana', { sessionId: 's-1', removed: true })]).map(command => command.type)).toEqual(['agent.add', 'session.reset'])
    // Not under a turn: it would be lost.
    expect(syncCommands([ana], [record('ana', { sessionId: 's-1', busy: true })])).toEqual([])
    expect(syncCommands([ana], [record('ana', { removed: true })]).map(command => command.type)).toEqual(['agent.add'])
  })
})

describe('the engine state and one agent\'s conversation', () => {
  const snapshot: Snapshot = { seq: 3, ...NEW, commands: [{ agent: 'ana', commands: [{ name: 'compact' }] }], agents: [record('ana', { busy: true })], turns: [{ id: 1, agent: 'ana', messageId: 1, status: 'running', startedAt: 100 }], requests: [], items: [],
    messages: [{ id: 1, ts: 100, from: 'user', to: 'ana', kind: 'ask', text: 'oi', status: 'started', turn: 1 }] }
  const events: EngineEvent[] = [
    { seq: 4, ts: 110, type: 'item', record: { id: 1, ts: 110, agent: 'ana', turn: 1, event: { type: 'text', text: 'vou ver' } } },
    { seq: 5, ts: 120, type: 'item', record: { id: 2, ts: 120, agent: 'ana', turn: 1, event: { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } } } },
    { seq: 6, ts: 120, type: 'request', record: { id: 1, ts: 120, agent: 'ana', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: { command: 'ls' } } },
    { seq: 7, ts: 125, type: 'message', record: { id: 2, ts: 125, from: 'beto', to: 'ana', kind: 'send', text: 'fila', status: 'queued' } },
    { seq: 8, ts: 130, type: 'request', record: { id: 1, ts: 120, agent: 'ana', turn: 1, status: 'resolved', kind: 'approval', tool: 'Bash', input: { command: 'ls' }, decision: { type: 'decline' } } },
    { seq: 9, ts: 131, type: 'item', record: { id: 3, ts: 131, agent: 'ana', turn: 1, event: { type: 'tool_result', id: 't', isError: true, text: 'negado' } } },
    { seq: 10, ts: 132, type: 'item', record: { id: 4, ts: 132, agent: 'beto', turn: 2, event: { type: 'text', text: 'de outro agente' } } },
    { seq: 11, ts: 140, type: 'turn', record: { id: 1, agent: 'ana', messageId: 1, status: 'failed', startedAt: 100, endedAt: 140, text: 'caiu', failure: { kind: 'transport', sessionReusable: true } } },
    { seq: 12, ts: 140, type: 'agent', record: record('ana') },
    { seq: 13, ts: 150, type: 'message', record: { id: 3, ts: 150, from: 'ana', to: 'user', kind: 'send', text: 'aviso', status: 'delivered' } },
    { seq: 14, ts: 160, type: 'message', record: { id: 4, ts: 160, from: 'user', to: 'ana', kind: 'ask', text: '', status: 'rejected', reason: 'turn budget' } }
  ]
  it('applies each event once, whatever is repeated or comes again after a reconnection', () => {
    let state = fromSnapshot(snapshot)
    expect(agentPhase(state, 'ana', true)).toBe('working')
    for (const event of events.slice(0, 3)) state = applyEvent(state, event)
    expect(agentPhase(state, 'ana', true)).toBe('waiting')
    const before = state
    expect(applyEvent(state, events[1])).toBe(before)
    for (const event of [...events.slice(1), ...events]) state = applyEvent(state, event)
    expect(state.seq).toBe(14)
    expect(state.requests.get(1)).toMatchObject({ status: 'resolved' })
    expect(agentPhase(state, 'ana', true)).toBe('idle')
    expect(agentPhase(state, 'ana', false)).toBe('offline')
    expect(agentPhase(state, 'nobody', true)).toBe('starting')
  })
  it('lists the conversation in the order things happened', () => {
    const state = events.reduce(applyEvent, fromSnapshot(snapshot))
    expect(conversation(state, 'ana').map(entry => [entry.kind, 'text' in entry ? entry.text : 'request' in entry ? entry.request.status : entry.name])).toEqual([
      ['message', 'oi'], ['said', 'vou ver'], ['tool', 'Bash'], ['request', 'resolved'], ['problem', 'caiu'], ['said', 'aviso'], ['problem', 'Mensagem recusada: turn budget']
    ])
    // The call carries its own result; what waits in the queue is apart.
    expect(conversation(state, 'ana').find(entry => entry.kind === 'tool')).toMatchObject({ running: false, result: { isError: true, text: 'negado' } })
    expect(queue(state, 'ana').map(message => message.text)).toEqual(['fila'])
    expect(conversation(state, 'ana', 2)).toHaveLength(2)
    expect(conversation(emptyState(), 'ana')).toEqual([])
    expect(conversation(state, '')).toEqual([])
  })
  it('keeps each agent\'s commands, and goes past a kind of record it does not know', () => {
    let state = fromSnapshot(snapshot)
    expect(state.commands.get('ana')).toEqual([{ name: 'compact' }])
    state = applyEvent(state, { seq: 4, ts: 1, type: 'commands', record: { agent: 'ana', commands: [{ name: 'clear' }, { name: 'context', description: 'Mostra o contexto' }] } })
    expect(state.commands.get('ana')?.map(command => command.name)).toEqual(['clear', 'context'])
    const next = applyEvent(state, { seq: 5, ts: 2, type: 'novidade', record: { id: 1 } } as unknown as EngineEvent)
    expect(next.seq).toBe(5)
    expect(next.agents).toBe(state.agents)
    // A snapshot of an engine from before the commands record.
    expect(fromSnapshot({ ...snapshot, commands: undefined } as unknown as Snapshot).commands.size).toBe(0)
  })
  it('lists what waits for the person, whoever started the turn', () => {
    let state = fromSnapshot(snapshot)
    // beto's turn was started by ana's message, not by the user.
    state = applyEvent(state, { seq: 4, ts: 1, type: 'request', record: { id: 7, ts: 1, agent: 'beto', turn: 2, status: 'pending', kind: 'approval', tool: 'Bash', input: {} } })
    state = applyEvent(state, { seq: 5, ts: 2, type: 'request', record: { id: 5, ts: 2, agent: 'ana', turn: 1, status: 'pending', kind: 'question', questions: [{ id: 'q', question: 'Qual?', options: [] }] } })
    state = applyEvent(state, { seq: 6, ts: 3, type: 'request', record: { id: 6, ts: 3, agent: 'ana', turn: 1, status: 'expired', kind: 'approval', tool: 'Edit', input: {} } })
    expect(pendingRequests(state).map(request => [request.id, request.agent])).toEqual([[5, 'ana'], [7, 'beto']])
  })
})

describe('the command menu and the status footer', () => {
  const commands = [{ name: 'compact' }, { name: 'context' }, { name: 'clear' }, { name: 'security-review' }, { name: 'Model' }]
  it('offers commands only while the field is one word that starts with a slash', () => {
    expect(commandMatches(commands, '/')?.length).toBe(5)
    expect(commandMatches(commands, '/co')?.map(command => command.name)).toEqual(['compact', 'context'])
    expect(commandMatches(commands, '/re')?.map(command => command.name)).toEqual(['security-review'])
    expect(commandMatches(commands, '/c')?.map(command => command.name)).toEqual(['compact', 'context', 'clear', 'security-review'])
    expect(commandMatches(commands, '/MOD')?.map(command => command.name)).toEqual(['Model'])
    expect(commandMatches(commands, '/zzz')).toEqual([])
    for (const draft of ['', 'oi', ' /co', '/compact ', '/compact agora', 'a/b']) expect(commandMatches(commands, draft)).toBeNull()
    expect(commandMatches([], '/')).toBeNull()
    expect(commandMatches(undefined, '/')).toBeNull()
  })
  it('says only what the agent told', () => {
    expect(statusView(undefined, undefined)).toEqual({ limits: [] })
    const view = statusView({ model: 'claude-haiku', effort: 'high', permissionMode: 'default', context: { usedTokens: 12345, maxTokens: 200000 }, limits: [{ name: '5h', usedPercent: 10.4, resetsAt: 1797033868496 }, { name: '7d', usedPercent: 11 }] }, 0.0123)
    expect(view).toMatchObject({ model: 'claude-haiku', effort: 'high', permissionMode: 'default', context: { text: '6% · 12k de 200k' }, cost: 'US$ 0,012' })
    expect(view.context?.percent).toBeCloseTo(6.17, 1)
    expect(view.limits.map(limit => limit.text)).toEqual(['5h: 10% usado', '7d: 11% usado'])
    expect(view.limits[0].title).toMatch(/renova em/)
    expect(view.limits[1].title).toBe('Franquia de 7d')
    expect(statusView({ context: { usedTokens: 40_000, maxTokens: 1_000_000 } }, undefined).context?.text).toBe('4% · 40k de 1M')
    expect(statusView({ context: { usedTokens: 1_500_000 } }, 12.5)).toEqual({ context: { text: '1,5M tokens', percent: undefined }, limits: [], cost: 'US$ 12,50' })
  })
  it('adds up what the turns of the agent\'s current conversation cost', () => {
    const turn = (id: number, agent: string, more: object) => ({ id, agent, messageId: id, status: 'completed' as const, startedAt: id, ...more })
    const state = fromSnapshot({ seq: 1, ...NEW, agents: [record('ana', { sessionId: 's2' }), record('beto', { sessionId: 'b' }), record('caio')], messages: [], requests: [], items: [], commands: [], turns: [
      turn(1, 'ana', { costUsd: 0.5, sessionId: 's1' }), turn(2, 'ana', { costUsd: 0.01, sessionId: 's2' }), turn(3, 'ana', { costUsd: 0.02, sessionId: 's2' }),
      // From before turns said their conversation; and one of another agent in a conversation of the same id.
      turn(4, 'ana', { costUsd: 0.7 }), turn(5, 'beto', { costUsd: 0.9, sessionId: 's2' }), turn(6, 'beto', { sessionId: 'b' }), turn(7, 'caio', { costUsd: 0.3 })] })
    expect(agentCost(state, 'ana')).toBeCloseTo(0.03)
    expect(agentCost(state, 'beto')).toBeUndefined()
    expect(agentCost(state, 'caio')).toBeUndefined()
    expect(agentCost(state, 'nobody')).toBeUndefined()
  })
})

describe('children an agent created with delegate', () => {
  const layout: Layout = { nodes: [card(1, 'ana'), card(2, 'beto')], edges: [edge(1, 2)] }
  const desired = wanted([{ id: 'w', cwd: 'p', layout }])
  const engine = [record('ana', { peers: ['beto', 'user', 'kid'] }), record('beto', { peers: ['ana', 'user'] }), record('kid', { parent: 'ana', peers: ['ana', 'grandkid'] }), record('grandkid', { parent: 'kid', peers: ['kid'] }), record('zed')]
  it('never removes them nor takes them out of their parent\'s peers', () => {
    expect(syncCommands(desired, engine)).toEqual([{ type: 'agent.remove', name: 'zed' }])
    // ana's edge to beto goes: the child stays among her peers.
    const alone = wanted([{ cwd: 'p', layout: { ...layout, edges: [] } }])
    expect(syncCommands(alone, engine)).toEqual([{ type: 'agent.remove', name: 'zed' }, { type: 'agent.setPeers', name: 'ana', peers: ['user', 'kid'] }, { type: 'agent.setPeers', name: 'beto', peers: ['user'] }])
  })
  it('brings what a child asks up to the card of its nearest ancestor, which then waits for the person', () => {
    const tasks = [
      { id: 1, from: 'ana', to: 'kid', messageId: 10, text: 'revise o módulo', status: 'running' as const, createdAt: 5, delivered: false, child: true },
      { id: 2, from: 'kid', to: 'grandkid', messageId: 11, text: 'rode os testes', status: 'completed' as const, result: 'passaram', createdAt: 6, endedAt: 8, delivered: true, child: true },
      { id: 3, from: 'beto', to: 'ana', messageId: 12, text: 'outra coisa', status: 'running' as const, createdAt: 7, delivered: false }
    ]
    const state = stateOf({ agents: engine, tasks, turns: [{ id: 4, agent: 'kid', messageId: 10, status: 'running', startedAt: 6 }],
      messages: [{ id: 10, ts: 5, from: 'ana', to: 'kid', kind: 'task', text: 'revise o módulo', status: 'started', turn: 4 }],
      requests: [{ id: 9, ts: 9, agent: 'grandkid', turn: 5, status: 'pending', kind: 'approval', tool: 'Bash', input: {} }] })
    const cards = new Set(['ana', 'beto'])
    expect([cardAgent(state, 'grandkid', cards), cardAgent(state, 'kid', cards), cardAgent(state, 'beto', cards), cardAgent(state, 'zed', cards)]).toEqual(['ana', 'ana', 'beto', undefined])
    expect(descendants(state, 'ana').sort()).toEqual(['grandkid', 'kid'])
    // ana's own turn is over; her grandchild's approval waits.
    expect(agentPhase(state, 'ana', true)).toBe('waiting')
    expect(agentPhase(state, 'beto', true)).toBe('idle')
    const ana = conversation(state, 'ana')
    expect(ana.filter(entry => entry.kind === 'request').map(entry => entry.kind === 'request' && [entry.request.id, entry.by])).toEqual([[9, 'grandkid']])
    expect(ana.find(entry => entry.kind === 'sent')).toMatchObject({ to: 'kid', label: 'tarefa', waiting: true })
    expect(delegations(state, 'ana').map(row => [row.task.id, row.agent, row.state])).toEqual([[1, 'kid', 'working'], [2, 'grandkid', 'completed']])
    // The task beto handed to ana is beto's, not ana's.
    expect(delegations(state, 'beto').map(row => row.task.id)).toEqual([3])
    expect(requestSummary({ id: 1, ts: 1, agent: 'kid', turn: 1, status: 'pending', kind: 'secret', label: 'GITHUB_TOKEN', reason: 'publicar' })).toBe('Pede um segredo: GITHUB_TOKEN.')
  })
})

describe('agents a card\'s agent invoked', () => {
  const sub = record('ana--sub-1', { adapter: 'codex', model: 'gpt', busy: true, mode: 'approval-required' })
  const task = (id: number, status: 'running' | 'completed') => ({ id, from: 'ana', to: 'ana--sub-1', messageId: id, text: `t${id}`, status, createdAt: id, delivered: false })
  it('shows them, what they ask and their last task on that card only', () => {
    const state = stateOf({ agents: [record('ana'), record('beto'), sub], tasks: [task(1, 'completed'), task(2, 'running')],
      turns: [{ id: 1, agent: 'ana', messageId: 90, status: 'completed', startedAt: 0, endedAt: 1 }], requests: [{ id: 9, ts: 9, agent: 'ana--sub-1', turn: 5, status: 'pending', kind: 'approval', tool: 'shell', input: {} }] })
    expect(cardAgent(state, 'ana--sub-1', new Set(['ana', 'beto']))).toBe('ana')
    expect([agentPhase(state, 'ana', true), agentPhase(state, 'beto', true)]).toEqual(['waiting', 'idle'])
    expect(conversation(state, 'ana').filter(entry => entry.kind === 'request')).toMatchObject([{ by: 'ana--sub-1' }])
    expect(delegations(state, 'ana').map(row => [row.task.id, row.state])).toEqual([[2, 'waiting']])
    expect(delegations(state, 'beto')).toEqual([])
    expect(childLabel(state, 'ana--sub-1')).toBe('codex gpt · sub-1')
    expect(childLabel(state, 'ana')).toBeUndefined()
    // Its end wakes the parent, whose turn is over: it goes on.
    state.requests.clear()
    expect(activity(state, 'ana', true, conversation(state, 'ana'))).toEqual({ state: 'working', action: 'Esperando o que delegou', since: 2, subagents: 1 })
  })
  it('shows each subagent of the CLI once, with what it does and says apart from the agent', () => {
    const use = (id: number, call: string, detail: ToolDetail, parent?: string, turn = 1) => ({ id, ts: id, agent: 'ana', turn, event: { type: 'tool_use' as const, id: call, name: 'X', input: {}, detail, ...(parent ? { parent } : {}) } })
    const sub = (description: string) => ({ kind: 'subagent' as const, prompt: `faça: ${description}`, description })
    const said = (id: number, text: string, parent?: string) => ({ id, ts: id, agent: 'ana', turn: 1, event: { type: 'text' as const, text, ...(parent ? { parent } : {}) } })
    const state = stateOf({ agents: [record('ana', { busy: true, capabilities: { backgroundStop: true }, status: { background: [{ id: 'x', kind: 'subagent', description: 'Igual', call: 'c1', progress: 'Lendo os testes' }, { id: 'z', kind: 'command' }] } })],
      turns: [{ id: 1, agent: 'ana', messageId: 1, status: 'running', startedAt: 0 }],
      items: [use(1, 'c1', sub('Igual')), use(2, 'c2', sub('Igual')), use(3, 'c3', { kind: 'command', command: 'npm test' }, 'c2'), said(4, 'achei', 'c2'), said(5, 'meu texto')] })
    const entries = conversation(state, 'ana')
    expect(entries.map(entry => entry.kind === 'said' ? entry.text : entry.kind)).toEqual(['tool', 'tool', 'meu texto'])
    // The one its turn waits for cannot be stopped alone; the one in the background can.
    expect(nativeSubagents(state, 'ana', entries)).toEqual([
      { key: 'c2', call: 'c2', text: 'Igual', prompt: 'faça: Igual', since: 2 },
      { key: 'c1', call: 'c1', text: 'Igual', prompt: 'faça: Igual', since: 1, progress: 'Lendo os testes', stop: 'x' }])
    expect(subagentConversation(state, 'ana', 'c2').map(entry => entry.kind)).toEqual(['tool', 'said'])
    expect(activity(state, 'ana', true, entries).subagents).toBe(2)
  })
  it('names the card a message came from, not the person, and keeps the line for the agent out of sight', () => {
    const message = (id: number, more: object = {}) => ({ id, ts: id, from: 'user', to: 'ana', kind: 'send' as const, text: '[stcore kind=send] Nobody waits.\noi', status: 'started' as const, origin: 'Terminal 1', turn: 1, ...more })
    const state = stateOf({ agents: [record('ana', { busy: true })], turns: [{ id: 1, agent: 'ana', messageId: 1, status: 'running', startedAt: 0 }], messages: [message(1), message(2, { steered: true }), message(3, { origin: undefined, text: '[stcore kind=x] meu\ntexto' })],
      items: [{ id: 1, ts: 2, agent: 'ana', turn: 1, event: { type: 'message', messageId: 2, text: 'x' } }] })
    const external = { from: 'Terminal 1', origin: 'external', label: 'aviso', text: 'oi' }
    expect(conversation(state, 'ana')).toMatchObject([external, { ...external, steered: true }, { from: 'user', origin: 'user', text: '[stcore kind=x] meu\ntexto' }])
  })
})

describe('the lineage of a card\'s agent', () => {
  const task = (id: number, to: string, more: object = {}) => ({ id, from: 'ana', to, messageId: id, text: `pedido ${id}`, status: 'completed' as const, createdAt: id * 10, endedAt: id * 10 + 5, delivered: true, turn: 2, ...more })
  const turn = (id: number, agent: string, more: object = {}) => ({ id, agent, messageId: id, status: 'completed' as const, startedAt: id * 10, endedAt: id * 10 + 5, ...more })
  const talk = (id: number, agent: string, sessionId: string, more: object = {}) => ({ id, agent, adapter: 'claude', sessionId, createdAt: 0, lastUsedAt: 0, used: 1, ...more })
  const use = (id: number, call: string, more: object = {}, turn = 2) => ({ id, ts: id, agent: 'ana', turn, event: { type: 'tool_use' as const, id: call, name: 'Agent', input: { model: 'haiku' }, detail: { kind: 'subagent' as const, prompt: `faça ${call}` }, ...more } })
  const result = (id: number, call: string, isError = false, more: object = {}) => ({ id, ts: id, agent: 'ana', turn: 2, event: { type: 'tool_result' as const, id: call, text: 'fim', isError, ...more } })
  // The conversation 1 of ana ended with her turn 1; the current one is 2.
  const base = { conversations: [talk(1, 'ana', 's1'), talk(2, 'ana', 's2')], turns: [turn(1, 'ana', { conversation: 1, sessionId: 's1' }), turn(2, 'ana', { conversation: 2, sessionId: 's2' })] }
  const ana = record('ana', { sessionId: 's2' })

  it('keeps the agents taken out, with what they spent and their conversation, and offers nothing to stop', () => {
    const gone = record('ana--sub-1', { adapter: 'codex', model: 'gpt', removed: true })
    const state = stateOf({ ...base, agents: [ana, record('beto'), gone], tasks: [task(3, 'ana--sub-1'), task(4, 'ana--sub-1', { result: 'ok' }), task(5, 'beto')],
      turns: [...base.turns, turn(3, 'ana--sub-1', { costUsd: .5, usage: { inputTokens: 1000, outputTokens: 500 } }), turn(4, 'ana--sub-1', { costUsd: .25, usage: { inputTokens: 400, outputTokens: 100 } })],
      items: [{ id: 1, ts: 45, agent: 'ana--sub-1', turn: 4, event: { type: 'text', text: 'achei' } }] })
    const rows = lineage(state, 'ana')
    // beto has a card of his own: a peer, not something ana invoked.
    expect(rows).toEqual([{ key: 'ana--sub-1', kind: 'invoked', agent: 'ana--sub-1', provider: 'codex', model: 'gpt', text: 'pedido 4', result: 'ok', asked: 2, state: 'completed', removed: true, running: false, earlier: false, since: 40, endedAt: 45, tokens: 2000, costUsd: .75, below: [] }])
    expect(lineageSpent(rows[0])).toBe('2k tokens · US$ 0,750')
    expect(conversation(state, 'ana--sub-1')).toMatchObject([{ kind: 'said', text: 'achei' }])
    expect(lineage(state, 'beto')).toEqual([])
  })
  it('does not take a removed agent for a running one, and tells one that never got a task', () => {
    const state = stateOf({ ...base, agents: [ana, record('ana--sub-1', { removed: true }), record('ana--sub-2', { removed: true })], tasks: [task(3, 'ana--sub-1', { status: 'running', endedAt: undefined })] })
    expect(lineage(state, 'ana').map(row => [row.key, row.state, row.running, row.stop])).toEqual([['ana--sub-1', 'interrupted', false, undefined], ['ana--sub-2', 'removed', false, undefined]])
  })
  it('is a tree, running first and then the most recent, a parent of something that runs counted as running', () => {
    const state = stateOf({ ...base, agents: [ana, record('ana--sub-1'), record('ana-1', { parent: 'ana' }), record('ana--sub-2'), record('kid', { parent: 'ana--sub-1', busy: true })],
      tasks: [task(3, 'ana--sub-1'), task(4, 'ana-1'), task(5, 'ana--sub-2'), task(6, 'kid', { from: 'ana--sub-1', status: 'running', endedAt: undefined })],
      messages: [{ id: 6, ts: 60, from: 'ana--sub-1', to: 'kid', kind: 'task', text: 'x', status: 'started', turn: 6 }], turns: [...base.turns, turn(6, 'kid', { status: 'running', endedAt: undefined })] })
    const rows = lineage(state, 'ana')
    expect(rows.map(row => [row.key, row.kind, row.running])).toEqual([['ana--sub-1', 'invoked', true], ['ana--sub-2', 'invoked', false], ['ana-1', 'child', false]])
    expect(rows[0].below).toMatchObject([{ key: 'kid', kind: 'child', state: 'working', stop: { type: 'task.cancel', taskId: 6 } }])
    expect(lineageCount(rows)).toBe(4)
  })
  it('tells the subagents of the CLI from its items, after they ended too', () => {
    const state = stateOf({ ...base, agents: [{ ...ana, capabilities: { backgroundStop: true }, status: { background: [{ id: 'x', kind: 'subagent', call: 'bg', progress: 'Lendo' }] } }],
      items: [use(1, 'a'), use(2, 'b', { parent: 'a' }), result(3, 'b', true, { parent: 'a' }), result(4, 'a'), use(5, 'cut'), use(6, 'bg'), result(7, 'bg')] })
    const rows = lineage(state, 'ana')
    expect(rows.map(row => [row.call, row.state, row.endedAt])).toEqual([['bg', 'working', undefined], ['cut', 'interrupted', 25], ['a', 'completed', 4]])
    expect(rows[0]).toMatchObject({ kind: 'native', model: 'haiku', text: 'faça bg', progress: 'Lendo', stop: { type: 'background.stop', agent: 'ana', id: 'x' } })
    expect(rows[2].below).toMatchObject([{ call: 'b', state: 'failed', below: [] }])
  })
  it('keeps the copies of closed side questions, each in the conversation it was made from', () => {
    const question = (id: number, to: string, turn: number) => ({ id, ts: id * 10, from: 'user', to, kind: 'send' as const, text: `dúvida ${id}`, status: 'delivered' as const, turn })
    // Both were asked after the last turn of the conversation they are of.
    const state = stateOf({ ...base, agents: [ana, record('ana--btw-1', { removed: true, sessionId: 'c1' }), record('ana--btw-2', { sessionId: 'c2', busy: true })],
      conversations: [...base.conversations, talk(3, 'ana--btw-1', 'c1', { forkedFrom: { agent: 'ana', sessionId: 's1' } }), talk(4, 'ana--btw-2', 'c2', { forkedFrom: { agent: 'ana', sessionId: 's2' } })],
      messages: [question(3, 'ana--btw-1', 3), question(4, 'ana--btw-2', 4)], turns: [...base.turns, turn(3, 'ana--btw-1'), turn(4, 'ana--btw-2', { status: 'running', endedAt: undefined })] })
    expect(lineage(state, 'ana')).toMatchObject([
      { key: 'ana--btw-2', kind: 'aside', text: 'dúvida 4', state: 'working', earlier: false, stop: { type: 'turn.interrupt', agent: 'ana--btw-2', tasks: true } },
      { key: 'ana--btw-1', kind: 'aside', text: 'dúvida 3', state: 'completed', removed: true, earlier: true, endedAt: 35 }])
  })
  it('can stop a copy that still answers while another question waits, and places one made in the middle of a turn', () => {
    const question = (id: number, more: object) => ({ id, ts: id * 10, from: 'user', to: 'ana--btw-1', kind: 'send' as const, text: 'q', status: 'started' as const, ...more })
    const state = stateOf({ ...base, agents: [ana, record('ana--btw-1', { busy: true, contextFrom: { agent: 'ana', conversation: 1, createdAt: 30, upTo: 1 } })],
      messages: [question(3, { turn: 3 }), question(4, { status: 'queued' })], turns: [...base.turns, turn(3, 'ana--btw-1', { status: 'running', endedAt: undefined })] })
    expect(lineage(state, 'ana')).toMatchObject([{ state: 'working', asked: 2, earlier: true, running: true, stop: { type: 'turn.interrupt', agent: 'ana--btw-1' } }])
  })
  it('tells what belongs to an earlier conversation by the turn that started it', () => {
    const state = stateOf({ ...base, agents: [ana, record('ana--sub-1'), record('ana--sub-2')], tasks: [task(3, 'ana--sub-1', { turn: 1 }), task(4, 'ana--sub-2')], items: [use(1, 'old', {}, 1)] })
    expect(lineage(state, 'ana').map(row => [row.key, row.earlier])).toEqual([['ana--sub-2', false], ['ana--sub-1', true], ['ana:1:old', true]])
    // A new conversation without a turn yet: all of it is of an earlier one.
    state.agents.set('ana', { ...ana, sessionId: undefined })
    expect(lineage(state, 'ana').every(row => row.earlier)).toBe(true)
  })
})

describe('the stcore server of each card\'s agent', () => {
  const layout: Layout = { nodes: [card(1, 'ana'), card(2, 'beto', { adapter: 'codex', effort: 'high' })], edges: [] }
  const server = { type: 'stdio' as const, command: 'node', args: ['mcp.cjs'], env: { STCORE_TOKEN: 't1', STCORE_PIPE: 'p' } }
  const desired = withAccess(wanted([{ id: 'w', cwd: 'p', layout }]), { ana: server, beto: server })
  it('adds an agent with it, pre-approved on Claude only', () => {
    const [ana, beto] = syncCommands(desired, []) as Extract<Command, { type: 'agent.add' }>[]
    expect(ana.agent).toMatchObject({ mcpServers: { stcore: server }, children: { mcpServers: false }, options: { allowedTools: ['mcp__stcore'] } })
    expect(beto.agent).toMatchObject({ mcpServers: { stcore: server }, options: { effort: 'high' } })
    expect(beto.agent.options).not.toHaveProperty('allowedTools')
    // No server for an agent main gave none.
    expect(withAccess(desired, {})).toEqual(desired)
    expect(withAccess(wanted([{ cwd: 'p', layout }]), {})[0]).not.toHaveProperty('mcpServers')
  })
  it('updates it when it differs, keeping the engine\'s other servers, in the middle of a turn too', () => {
    const other = { type: 'http' as const, url: 'http://x' }
    // Same definition in another key order: in step.
    const same = { env: { STCORE_PIPE: 'p', STCORE_TOKEN: 't1' }, args: ['mcp.cjs'], command: 'node', type: 'stdio' as const }
    const children = { mcpServers: false }
    const live = [record('ana', { children, mcpServers: { stcore: same, other }, options: { allowedTools: ['mcp__stcore'] } }), record('beto', { adapter: 'codex', children, mcpServers: { stcore: server }, options: { effort: 'high' } })]
    expect(syncCommands(desired, live)).toEqual([])
    const moved = withAccess(wanted([{ id: 'w', cwd: 'p', layout }]), { ana: { ...server, env: { STCORE_TOKEN: 't2', STCORE_PIPE: 'p' } } })
    expect(syncCommands(moved, live)).toEqual([
      { type: 'agent.update', name: 'ana', mcpServers: { other, stcore: { ...server, env: { STCORE_TOKEN: 't2', STCORE_PIPE: 'p' } } } },
      // beto lost his: the engine forgets it (and it had no other).
      { type: 'agent.update', name: 'beto', mcpServers: null, children: null }
    ])
    // A card without access any more: the server and its pre-approval go.
    expect(syncCommands(wanted([{ id: 'w', cwd: 'p', layout }]).slice(0, 1), [live[0]])).toEqual([{ type: 'agent.update', name: 'ana', options: { allowedTools: null }, mcpServers: { other }, children: null }])
    expect(syncCommands(moved.slice(0, 1), [{ ...live[0], busy: true }])).toHaveLength(1)
  })
})

describe('the conversation a card shows', () => {
  const conv = (id: number, sessionId: string, adapter = 'claude') => ({ id, agent: 'ana', adapter, sessionId, createdAt: id, lastUsedAt: id, used: id })
  const turn = (id: number, more: object) => ({ id, agent: 'ana', messageId: id, status: 'completed' as const, startedAt: id * 10, endedAt: id * 10 + 5, ...more })
  const item = (id: number, turnId: number, event: ItemRecord['event']) => ({ id, ts: turnId * 10 + 1, agent: 'ana', turn: turnId, event })
  it('is the current conversation only, and so is its cost', () => {
    // Two CLIs gave one sessionId: the conversation's record tells them apart.
    const state = stateOf({ agents: [record('ana', { sessionId: 's' })], conversations: [conv(1, 's', 'codex'), conv(2, 's')],
      turns: [turn(1, { conversation: 1, sessionId: 's', costUsd: 1 }), turn(2, { conversation: 2, sessionId: 's', costUsd: 0.02 }), turn(3, { status: 'running', endedAt: undefined })],
      items: [item(1, 1, { type: 'text', text: 'antiga' }), item(2, 2, { type: 'text', text: 'atual' }), item(3, 3, { type: 'text', text: 'agora' })],
      messages: [{ id: 1, ts: 10, from: 'user', to: 'ana', kind: 'ask', text: 'velha', status: 'started', turn: 1 }, { id: 2, ts: 20, from: 'user', to: 'ana', kind: 'ask', text: 'nova', status: 'started', turn: 2 }] })
    expect(conversation(state, 'ana').map(entry => 'text' in entry && entry.text)).toEqual(['nova', 'atual', 'agora'])
    expect(agentCost(state, 'ana')).toBeCloseTo(0.02)
    // After "Nova conversa" nothing of the earlier ones shows.
    state.agents.set('ana', record('ana'))
    expect(conversation(state, 'ana').map(entry => 'text' in entry && entry.text)).toEqual(['agora'])
    expect(agentCost(state, 'ana')).toBeUndefined()
  })
  it('names what reached the agent, and shows what it asked others as messages', () => {
    const state = stateOf({ agents: [record('ana', { busy: true }), record('beto')], turns: [turn(1, { status: 'running', endedAt: undefined }), { id: 2, agent: 'beto', messageId: 5, status: 'completed', startedAt: 12, endedAt: 14, text: 'é 42' }],
      messages: [
        { id: 1, ts: 10, from: 'beto', to: 'ana', kind: 'ask', text: 'quanto?', status: 'started', turn: 1 },
        { id: 2, ts: 11, from: 'engine', to: 'ana', kind: 'send', text: '/compact', status: 'queued', auto: 'compact' },
        { id: 3, ts: 11, from: 'schedule', to: 'ana', kind: 'scheduled', text: 'revise', status: 'queued' },
        { id: 4, ts: 11, from: 'user', to: 'ana', kind: 'ask', text: 'esqueça', status: 'cancelled' },
        { id: 5, ts: 12, from: 'ana', to: 'beto', kind: 'ask', text: 'e você?', status: 'started', turn: 2 },
        { id: 6, ts: 13, from: 'user', to: 'ana', kind: 'ask', text: 'no meio', status: 'started', turn: 1, steered: true },
        { id: 7, ts: 13, from: 'kid', to: 'ana', kind: 'task_result', text: 'feito', status: 'queued', tasks: [1] }],
      items: [item(1, 1, { type: 'tool_use', id: 'a', name: 'mcp__relay__ask', input: { to: 'beto' } }), item(2, 1, { type: 'reasoning', text: 'hum' }), item(3, 1, { type: 'notice', level: 'warning', code: 'retrying', text: 'tentando de novo' }),
        { ...item(4, 1, { type: 'message', messageId: 6, text: 'no meio' }), ts: 13 }, { ...item(5, 1, { type: 'plan', text: '1. ler' }), ts: 14 }] })
    const entries = conversation(state, 'ana')
    expect(entries.map(entry => entry.kind === 'message' ? [entry.kind, entry.origin, entry.label ?? '', entry.status] : entry.kind === 'sent' ? [entry.kind, entry.to, entry.answer] : [entry.kind])).toEqual([
      ['message', 'agent', 'pergunta', 'started'], ['message', 'user', '', 'cancelled'], ['reasoning'], ['notice'],
      ['sent', 'beto', 'é 42'], ['message', 'user', '', 'started'], ['plan']])
    expect(queue(state, 'ana').map(message => message.id)).toEqual([2, 3, 7])
    expect(entries.some(entry => entry.kind === 'tool')).toBe(false)
    expect(entries.find(entry => entry.kind === 'message' && entry.steered)).toMatchObject({ messageId: 6, text: 'no meio' })
    expect(entries.find(entry => entry.kind === 'message' && entry.status === 'cancelled')).toMatchObject({ messageId: 4 })
  })
  it('describes tool calls in words', () => {
    expect(toolView('Bash', { command: 'ls' }, { kind: 'command', command: 'ls -la' })).toEqual({ verb: 'Rodou', doing: 'Rodando', text: 'ls -la' })
    expect(toolView('Edit', {}, { kind: 'file_change', changes: [{ path: 'C:\\p\\src\\a.ts', operation: 'update', diff: '-x\n+y' }] }, 'c:/p')).toEqual({ verb: 'Editou', doing: 'Editando', text: 'src/a.ts', body: 'src/a.ts\n-x\n+y', diff: true })
    expect(toolView('TodoWrite', {}, { kind: 'todo', steps: [{ text: 'ler', status: 'completed' }, { text: 'mudar', status: 'running' }] })).toMatchObject({ text: '1/2', body: '✓ ler\n▸ mudar' })
    expect(toolView('mcp__stcore__note_read', { id: 'n' }, { kind: 'mcp', server: 'stcore', tool: 'note_read' })).toMatchObject({ verb: 'Usou staticCore', text: 'note_read {"id":"n"}' })
    expect(toolView('Read', { file_path: 'C:/other/b.ts' }, undefined, 'C:/p')).toMatchObject({ verb: 'Leu', text: 'C:/other/b.ts' })
    expect(toolView('Estranha', { x: 1 })).toMatchObject({ verb: 'Usou', text: 'Estranha {"x":1}' })
  })
  it('describes the tools of the canvas as actions', () => {
    const view = (tool: string, input: unknown) => toolView(`mcp__stcore__${tool}`, input, { kind: 'mcp', server: 'stcore', tool })
    expect(view('ask', { target: 'Terminal', text: 'npm test' })).toEqual({ verb: 'Rodou', doing: 'Rodando', text: 'npm test', where: 'em Terminal' })
    expect(doingLine(view('ask', { target: 'Terminal', text: 'npm test' }))).toBe('Rodando npm test em Terminal')
    expect(view('send', { target: 'Terminal', text: '' })).toEqual({ verb: 'Apertou Enter em', doing: 'Apertando Enter em', text: 'Terminal' })
    expect(view('list', {})).toEqual({ verb: 'Viu os cards conectados', doing: 'Vendo os cards conectados', text: '' })
    expect(view('check', { target: 'Terminal' })).toMatchObject({ verb: 'Leu a tela de', text: 'Terminal' })
    expect(view('note_create', { content: '# Plano\num' })).toMatchObject({ verb: 'Criou a nota', text: 'Plano', body: '# Plano\num' })
    expect(view('note_edit', { note: 'Plano', old_text: 'a', new_text: 'b' })).toMatchObject({ text: 'Plano', body: '-a\n+b', diff: true })
    expect(view('file_read', { file: 'Vendas', sheet: 'Jan', from: 1 })).toMatchObject({ verb: 'Leu o arquivo', text: 'Vendas', body: '{\n  "sheet": "Jan",\n  "from": 1\n}' })
    expect(view('component_send', { component: 'Tarefas', data: '{"op":"list"}' })).toEqual({ verb: 'Enviou', doing: 'Enviando', text: '{"op":"list"}', where: 'para Tarefas' })
    expect(view('portal_click', { portal: 'Site', x: 1, y: 2 })).toMatchObject({ verb: 'Clicou em', text: '1, 2', where: 'em Site' })
    expect(view('show', { items: [{ path: 'out/a.html' }, { path: 'b.png', title: 'Opção B' }] })).toMatchObject({ verb: 'Mostrou', text: 'a.html, Opção B' })
    expect(view('nova', { a: 1 })).toMatchObject({ verb: 'Usou staticCore', text: 'nova {"a":1}' })
  })
  it('says how a turn failed and what to do next', () => {
    const says = (kind: string, text: string, adapter: 'claude' | 'codex' = 'claude', more: object = {}) => failureText({ kind, ...more } as Parameters<typeof failureText>[0], text, adapter)
    expect(says('permission', 'Failed to authenticate. API Error: 401')).toMatch(/^Você não está conectado ao Claude\. .*`claude`.*`\/login`/)
    expect(says('unknown', 'Not logged in · Please run /login')).toMatch(/^Você não está conectado ao Claude/)
    expect(says('permission', 'unexpected status 401 Unauthorized', 'codex')).toMatch(/conectado ao Codex\. .*`codex login`/)
    expect(says('permission', 'sandbox denied', 'codex')).toMatch(/^O Codex recusou este pedido/)
    expect(says('transport', 'claude could not run: spawn claude ENOENT')).toMatch(/^O Claude não foi encontrado neste computador\. Instale o Claude Code/)
    expect(says('transport', 'claude exited with code 1.')).toMatch(/^O programa do Claude parou/)
    expect(says('transport', 'x', 'claude', { sessionReusable: false })).toMatch(/Comece uma nova conversa/)
    expect(says('usage_limit', 'limit', 'codex')).toMatch(/^Você chegou ao limite de uso do Codex/)
  })
  it('keeps conversations and tasks from the snapshot and the events', () => {
    let state = stateOf({ conversations: [conv(1, 's')] })
    state = applyEvent(state, { seq: 2, ts: 1, type: 'task', record: { id: 1, from: 'ana', to: 'kid', messageId: 1, text: 't', status: 'running', createdAt: 1, delivered: false } })
    state = applyEvent(state, { seq: 3, ts: 1, type: 'conversation', record: conv(2, 't') })
    expect([state.tasks.size, state.conversations.size, state.seq]).toEqual([1, 2, 3])
  })
})

describe('the card at a glance', () => {
  const turn = (id: number, more: object = {}) => ({ id, agent: 'ana', messageId: id, status: 'running' as const, startedAt: id * 10, ...more })
  const item = (id: number, event: ItemRecord['event']) => ({ id, ts: 10 + id, agent: 'ana', turn: 1, event })
  const use = (id: string, path: string) => ({ type: 'tool_use' as const, id, name: 'Read', input: { file_path: path } })
  const result = (id: string, isError = false) => ({ type: 'tool_result' as const, id, isError, text: isError ? 'não existe' : 'conteúdo' })
  const see = (more: Partial<Snapshot>, connected = true) => { const state = stateOf(more); return activity(state, 'ana', connected, conversation(state, 'ana')) }
  const busy = [record('ana', { busy: true, cwd: 'C:\\p' })]
  it('groups the calls that follow each other, and leaves one that failed alone', () => {
    const state = stateOf({ agents: busy, turns: [turn(1)], items: [item(1, use('a', 'C:/p/a.ts')), item(2, result('a')), item(3, use('b', 'C:/p/b.ts')), item(4, result('b')), item(5, use('c', 'C:/p/c.ts')), item(6, result('c', true)), item(7, use('d', 'C:/p/d.ts')), item(8, { type: 'text', text: 'pronto' }), item(9, use('e', 'C:/p/e.ts'))] })
    expect(rows(conversation(state, 'ana'), 'C:\\p').map(row => row.kind === 'tools' ? [row.failed, ...row.calls.map(call => call.view.text)] : row.kind)).toEqual([[false, 'a.ts', 'b.ts'], [true, 'c.ts'], [false, 'd.ts'], 'said', [false, 'e.ts']])
  })
  it('says what the agent does, waits for or how it ended', () => {
    expect(see({ agents: busy, turns: [turn(1)] }, false).state).toBe('unknown')
    expect(see({ agents: [record('ana')] })).toEqual({ state: 'ready', subagents: 0 })
    expect(see({ agents: busy, turns: [turn(1)], items: [item(1, use('a', 'C:/p/a.ts'))] })).toEqual({ state: 'working', action: 'Lendo a.ts', since: 10, subagents: 0 })
    expect(see({ agents: busy, turns: [turn(1)], items: [item(1, use('a', 'C:/p/a.ts')), item(2, result('a'))] }).action).toBe('Pensando')
    expect(see({ agents: busy, turns: [turn(1)], requests: [{ id: 1, ts: 15, agent: 'ana', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} }] })).toMatchObject({ state: 'waiting', since: 15 })
    for (const [status, state] of [['completed', 'done'], ['failed', 'failed'], ['interrupted', 'interrupted']] as const) expect(see({ agents: [record('ana')], turns: [turn(1, { status, endedAt: 20 })] }).state).toBe(state)
  })
  it('counts the subagents at work, and is not over while what it delegated runs', () => {
    const task = { id: 1, from: 'ana', to: 'kid', messageId: 9, text: 't', status: 'running' as const, createdAt: 15, delivered: false, turn: 1, child: true }
    expect(see({ agents: [record('ana', { status: { background: [{ id: 'x', kind: 'subagent' }, { id: 'y', kind: 'command' }] } }), record('kid', { parent: 'ana', busy: true })], turns: [turn(1, { status: 'completed', endedAt: 20 })], tasks: [task] }))
      .toEqual({ state: 'working', action: 'Esperando o que delegou', since: 15, subagents: 2 })
  })
  it('orders the queue as the engine does, and names the message a moved one goes ahead of', () => {
    const message = (id: number, order: number) => ({ id, ts: id, from: 'user', to: 'ana', kind: 'ask' as const, text: `m${id}`, status: 'queued' as const, order })
    const line = queue(stateOf({ messages: [message(1, 3), message(2, 1), message(3, 2)] }), 'ana')
    expect(line.map(row => row.id)).toEqual([2, 3, 1])
    expect([moveBefore(line, 1, -1), moveBefore(line, 0, 1), moveBefore(line, 1, 1)]).toEqual([2, 1, null])
  })
  it('knows a choice the agent does not run with yet', () => {
    const want = agentData({ engineAgent: 'ana', permissionMode: 'bypassPermissions' })!
    expect(unapplied(want, record('ana', { busy: true, options: { allowedTools: ['mcp__stcore'] } }))).toBe(true)
    expect(unapplied(want, record('ana', { options: { permissionMode: 'bypassPermissions', allowedTools: ['mcp__stcore'] } }))).toBe(false)
    expect(unapplied(want, undefined)).toBe(false)
    expect(unappliedPermission(want, record('ana', { busy: true }))).toBe(true)
    expect(unappliedPermission(agentData({ engineAgent: 'ana', effort: 'high', model: 'x' })!, record('ana', { busy: true }))).toBe(false)
  })
  it('shows the real command or change of an approval', () => {
    expect(approvalView('Bash', { command: 'rm -rf x', description: 'Limpa', dangerouslyDisableSandbox: true })).toEqual({ note: 'Limpa', body: 'rm -rf x', rest: '{"dangerouslyDisableSandbox":true}' })
    // Not a tool known by name: its whole input, whatever its fields are called.
    expect(approvalView('mcp__ops__run', { command: 'status', target: 'prod' }).body).toBe('{\n  "command": "status",\n  "target": "prod"\n}')
    expect(approvalView('Bash', { command: ['a'] }).body).toContain('"a"')
    expect(approvalView('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b', replace_all: true }] })).toEqual({ path: 'a.ts', body: '{"replace_all":true}\n-a\n+b', diff: true })
    expect(approvalView('Edit', { file_path: 'C:\\p\\a.ts', old_string: 'a\nb', new_string: 'c', replace_all: true }, 'C:\\p')).toEqual({ path: 'a.ts', body: '-a\n-b\n+c', diff: true, rest: '{"replace_all":true}' })
    expect(approvalView('Write', { file_path: 'a.ts', content: 'x\ny' })).toMatchObject({ body: '+x\n+y', diff: true })
    expect(approvalView('apply_patch', { changes: [{ path: 'a.ts', kind: { type: 'update', move_path: 'b.ts' }, diff: '-x\n+y' }], grantRoot: 'C:/' })).toEqual({ body: 'a.ts {"kind":{"type":"update","move_path":"b.ts"}}\n-x\n+y', diff: true, rest: '{"grantRoot":"C:/"}' })
    expect(approvalView('Outra', { z: 1 }).body).toBe('{\n  "z": 1\n}')
  })
  it('asks for a request to be explained with the call itself, bounded', () => {
    const asked = explainQuestion('Bash', { command: 'rm -rf dist', timeout: 5 }, undefined, 'claude · sub-1')
    for (const part of ['Bash', 'linguagem simples', 'Não execute nada', 'claude · sub-1', 'rm -rf dist', '{"timeout":5}']) expect(asked).toContain(part)
    expect(asked).not.toContain('caracteres')
    const long = explainQuestion('Write', { file_path: 'a.ts', content: 'x'.repeat(50_000) })
    expect(long.length).toBeLessThan(EXPLAIN_MAX + 700)
    expect(long).toContain(`só os primeiros ${EXPLAIN_MAX} de`)
    expect(long).toContain('Arquivo: a.ts')
  })
  it('says what an approval is for', () => {
    expect(approvalTitle('Bash', { command: 'ls' })).toEqual({ text: 'Quer rodar um comando no seu computador' })
    expect(approvalTitle('Edit', { file_path: 'C:\\p\\a.ts' }, 'C:\\p')).toEqual({ text: 'Quer alterar o arquivo', target: 'a.ts' })
    expect(approvalTitle('Write', { file_path: 'a.ts' })).toEqual({ text: 'Quer criar ou substituir o arquivo', target: 'a.ts' })
    expect(approvalTitle('apply_patch', { changes: [{ path: 'a.ts', kind: { type: 'add' } }] })).toEqual({ text: 'Quer criar o arquivo', target: 'a.ts' })
    expect(approvalTitle('apply_patch', { changes: [{ path: 'a' }, { path: 'b' }] })).toEqual({ text: 'Quer alterar 2 arquivos' })
    expect(approvalTitle('mcp__ops__run', { command: 'x' })).toBeUndefined()
  })
  it('never cuts what waits for the person, however old', () => {
    const state = stateOf({ agents: busy, turns: [turn(1)], items: [1, 2, 3, 4].map(id => item(id, { type: 'text', text: `t${id}` })), requests: [{ id: 1, ts: 5, agent: 'ana', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} }] })
    expect(conversation(state, 'ana', 2).map(entry => entry.kind)).toEqual(['said', 'request'])
  })
  it('says how many entries came before the ones it gives, and gives them with a higher limit', () => {
    const state = stateOf({ agents: busy, turns: [turn(1)], items: Array.from({ length: PAGE + 5 }, (_, index) => item(index + 1, { type: 'text', text: `t${index + 1}` })) })
    const page = conversationPage(state, 'ana')
    expect([page.entries.length, page.earlier, page.entries[0]]).toMatchObject([PAGE, 5, { text: 't6' }])
    const all = conversationPage(state, 'ana', 2 * PAGE)
    expect([all.entries.length, all.earlier, all.entries[0]]).toMatchObject([PAGE + 5, 0, { text: 't1' }])
    expect(conversationPage(state, '')).toEqual({ entries: [], earlier: 0 })
  })
  it('asks a side question to a copy that only reads, which is its card\'s alone', () => {
    const server = { type: 'stdio' as const, command: 'node', env: { STCORE_TOKEN: 'segredo' } }
    const ana = record('ana', { busy: true, sessionId: 's', capabilities: { mcp: { userMcp: true } }, mcpServers: { stcore: server }, tools: { deny: ['WebFetch', 'mcp:stcore:agent_ask'] }, options: { effort: 'high', permissionMode: 'bypassPermissions', allowedTools: ['mcp__stcore'] } })
    const { agent, from } = asideFork(stateOf({ agents: [ana, record('ana--btw-1', { removed: true })] }), 'ana')
    expect(from).toBe('ana')
    expect(agent).toMatchObject({ name: 'ana--btw-2', peers: [], mode: 'approval-required', mcpServers: {}, userMcp: false, options: { effort: 'high', extraArgs: ['--tools', 'Read,Glob,Grep,WebSearch'] } })
    const codex = asideFork(stateOf({ agents: [record('beto', { adapter: 'codex', options: { sandbox: 'danger-full-access' } })] }), 'beto').agent
    expect(codex).toMatchObject({ mode: 'approval-required', options: {} })
    expect(codex.tools?.deny?.every(entry => entry.startsWith('mcp:relay:'))).toBe(true)
    expect(agent.tools?.deny).toEqual(expect.arrayContaining(['WebFetch', 'mcp:relay:delegate']))
    expect(JSON.stringify(agent)).not.toMatch(/segredo|stcore|bypass/)
    const copy = record('ana--btw-2', { busy: true, peers: [] }), asked = { id: 1, ts: 5, agent: copy.name, turn: 9, status: 'pending' as const, kind: 'question' as const, questions: [] }
    const state = stateOf({ agents: [record('ana'), copy], requests: [asked] })
    expect(asideOf(state, 'ana')?.name).toBe('ana--btw-2')
    // Not a child: neither counted nor asking on the card, nor in the inbox.
    expect([descendants(state, 'ana'), agentPhase(state, 'ana', true), cardAgent(state, copy.name, new Set(['ana'])), conversation(state, 'ana')]).toEqual([[], 'idle', undefined, []])
    expect([...concerned(state, { seq: 2, ts: 1, type: 'request', record: asked })!]).toEqual(['ana--btw-2', 'ana'])
    // It stays with its card, and goes with it.
    const cards = wanted([{ cwd: 'p', layout: { nodes: [card(1, 'ana')], edges: [] } }])
    expect(syncCommands(cards, state.agents.values())).toEqual([])
    expect(syncCommands([], state.agents.values()).map(command => command.type === 'agent.remove' && command.name)).toEqual(['ana', 'ana--btw-2'])
  })
  it('knows whose cards an event changes', () => {
    const state = stateOf({ agents: [record('ana'), record('kid', { parent: 'ana' }), record('beto'), record('caio')], messages: [{ id: 5, ts: 1, from: 'caio', to: 'beto', kind: 'ask', text: '?', status: 'started', turn: 2 }],
      tasks: [{ id: 1, from: 'kid', to: 'beto', messageId: 9, text: 't', status: 'running', createdAt: 1, delivered: false }] })
    const of = (event: object) => concerned(state, { seq: 2, ts: 1, ...event } as EngineEvent)
    expect([...of({ type: 'item', record: { ...item(1, { type: 'text', text: 'x' }), agent: 'caio' } })!]).toEqual(['caio'])
    expect([...of({ type: 'item', record: { ...item(1, { type: 'text', text: 'x' }), agent: 'beto' } })!]).toEqual(['beto', 'kid', 'ana'])
    expect([...of({ type: 'turn', record: { ...turn(2), agent: 'beto' } })!].sort()).toEqual(['ana', 'beto', 'caio', 'kid'])
    expect(of({ type: 'models', record: { adapter: 'claude', models: [], updatedAt: 1 } })).toBeUndefined()
  })
  it('writes durations', () => expect([4_000, 185_000, 3_720_000].map(duration)).toEqual(['4s', '3min 05s', '1h 02min']))
})

describe('the list of a card\'s conversations', () => {
  const row = (engineAgent: string, more: Partial<Conversation> = {}): Conversation => ({ id: `c-${engineAgent}`, workspaceId: 'w', nodeId: uuid(1), current: false, engineAgent, adapter: 'claude', title: null, createdAt: 1, usedAt: null, ...more })
  const list = (state: ReturnType<typeof stateOf>, all: Conversation[], connected = true) => { const states = conversationStates(state, new Set(all.map(each => each.engineAgent)), connected); return conversationRows(state, all.map(each => ({ ...each, state: states.get(each.engineAgent)! }))) }
  const turn = (id: number, agent: string, status: 'completed' | 'failed' | 'interrupted', more: object = {}) => ({ id, agent, messageId: id, status, startedAt: id, endedAt: id + 1, ...more })
  it('puts first what waits for the person, then what works, then the last used', () => {
    const state = stateOf({ agents: [record('old'), record('new'), record('work', { busy: true }), record('ask', { busy: true })], requests: [{ id: 1, ts: 5, agent: 'ask', turn: 1, status: 'pending', kind: 'approval', tool: 'Bash', input: {} }] })
    const rows = list(state, [row('old', { usedAt: 10 }), row('new', { usedAt: 90 }), row('work', { usedAt: 5 }), row('ask')])
    expect(rows.map(each => [each.agent, each.label])).toEqual([['ask', 'Pede aprovação'], ['work', 'Trabalhando'], ['new', 'Parada'], ['old', 'Parada']])
  })
  it('says how the last turn ended, and when there was none', () => {
    const state = stateOf({ agents: ['a', 'b', 'c', 'd'].map(name => record(name)), turns: [turn(1, 'a', 'failed'), turn(2, 'a', 'completed'), turn(3, 'b', 'failed'), turn(4, 'c', 'interrupted')] })
    expect(Object.fromEntries(list(state, ['a', 'b', 'c', 'd'].map(name => row(name))).map(each => [each.agent, [each.tone, each.label]]))).toEqual({ a: ['ok', 'Terminou'], b: ['error', 'Erro'], c: ['muted', 'Parada'], d: ['muted', 'Nova'] })
    expect(list(state, [row('a')], false)[0].label).toBe('Sem conexão')
    expect(list(state, [row('gone')])[0].label).toBe('Preparando')
  })
  it('leaves out a turn from before a /clear', () => {
    const state = stateOf({ agents: [record('a', { sessionId: 's2' })], turns: [turn(1, 'a', 'failed', { sessionId: 's1' })] })
    expect(list(state, [row('a', { usedAt: 3 })])[0].label).toBe('Parada')
  })
  it('counts a request of what the conversation started as its own, and tells a question from an approval', () => {
    const state = stateOf({ agents: [record('a'), record('kid', { parent: 'a', busy: true })], requests: [{ id: 1, ts: 5, agent: 'kid', turn: 1, status: 'pending', kind: 'question', questions: [] }] })
    expect(list(state, [row('a')])[0]).toMatchObject({ tone: 'warn', label: 'Pede resposta' })
  })
  it('names one without a title and gives its context use', () => {
    const state = stateOf({ agents: [record('a', { status: { context: { usedTokens: 50_000, maxTokens: 200_000 } } }), record('b', { status: { context: { usedTokens: 12_000 } } })] })
    expect(list(state, [row('a', { title: 'Meu plano', usedAt: 9 }), row('b')]).map(each => [each.title, each.named, each.context])).toEqual([['Meu plano', 'Meu plano', '25%'], ['Nova conversa', null, '12k tokens']])
  })
})
