import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { Dispatcher, type ShellDelivery } from './dispatcher'
import type { PrefillTicket } from './terminals'

const until = async (ready: () => boolean) => { for (const deadline = Date.now() + 5000; !ready(); ) { if (Date.now() > deadline) throw new Error('until: timeout'); await new Promise(resolve => setTimeout(resolve, 20)) } }
// A plain shell as a target (5.35): the text is pre-typed at its idle prompt, entered, and its screen once the shell
// marks a new prompt is the reply.
function fixture() {
  const store = new Store(':memory:'), workspace = store.create('p', process.cwd()), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const origin = registry.create(workspace.id, 'claude'), shell = registry.create(workspace.id, 'pwsh')
  const names = [{ nodeId: randomUUID(), title: 'Origin', type: 'terminal' as const, sessionId: origin.id }, { nodeId: randomUUID(), title: 'Terminal', type: 'terminal' as const, sessionId: shell.id }]
  const screen = { lines: ['PS C:\\p> dir', 'a.txt', 'b.txt', 'PS C:\\p> ', ''], promptRevision: 1, exited: false, generation: shell.generation }
  const calls: string[] = []
  let prefill: 'ok' | 'busy' = 'ok', echoes = 0
  const fake: ShellDelivery = {
    async prefill(id, text) { calls.push(`prefill:${id === shell.id}:${text}`); return prefill === 'ok' ? { ok: true, ticket: { generation: shell.generation, humanInputRevision: 0, promptRevision: screen.promptRevision, seq: 1 } as PrefillTicket } : { ok: false, reason: 'busy' } },
    submit(id, text, _ticket, beforeEnter) { calls.push(`submit:${text}`); if (echoes++ < 2) return { submitted: false, reason: 'changed' }; beforeEnter(); return { submitted: true, seq: 2 } },
    async inspect() { return screen }
  }
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => names, {
    terminal: { inspect: async () => { throw new Error('unused') }, write() {} }, deliveryLaunchBaseline: () => undefined, preset: () => undefined, shell: fake
  })
  return { store, registry, requests, origin, shell, dispatcher, screen, calls, setPrefill: (value: typeof prefill) => { prefill = value }, close: async () => { await dispatcher.close(); store.close() } }
}

it('runs a one-line request in a plain shell and answers with its screen once the prompt is back', async () => {
  const f = fixture()
  try {
    const row = await f.dispatcher.rpc(f.origin, 'send', { target: 'Terminal', body: 'dir', requestId: randomUUID() }) as { id: string; target: string }
    expect(row.target).toBe(f.shell.id)
    // send already pumps the target; wait for that run (the explicit pump returns at once while it is busy).
    await until(() => f.requests.get(row.id).delivery_phase === 'confirmed')
    expect(f.calls).toEqual([`prefill:true:dir`, 'submit:dir', 'submit:dir', 'submit:dir'])
    expect(f.requests.get(row.id)).toMatchObject({ delivery_phase: 'confirmed', outcome: 'pending', reason: 'shell_entered' })
    // The same prompt still: the command runs.
    await f.dispatcher.pump(f.shell.id)
    expect(f.requests.get(row.id).outcome).toBe('pending')
    f.screen.promptRevision = 2
    await f.dispatcher.pump(f.shell.id)
    expect(f.requests.get(row.id)).toMatchObject({ outcome: 'replied', reason: 'screen_reply', result: 'PS C:\\p> dir\na.txt\nb.txt\nPS C:\\p>' })
    expect((await f.dispatcher.rpc(f.origin, 'status', { requestId: row.id }) as { result: string }).result).toContain('a.txt')
  } finally { await f.close() }
})
it('refuses what a shell cannot run as one line, defers while the shell is busy, and needs the connection', async () => {
  const f = fixture()
  try {
    await expect(f.dispatcher.rpc(f.origin, 'send', { target: 'Terminal', body: 'dir\nls', requestId: randomUUID() })).rejects.toThrow('one command line')
    f.setPrefill('busy')
    const row = await f.dispatcher.rpc(f.origin, 'send', { target: 'Terminal', body: 'dir', requestId: randomUUID() }) as { id: string }
    await until(() => f.shell.deliveryReason === 'shell_busy')
    await f.dispatcher.pump(f.shell.id)
    expect(f.requests.get(row.id)).toMatchObject({ delivery_phase: 'queued', outcome: 'pending' })
    f.setPrefill('ok')
    f.requests.connections = () => false
    await f.dispatcher.pump(f.shell.id)
    expect(f.requests.get(row.id)).toMatchObject({ delivery_phase: 'queued', outcome: 'pending' })
    expect(f.calls.filter(call => call.startsWith('submit'))).toEqual([])
    f.requests.connections = () => true
    await f.dispatcher.pump(f.shell.id)
    expect(f.requests.get(row.id).delivery_phase).toBe('confirmed')
  } finally { await f.close() }
})
it('without shell delivery wired, a plain shell is still no target', async () => {
  const store = new Store(':memory:'), workspace = store.create('p', process.cwd()), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const origin = registry.create(workspace.id, 'claude'), shell = registry.create(workspace.id, 'pwsh')
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId: randomUUID(), title: 'Terminal', type: 'terminal', sessionId: shell.id }])
  try { await expect(dispatcher.rpc(origin, 'send', { target: 'Terminal', body: 'dir', requestId: randomUUID() })).rejects.toThrow('Target unavailable') }
  finally { await dispatcher.close(); store.close() }
})
