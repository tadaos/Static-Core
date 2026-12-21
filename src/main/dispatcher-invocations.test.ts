import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests, renderEnvelope } from './requests'
import { SessionRegistry } from './session-registry'
import { Invocations } from './invocations'
import { Dispatcher } from './dispatcher'
import { edgeConnections } from './connections'
import { InvocationReserveResultSchema } from '../../packages/protocol/invocations'
import { fakeTui } from './delivery/test-tui'

// The dispatcher delivers to a fake TUI (delivery/test-tui.ts): tui.pastes() is what reached the agent's screen.
async function fixture(options: Parameters<typeof fakeTui>[1] = {}) {
  const store = new Store(':memory:'), workspace = store.create('test', process.cwd()), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const origin = registry.create(workspace.id, 'claude'), shell = registry.create(workspace.id, 'pwsh'), node = randomUUID(), from = randomUUID()
  const names = [{ nodeId: from, title: 'Origin', type: 'terminal' as const, sessionId: origin.id }, { nodeId: node, title: 'User title', type: 'terminal' as const, sessionId: shell.id }]
  const service = new Invocations(registry, requests, () => ({ launch: { file: process.execPath, args: [], env: {}, preparedFiles: [], version: 'fake', sha256: null }, release() {} }))
  const owner = service.connection(), result = InvocationReserveResultSchema.parse(await owner.rpc(shell, 'invocation.reserve', { provider: 'claude', argv: [], cwd: process.cwd() }))
  const invocation = registry.get(result.invocationId)
  const tui = fakeTui(registry, options)
  const dispatcher = new Dispatcher(registry, requests, undefined, () => names, tui.tui)
  const hook = (event: string, extra = {}) => dispatcher.hook(invocation, { event, payload: { session_id: provider, ...extra } })
  const provider = randomUUID()
  const close = async () => { await dispatcher.close(); service.close(); store.close() }
  return { store, workspace, registry, requests, origin, shell, node, from, names, service, owner, invocation, dispatcher, tui, hook, close }
}
it('cancels an own queued request by id alone and checks invocation identity only when supplied',async()=>{
  const f=await fixture()
  try {
    const row=f.requests.send(f.origin.id,f.invocation.id,'queued')
    await expect(f.dispatcher.rpc(f.origin,'cancel',{requestId:row.id,expectedAgentId:'stale'})).rejects.toThrow('agent_changed')
    await expect(f.dispatcher.rpc(f.invocation,'cancel',{requestId:row.id})).rejects.toThrow('Somente a origem')
    expect(await f.dispatcher.rpc(f.origin,'cancel',{requestId:row.id})).toMatchObject({outcome:'cancelled'})
    const attempted=f.requests.send(f.origin.id,f.invocation.id,'already pasted')
    f.requests.attempted(attempted.id)
    await expect(f.dispatcher.rpc(f.origin,'cancel',{requestId:attempted.id})).rejects.toThrow('already attempted')
  } finally {await f.close()}
})
it('resolves names/card/shell to the active agent, lists only the card, and requires started AND SessionStart', async () => {
  const f = await fixture()
  try {
    for (const target of [f.node, f.shell.id, 'User title']) {
      const row = await f.dispatcher.rpc(f.origin, 'send', { target, body: target, requestId: randomUUID() }) as { id: string; target: string }
      expect(row.target).toBe(f.invocation.id)
    }
    f.hook('SessionStart'); await f.dispatcher.pump(f.invocation.id)
    expect(f.tui.writes).toEqual([])
    let list = await f.dispatcher.rpc(f.origin, 'list', {}) as Array<Record<string, any>>
    expect(list).toHaveLength(2)
    for (const card of list) expect(Object.keys(card).sort()).toEqual((card.id === f.shell.id ? ['id', 'title', 'type', 'program', 'agent', 'state'] : ['id', 'title', 'type', 'state', 'self']).sort())
    expect(list.find(s=>s.id===f.origin.id)).toMatchObject({self:true,title:'Origin'})
    const ownList=await f.dispatcher.rpc(f.invocation,'list',{}) as Array<Record<string,unknown>>
    expect(ownList.find(s=>s.self===true)).toMatchObject({id:f.shell.id,title:'User title'})
    expect(list.find(s => s.id === f.shell.id)).toMatchObject({ title: 'User title', program: 'pwsh', agent: { provider: 'claude', invocationId: f.invocation.id, state: 'starting' }, state: 'starting' })
    expect(JSON.stringify(list)).not.toContain(f.invocation.token)
    await f.owner.rpc(f.shell, 'invocation.started', { invocationId: f.invocation.id, pid: 42 })
    await f.dispatcher.pump(f.invocation.id)
    // One request at a time: the first is pasted and entered, the other two wait for its reply.
    expect(f.tui.pastes()).toEqual([f.node])
    const first = f.requests.pendingTarget(f.invocation.id)[0]
    expect(first).toMatchObject({ body: f.node, delivery_phase: 'confirmed', delivery_state: 'submitted' })
    f.hook('UserPromptSubmit', { prompt: renderEnvelope(first), prompt_id: 'request' })
    expect(f.requests.get(first.id)).toMatchObject({ delivery_state: 'submitted', turn: 'request' })
    list = await f.dispatcher.rpc(f.origin, 'list', {}) as Array<Record<string, any>>
    expect(list.find(s => s.id === f.shell.id)).toMatchObject({ agent: { state: 'active' }, state: 'ready' })
    f.owner.close()
    list = await f.dispatcher.rpc(f.origin, 'list', {}) as Array<Record<string, any>>
    expect(list).toHaveLength(2); expect(list.find(s => s.id === f.shell.id)).toMatchObject({ agent: null })
    await expect(f.dispatcher.rpc(f.origin, 'send', { target: f.shell.id, body: 'no', requestId: randomUUID() })).rejects.toThrow('Target unavailable')
    await expect(f.dispatcher.rpc(f.origin, 'send', { target: f.invocation.id, body: 'old', requestId: randomUUID() })).rejects.toThrow('Target unavailable')
  } finally { await f.close() }
})
it('rechecks the invocation after an await; a stale attempt cannot write into the surviving shell', async () => {
  // The host is held at its first wait, before any write, while the invocation ends.
  let entered!: () => void, resume!: () => void
  const ready = new Promise<void>(r => { entered = r }), resumed = new Promise<void>(r => { resume = r })
  const f = await fixture({ sleep: () => { entered(); return resumed } })
  try {
    const row = f.requests.send(f.origin.id, f.invocation.id, 'test')
    await f.owner.rpc(f.shell, 'invocation.started', { invocationId: f.invocation.id, pid: 42 })
    f.hook('SessionStart'); await ready
    f.owner.close(); resume(); await f.dispatcher.close()
    expect(f.tui.writes).toEqual([])
    expect(f.requests.get(row.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited', delivery_state: 'queued' })
    expect(f.shell.active).toBe(true)
  } finally { resume(); await f.close() }
})
it('preserves target_exited classification when an attempt that already pasted ends after the disconnect', async () => {
  // The host is held at its first wait after the paste; the invocation ends meanwhile.
  let entered!: () => void, resume!: () => void
  const ready = new Promise<void>(r => { entered = r }), resumed = new Promise<void>(r => { resume = r })
  const f: Awaited<ReturnType<typeof fixture>> = await fixture({ sleep: () => { if (!f.tui.writes.length) return; entered(); return resumed } })
  try {
    const row = f.requests.send(f.origin.id, f.invocation.id, 'test')
    await f.owner.rpc(f.shell, 'invocation.started', { invocationId: f.invocation.id, pid: 42 })
    f.hook('SessionStart'); await ready; f.owner.close(); resume(); await f.dispatcher.close()
    expect(f.tui.writes).toHaveLength(1)
    expect(f.requests.get(row.id)).toMatchObject({ outcome: 'unknown', reason: 'target_exited' })
  } finally { resume(); await f.close() }
})
it('the edge between the cards is the permission: it covers the shell, its invocation and the next one, both ways, until it is removed', async () => {
  const f = await fixture()
  try {
    const layout = { nodes: f.names.map(n => ({ id: n.nodeId, type: n.type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: n.title, sessionId: n.sessionId } })), edges: [{ id: 'edge', source: f.from, target: f.node }] }
    f.store.saveLayout(f.workspace.id, layout)
    const { connected } = edgeConnections(f.store, f.registry)
    f.requests.connections = connected
    expect(connected(f.origin.id, f.invocation.id)).toBe(true)
    expect(connected(f.origin.id, f.shell.id)).toBe(true)
    expect(connected(f.invocation.id, f.origin.id)).toBe(true)
    expect(connected(f.shell.id, f.origin.id)).toBe(true)
    expect(connected(f.origin.id, f.origin.id)).toBe(false)
    expect(connected(f.origin.id, randomUUID())).toBe(false)
    f.owner.close()
    const next = InvocationReserveResultSchema.parse(await f.service.connection().rpc(f.shell, 'invocation.reserve', { provider: 'codex', argv: [], cwd: process.cwd() }))
    expect(connected(f.origin.id, next.invocationId)).toBe(true)
    // Removing the edge takes effect at once, also for a session that is still live.
    f.store.saveLayout(f.workspace.id, { ...layout, edges: [] })
    expect(connected(f.origin.id, next.invocationId)).toBe(false)
    expect(connected(f.origin.id, f.shell.id)).toBe(false)
    await expect(f.dispatcher.rpc(f.origin, 'send', { target: 'User title', body: 'test', requestId: randomUUID() })).rejects.toThrow('não está conectado')
    // The other direction of the same pair is the same connection.
    f.store.saveLayout(f.workspace.id, { ...layout, edges: [{ id: 'edge', source: f.node, target: f.from }] })
    expect(connected(f.origin.id, next.invocationId)).toBe(true)
    // A closed workspace connects nothing.
    f.store.setClosed(f.workspace.id, true)
    expect(connected(f.origin.id, next.invocationId)).toBe(false)
  } finally { await f.close() }
})
