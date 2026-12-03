import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { edgeConnections } from './connections'
import { Dispatcher, type Deliver } from './dispatcher'
import { holdLocator, HeldRequests } from './restart-hold'
import type { AutoResumeProgress } from '../../packages/protocol'

const CONV = randomUUID(), OTHER = randomUUID()
// The agents' cwd: a fresh folder, so conversation discovery finds nothing and only a hook proves one.
const cwd = mkdtempSync(join(tmpdir(), 'stcore-hold-'))
const terminal = (id: string, sessionId: string) => ({ id, type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id.slice(-4), sessionId } })
const closing: (() => unknown)[] = []
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close() })

// One app run over a shared database: its own registry, requests, connections and dispatcher (legacy transport).
function run(store: Store) {
  const registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  requests.connections = edgeConnections(store, registry).connected
  const names = () => store.workspace(workspace(store)).layout.nodes.filter(node => node.type === 'terminal').map(node => ({ nodeId: node.id, title: String(node.data.title), type: 'terminal' as const, sessionId: node.data.sessionId as string }))
  const deliver = vi.fn<Deliver>(async input => { input.onAttempt(); return { state: 'attempted' } })
  const dispatcher = new Dispatcher(registry, requests, { claude: deliver }, undefined, names)
  closing.push(() => dispatcher.close(), () => registry.close())
  // A card's shell, and an agent typed in it (started; proven only by its SessionStart hook).
  const shell = () => registry.create(workspace(store), 'pwsh')
  const agent = (shellId: string, started = true) => { const a = registry.reserveInvocation(shellId, 'claude', cwd); if (started) registry.invocationStarted(a.id); return a }
  const prove = (id: string, conversation: string) => dispatcher.hook(registry.get(id), { event: 'SessionStart', payload: { session_id: conversation } })
  return { registry, requests, dispatcher, deliver, shell, agent, prove }
}
const workspace = (store: Store) => store.list()[0].id
function layout(store: Store, cards: Record<string, string>) {
  const [n, m] = Object.keys(cards)
  store.saveLayout(workspace(store), { nodes: Object.entries(cards).map(([node, session]) => terminal(node, session)), edges: m ? [{ id: 'e', source: m, target: n }] : [] })
}
const N = randomUUID(), M = randomUUID()
const final = (store: Store, nodeId: string): AutoResumeProgress => ({ bootId: 'b', workspaceId: workspace(store), nodeId, operationId: 'o', cardId: null, generation: null, seq: 3, resume: 'exact', association: 'saved', reason: null, warnings: [], detailCode: null, fallbackUsed: false, at: 0, deadlineAt: null, state: 'ready' } as AutoResumeProgress)

// Run 1: the target card N runs agent A1 (conversation CONV), the sender card M is a shell; the app then closes.
function before() {
  const store = new Store(':memory:'); closing.push(() => store.close())
  store.create('p', cwd)
  const first = run(store), t1 = first.shell(), o1 = first.shell()
  layout(store, { [N]: t1.id, [M]: o1.id })
  const a1 = first.agent(t1.id)
  first.prove(a1.id, CONV)
  const queued = first.requests.send(o1.id, a1.id, 'revise o lote'), pasted = first.requests.send(o1.id, a1.id, 'outro')
  first.requests.attempted(pasted.id)
  return { store, first, a1, queued, pasted }
}
function shutdown({ first, a1 }: ReturnType<typeof before>) {
  first.requests.shuttingDown = true
  // The agent's exit during the shutdown (invocations.close) leaves the queued request alone.
  first.requests.targetExited(a1.id)
  first.requests.holdForRestart(holdLocator({ registry: first.registry, nodeOf: (w, c) => first.requests.delivery.cardNode(w, c) }))
}
// Run 2: the same database; the cards come back with new sessions as the test says.
function boot(store: Store) {
  const second = run(store)
  const held = new HeldRequests({ requests: second.requests, registry: second.registry, card: (w, nodeId) => {
    const node = store.workspace(w).layout.nodes.find(node => node.id === nodeId)
    return node ? { sessionId: node.data.sessionId as string } : undefined
  } }, [{ workspaceId: workspace(store), nodeId: N }, { workspaceId: workspace(store), nodeId: M }])
  return { ...second, held }
}

describe('D47: queued requests survive a restart', () => {
  it('keeps a File origin through the target conversation restart', () => {
    const f = before(), workspaceId = workspace(f.store), file = randomUUID()
    const addFile = () => {
      const current = f.store.workspace(workspaceId).layout
      f.store.saveLayout(workspaceId, { nodes: [...current.nodes, {
        id: file, type: 'file', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Carta', format: 'txt' }
      }], edges: [...current.edges, { id: 'file-edge', source: N, target: file }] })
    }
    addFile()
    const row = f.first.requests.send(file, f.a1.id, 'Leia a carta')
    const fileOrigin = (w: string, id: string) => f.store.workspace(w).layout.nodes.some(node => node.type === 'file' && node.id === id)
    f.first.requests.holdForRestart(holdLocator({
      registry: f.first.registry, nodeOf: (w, id) => f.first.requests.delivery.cardNode(w, id), fileOrigin
    }))
    const b = run(f.store), shell = b.shell()
    layout(f.store, { [N]: shell.id })
    addFile()
    const agent = b.agent(shell.id)
    b.prove(agent.id, CONV)
    const held = new HeldRequests({
      requests: b.requests, registry: b.registry, fileOrigin,
      card: (_workspace, id) => id === N ? { sessionId: shell.id } : undefined
    }, [])
    held.settle()
    expect(b.requests.get(row.id)).toMatchObject({ origin: file, target: agent.id, restart_hold: null, outcome: 'pending' })
    expect(b.requests.connected(file, agent.id)).toBe(true)
  })
  it('a request never pasted goes to the same conversation resumed in the card once proven, after its sender card is back, and is delivered', async () => {
    const f = before(), oldSender = f.store.workspace(workspace(f.store)).layout.nodes.find(n => n.id === M)!.data.sessionId as string
    shutdown(f)
    const b = boot(f.store)
    expect(b.requests.get(f.queued.id)).toMatchObject({ outcome: 'pending', delivery_phase: 'queued', reason: 'awaiting_resume' })
    // An attempted request is never sent again.
    expect(b.requests.get(f.pasted.id)).toMatchObject({ outcome: 'unknown', reason: 'app_restarted', restart_hold: null })
    // The target card resumes first; the sender's card still has last run's session.
    const t2 = b.shell()
    layout(f.store, { [N]: t2.id, [M]: oldSender })
    const a2 = b.agent(t2.id, false)
    b.held.progress(final(f.store, N))
    expect(b.requests.get(f.queued.id).restart_hold).not.toBeNull()
    b.registry.invocationStarted(a2.id)
    b.held.settle()
    // Started but its conversation is not proven yet: never assumed.
    expect(b.requests.get(f.queued.id).restart_hold).not.toBeNull()
    b.prove(a2.id, CONV)
    b.held.settle()
    // Proven, but the sender's card has not come back yet.
    expect(b.requests.get(f.queued.id)).toMatchObject({ target: f.a1.id, outcome: 'pending' })
    // The sender's card returns, its agent reserved (waited for), then running.
    const o2 = b.shell()
    layout(f.store, { [N]: t2.id, [M]: o2.id })
    const sender = b.agent(o2.id, false)
    b.held.progress(final(f.store, M))
    expect(b.requests.get(f.queued.id).target).toBe(f.a1.id)
    b.registry.invocationStarted(sender.id)
    b.held.settle()
    const adopted = b.requests.get(f.queued.id)
    expect(adopted).toMatchObject({ target: a2.id, origin: sender.id, outcome: 'pending', delivery_phase: 'queued', reason: null, restart_hold: null })
    expect(JSON.parse(adopted.target_binding!)).toEqual({ workspaceId: workspace(f.store), nodeId: N, cardId: t2.id, agentId: a2.id, generation: a2.generation })
    await b.dispatcher.pump(a2.id)
    expect(b.deliver).toHaveBeenCalledOnce()
    expect(b.requests.get(f.queued.id)).toMatchObject({ delivery_state: 'injected_unconfirmed', outcome: 'pending' })
  })
  it('fails it when the resumed agent proves another conversation, the card has no agent, or the sender card was removed', () => {
    for (const scenario of ['other', 'no_agent', 'sender_removed'] as const) {
      const f = before()
      shutdown(f)
      const b = boot(f.store), t2 = b.shell(), o2 = b.shell()
      layout(f.store, scenario === 'sender_removed' ? { [N]: t2.id } : { [N]: t2.id, [M]: o2.id })
      if (scenario !== 'no_agent') b.prove(b.agent(t2.id).id, scenario === 'other' ? OTHER : CONV)
      b.held.progress(final(f.store, N)); b.held.progress(final(f.store, M))
      expect(b.requests.get(f.queued.id)).toMatchObject({ outcome: 'failed', delivery_phase: 'failed', reason: scenario === 'sender_removed' ? 'origin_exited' : 'target_exited', restart_hold: null })
    }
  })
  it('fails at the deadline what is still unproven, and at boot what a crash left', () => {
    const f = before()
    shutdown(f)
    const b = boot(f.store), t2 = b.shell(), o2 = b.shell()
    layout(f.store, { [N]: t2.id, [M]: o2.id })
    b.agent(t2.id)
    b.held.progress(final(f.store, N)); b.held.progress(final(f.store, M))
    expect(b.held.bootEnded()).toBe(true)
    expect(b.requests.get(f.queued.id).restart_hold).not.toBeNull()
    b.held.expire()
    expect(b.requests.get(f.queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
    const crashed = before()
    expect(new Requests(crashed.store.db).get(crashed.queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
  })
  it('an agent exit outside the shutdown still fails what is queued for it', () => {
    const f = before()
    f.first.requests.targetExited(f.a1.id)
    expect(f.first.requests.get(f.queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
  })
})
