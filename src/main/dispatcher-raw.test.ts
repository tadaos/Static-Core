import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { Dispatcher, type ShellDelivery, type TuiDelivery } from './dispatcher'
import type { Inspection, PrefillTicket } from './terminals'

const until = async (ready: () => boolean) => { for (const deadline = Date.now() + 5000; !ready(); ) { if (Date.now() > deadline) throw new Error('until: timeout'); await new Promise(resolve => setTimeout(resolve, 20)) } }
type Guard = { exited: boolean; generation: number; prefilling: boolean; lastTypedAt: number | null }
// plano-migracao R: an origin, a plain shell and a Codex card; raw keys go through tui.raw, the screen through check.
function fixture(options: { inspect?: () => Promise<Inspection>; shell?: Partial<ShellDelivery> } = {}) {
  const store = new Store(':memory:'), workspace = store.create('p', process.cwd()), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const origin = registry.create(workspace.id, 'claude'), shell = registry.create(workspace.id, 'pwsh'), codex = registry.create(workspace.id, 'codex')
  const names = [{ nodeId: randomUUID(), title: 'Origin', type: 'terminal' as const, sessionId: origin.id }, { nodeId: randomUUID(), title: 'Terminal', type: 'terminal' as const, sessionId: shell.id }, { nodeId: randomUUID(), title: 'Codex', type: 'terminal' as const, sessionId: codex.id }]
  const writes: { id: string; data: string }[] = [], guards = new Map<string, Guard>()
  const guard = (id: string) => guards.get(id) ?? { exited: false, generation: registry.get(id).generation, prefilling: false, lastTypedAt: null }
  const shellScreen = { lines: ['PS C:\\p> ', ''], promptRevision: 1, exited: false, generation: shell.generation }
  const shellFake: ShellDelivery = {
    async prefill() { return { ok: true, ticket: { generation: shell.generation, humanInputRevision: 0, promptRevision: 1, seq: 1 } as PrefillTicket } },
    submit(_id, _text, _ticket, beforeEnter) { beforeEnter(); return { submitted: true, seq: 2 } },
    async inspect() { return shellScreen },
    ...options.shell
  }
  const tui: TuiDelivery = {
    terminal: { inspect: options.inspect ?? (async () => { throw new Error('unused') }), write(id, data) { writes.push({ id, data: `delivery:${data}` }) } },
    deliveryLaunchBaseline: () => undefined,
    preset: agent => agent.provider === 'codex' ? { delivery: 'tui', detector: 'codex', hooks: false } : undefined,
    shell: shellFake,
    raw: { guard, write: (id, data) => { writes.push({ id, data }) } }
  }
  const checks: unknown[] = []
  const dispatcher = new Dispatcher(registry, requests, {}, (_s, method, params) => { checks.push({ method, params }); return { lines: ['tela'], cols: 90, rows: 24, exited: false, diagnostic: true } }, () => names, tui)
  return { store, registry, requests, origin, shell, codex, dispatcher, writes, guards, guard, checks, close: async () => { await dispatcher.close(); store.close() } }
}

it('writes the decoded keys to the target PTY, outside the queue, and answers with its screen 500 ms later', async () => {
  const f = fixture()
  try {
    const started = Date.now()
    const result = await f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: '\\x03' }) as { written: number; screen: { lines: string[] } }
    expect(Date.now() - started).toBeGreaterThanOrEqual(450)
    expect(f.writes).toEqual([{ id: f.shell.id, data: '\x03' }])
    expect(result).toMatchObject({ written: 1, screen: { lines: ['tela'] } })
    expect(f.checks).toEqual([{ method: 'check', params: { target: f.shell.id } }])
    expect(f.requests.pendingTarget(f.shell.id)).toEqual([])
    await f.dispatcher.rpc(f.origin, 'raw', { target: 'Codex', keys: '/new\\n\\n' })
    expect(f.writes.at(-1)).toEqual({ id: f.codex.id, data: '/new\r\r' })
  } finally { await f.close() }
})
it('is authorized as check: connected card of the same workspace, alive; bad escapes write nothing', async () => {
  const f = fixture()
  try {
    f.requests.connections = () => false
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('não está conectado')
    f.requests.connections = (a, b) => a !== b
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: '\\q' })).rejects.toThrow('raw_bad_escape')
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: '\\x00' })).rejects.toThrow('raw_nul')
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Note', keys: 'x' })).rejects.toThrow()
    f.guards.set(f.shell.id, { ...f.guard(f.shell.id), exited: true })
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('Target unavailable')
    f.guards.set(f.shell.id, { ...f.guard(f.shell.id), exited: false, generation: 99 })
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('agent_changed')
    expect(f.writes).toEqual([])
  } finally { await f.close() }
})
it('refuses human_control after typing in the last 2 s and delivery_in_flight during a prefill or an unresolved request', async () => {
  const f = fixture()
  try {
    f.guards.set(f.shell.id, { ...f.guard(f.shell.id), lastTypedAt: performance.now() - 500 })
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('human_control')
    f.guards.set(f.shell.id, { ...f.guard(f.shell.id), lastTypedAt: performance.now() - 2500 })
    await f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })
    f.guards.set(f.shell.id, { ...f.guard(f.shell.id), lastTypedAt: null, prefilling: true })
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('delivery_in_flight')
    f.guards.delete(f.shell.id)
    // A request to the Codex whose delivery ended unknown and no one resolved.
    f.dispatcher.pause(f.codex.id, true)
    const row = await f.dispatcher.rpc(f.origin, 'send', { target: 'Codex', body: 'oi', requestId: randomUUID() }) as { id: string }
    f.requests.attempted(row.id)
    f.requests.uncertain(row.id, 'paste_not_shown')
    expect(f.requests.get(row.id).outcome).toBe('unknown')
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Codex', keys: 'x' })).rejects.toThrow('delivery_in_flight')
    expect(f.writes.filter(w => w.id === f.codex.id)).toEqual([])
  } finally { await f.close() }
})
it('an unknown delivery to an earlier invocation or PTY of the same card refuses raw until it is resolved', async () => {
  const f = fixture()
  try {
    const nodeId = (f.dispatcher as unknown as { names: (w: string) => { nodeId: string; sessionId?: string }[] }).names(f.shell.workspaceId).find(n => n.sessionId === f.shell.id)!.nodeId
    // Invocation A (gone from the registry) on this card, and a PTY that replaced the card's before: same stable node.
    for (const [cardId, agentId] of [[f.shell.id, randomUUID()], [randomUUID(), randomUUID()]]) {
      const row = f.requests.delivery.send(f.origin.id, { workspaceId: f.shell.workspaceId, nodeId, cardId, agentId, generation: 1 }, 'oi', randomUUID())
      f.requests.attempted(row.id)
      f.requests.uncertain(row.id, 'paste_not_shown')
      await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })).rejects.toThrow('delivery_in_flight')
      f.store.db.prepare('UPDATE agent_requests SET resolution=? WHERE id=?').run('{}', row.id)
    }
    expect(f.writes).toEqual([])
    await f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: 'x' })
    expect(f.writes).toEqual([{ id: f.shell.id, data: 'x' }])
  } finally { await f.close() }
})
it('race raw x delivery (shell): raw during the attempt is refused and the delivery ends intact', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = fixture({ shell: { async prefill() { await gate; return { ok: true, ticket: { generation: 1, humanInputRevision: 0, promptRevision: 1, seq: 1 } as PrefillTicket } } } })
  try {
    const row = await f.dispatcher.rpc(f.origin, 'send', { target: 'Terminal', body: 'dir', requestId: randomUUID() }) as { id: string }
    await until(() => f.requests.get(row.id).delivery_phase === 'attempting')
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: '\\x03' })).rejects.toThrow('delivery_in_flight')
    release()
    await until(() => f.requests.get(row.id).delivery_phase === 'confirmed')
    expect(f.requests.get(row.id)).toMatchObject({ outcome: 'pending', reason: 'shell_entered' })
    expect(f.writes).toEqual([])
    // Once entered, raw goes, and is recorded on the confirmed request (status shows it).
    const result = await f.dispatcher.rpc(f.origin, 'raw', { target: 'Terminal', keys: '\\x03' }) as { requestId?: string }
    expect(result.requestId).toBe(row.id)
    const status = await f.dispatcher.rpc(f.origin, 'status', { requestId: row.id }) as { raw?: { origin: string; bytes: number }[] }
    expect(status.raw).toMatchObject([{ origin: f.origin.id, target: f.shell.id, bytes: 1 }])
  } finally { await f.close() }
})
it('race raw x delivery (agent): raw while the host inspects the target is refused and the request stays queued', async () => {
  let fail!: (error: Error) => void
  const inspect = () => new Promise<Inspection>((_resolve, reject) => { fail = reject })
  const f = fixture({ inspect })
  try {
    const row = await f.dispatcher.rpc(f.origin, 'send', { target: 'Codex', body: 'oi', requestId: randomUUID() }) as { id: string }
    await until(() => typeof fail === 'function')
    await expect(f.dispatcher.rpc(f.origin, 'raw', { target: 'Codex', keys: '/clear\\n' })).rejects.toThrow('delivery_in_flight')
    fail(new Error('inspect_failed'))
    await f.dispatcher.close()
    expect(f.requests.get(row.id)).toMatchObject({ outcome: 'pending', delivery_phase: 'queued' })
    expect(f.writes).toEqual([])
  } finally { f.store.close() }
})
