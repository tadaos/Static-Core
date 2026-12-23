import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  ComponentBinding, COMPONENT_MESSAGE_AGENT_RATE, COMPONENT_MESSAGE_PAIR_RATE, COMPONENT_READ_RESPONSE_BYTES, componentSafeText,
  type ComponentExpose, type ComponentManifest, type ComponentMessageEnvelope
} from '../../../packages/protocol/components'
import { ComponentExposed } from './exposed'
import { ComponentReads, type ComponentReadActor, type ComponentReadCard, type ComponentReadNode } from './agent-reads'
import { ComponentInbox, type ComponentMessageTarget } from './messages'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { testAgent } from '../test-agent'

const hash = 'a'.repeat(64)
const binding = (workspaceId: string, nodeId: string, generation = 1, componentId = 'contador') => ComponentBinding.parse({ workspaceId, nodeId, componentId, manifestHash: hash, instance: randomUUID(), generation })
const exposes: ComponentExpose[] = [{ key: 'contador', label: 'Cliques', description: 'quantas vezes' }, { key: 'saudacao', label: 'Saudação' }]
function setup() {
  const workspace = randomUUID(), other = randomUUID(), agent = randomUUID()
  const actor: ComponentReadActor = { workspaceId: workspace, agentId: agent, generation: 1 }
  const nodes = new Map<string, ComponentReadNode[]>([[workspace, []], [other, []]])
  const cards: ComponentReadCard[] = []
  const edges = new Set<string>()
  const state = { live: true }
  const exposed = new ComponentExposed()
  // v1.3: the router's live connections as the inbox sees them, what each was posted, and which listen.
  const targets = new Map<string, ComponentMessageTarget>()
  const posted: { instance: string, envelope: ComponentMessageEnvelope }[] = []
  const listening = new Set<string>()
  const clock = { now: 1_000_000 }
  const inbox = new ComponentInbox({ target: instance => targets.get(instance), now: () => clock.now, id: () => `m${posted.length + 1}` })
  const reads = new ComponentReads({
    nodes: id => nodes.get(id) ?? [],
    cards: () => cards,
    exposed,
    live: value => state.live && value.agentId === actor.agentId && value.generation === actor.generation && value.workspaceId === actor.workspaceId,
    connected: (agentId, nodeId) => agentId === agent && edges.has(nodeId),
    messages: inbox
  })
  const connect = (value: ComponentBinding, accepts: boolean, kind: 'card' | 'preview' = 'card') => {
    const manifest = (accepts ? { messages: { description: 'ajusta o contador' } } : {}) as unknown as ComponentManifest
    targets.set(value.instance, { binding: value, kind, manifest, listening: () => listening.has(value.instance), post: envelope => { posted.push({ instance: value.instance, envelope }) } })
  }
  // A component card on the canvas, its live instance attached (the router opens its exposed state on attach).
  const card = (title: string, ws = workspace, generation = 1, accepts = true) => {
    const nodeId = randomUUID(), value = binding(ws, nodeId, generation)
    nodes.get(ws)!.push({ nodeId, title, componentId: 'contador' })
    cards.push({ binding: value, exposes, ...(accepts ? { messages: { description: 'ajusta o contador' } } : {}) })
    exposed.open(value, 'card')
    connect(value, accepts)
    return value
  }
  return { workspace, other, actor, nodes, cards, edges, state, exposed, reads, card, connect, targets, posted, listening, clock, inbox }
}
const unused = { status: () => { throw new Error('component_document_changed') }, send: () => { throw new Error('component_document_changed') } }
describe('component reads (v1.2 §13, decision 5)', () => {
  it('lists only connected live cards with declared, undeclared and not set keys, and reads exactly the binding asked', () => {
    const t = setup()
    const a = t.card('Contador'), hidden = t.card('Privado')
    t.exposed.expose(a, 'contador', 3)
    t.exposed.expose(a, 'extra', { ok: true })
    t.exposed.expose(hidden, 'contador', 9)
    t.edges.add(a.nodeId)
    const [row, ...rest] = t.reads.list(t.actor)
    expect(rest).toEqual([])
    expect(row).toMatchObject({ nodeId: a.nodeId, name: 'Contador', componentId: 'contador', instance: a.instance, generation: 1, state: 'connected' })
    expect(row.keys).toEqual([
      { key: 'contador', label: 'Cliques', description: 'quantas vezes', declared: true, bytes: 1, updatedAt: expect.any(Number) },
      { key: 'saudacao', label: 'Saudação', description: null, declared: true, bytes: null, updatedAt: null },
      { key: 'extra', label: null, description: null, declared: false, bytes: 11, updatedAt: expect.any(Number) }
    ])
    const read = t.reads.read(t.actor, { nodeId: a.nodeId, instance: a.instance, generation: 1 })
    expect(read).toEqual({
      component: { workspaceId: t.workspace, nodeId: a.nodeId, name: 'Contador', componentId: 'contador', instance: a.instance, generation: 1 },
      untrusted: true,
      revision: 2,
      values: { contador: { value: 3, updatedAt: expect.any(Number), declared: true, label: 'Cliques' }, extra: { value: { ok: true }, updatedAt: expect.any(Number), declared: false } }
    })
    expect(t.reads.read(t.actor, { nodeId: a.nodeId, instance: a.instance, generation: 1, key: 'extra' }).values).toEqual({ extra: expect.objectContaining({ value: { ok: true } }) })
    // A declared key with no value, or an absent one: no value, no error.
    expect(t.reads.read(t.actor, { nodeId: a.nodeId, instance: a.instance, generation: 1, key: 'saudacao' }).values).toEqual({})
    expect(t.reads.summary(t.actor)).toEqual([{ id: a.nodeId, nodeId: a.nodeId, title: 'Contador', type: 'component', componentId: 'contador', state: 'connected', keys: 2, messages: true }])
    expect(() => t.reads.read(t.actor, { nodeId: a.nodeId, instance: a.instance, generation: 1, key: '__proto__' })).toThrow()
  })
  it('refuses an old actor or generation, a stale binding and an edge removed between list and read, revealing nothing', () => {
    const t = setup()
    const a = t.card('Contador')
    t.exposed.expose(a, 'contador', 1)
    t.edges.add(a.nodeId)
    const target = { nodeId: a.nodeId, instance: a.instance, generation: 1 }
    expect(t.reads.read(t.actor, target).values.contador.value).toBe(1)
    // The actor's old generation (a restarted agent) and an agent no longer live: the same generic refusal.
    expect(t.reads.list({ ...t.actor, generation: 2 })).toEqual([])
    expect(() => t.reads.read({ ...t.actor, generation: 2 }, target)).toThrow(/^component_not_connected$/)
    t.state.live = false
    expect(t.reads.list(t.actor)).toEqual([])
    expect(t.reads.summary(t.actor)).toEqual([])
    expect(() => t.reads.read(t.actor, target)).toThrow(/^component_not_connected$/)
    t.state.live = true
    // The card reloaded: a new instance (generation 2); the old binding fails, never redirected to the new one.
    t.exposed.close(a.instance)
    t.cards.splice(0, 1)
    const reloaded = ComponentBinding.parse({ ...a, instance: randomUUID(), generation: 2 })
    t.cards.push({ binding: reloaded, exposes })
    t.exposed.open(reloaded, 'card')
    expect(() => t.reads.read(t.actor, target)).toThrow(/^component_document_changed$/)
    expect(() => t.reads.read(t.actor, { ...target, instance: reloaded.instance })).toThrow(/^component_document_changed$/)
    // The new instance starts empty: nothing inherited.
    expect(t.reads.read(t.actor, { ...target, instance: reloaded.instance, generation: 2 }).values).toEqual({})
    // Edge removed between list and read: refused like a component that never existed.
    const listed = t.reads.list(t.actor)[0]
    t.edges.delete(a.nodeId)
    expect(() => t.reads.read(t.actor, { nodeId: listed.nodeId, instance: listed.instance!, generation: listed.generation! })).toThrow(/^component_not_connected$/)
    expect(() => t.reads.read(t.actor, { nodeId: randomUUID(), instance: randomUUID(), generation: 1 })).toThrow(/^component_not_connected$/)
    // Connecting again reads again (removing the edge does not erase the state).
    t.edges.add(a.nodeId)
    t.exposed.expose(reloaded, 'contador', 5)
    expect(t.reads.read(t.actor, { ...target, instance: reloaded.instance, generation: 2 }).values.contador.value).toBe(5)
  })
  it('never shows another workspace, a node out of the layout, a preview or an instance not attached', () => {
    const t = setup()
    const foreign = t.card('Contador', t.other)
    t.exposed.expose(foreign, 'contador', 1)
    t.edges.add(foreign.nodeId)
    expect(t.reads.list(t.actor)).toEqual([])
    expect(() => t.reads.read(t.actor, { nodeId: foreign.nodeId, instance: foreign.instance, generation: 1 })).toThrow(/^component_not_connected$/)
    // A preview has no node: even with a binding naming a connected node of this workspace, it is no card.
    const a = t.card('Contador')
    t.edges.add(a.nodeId)
    const preview = binding(t.workspace, a.nodeId, 7)
    t.exposed.open(preview, 'preview')
    t.exposed.expose(preview, 'contador', 99)
    t.cards.push({ binding: preview, exposes })
    expect(t.reads.list(t.actor).map(row => row.instance)).toEqual([a.instance])
    expect(() => t.reads.read(t.actor, { nodeId: a.nodeId, instance: preview.instance, generation: 7 })).toThrow(/^component_document_changed$/)
    // Reserved but not attached (no exposed state): the node shows as disconnected.
    t.exposed.close(a.instance)
    expect(t.reads.list(t.actor)).toEqual([{ nodeId: a.nodeId, name: 'Contador', componentId: 'contador', instance: null, generation: null, state: 'disconnected', keys: [], messages: null }])
    expect(t.reads.summary(t.actor)[0]).toMatchObject({ state: 'disconnected', keys: 0 })
    // Removed from the layout: gone, even with its instance alive.
    t.exposed.open(a, 'card')
    t.nodes.set(t.workspace, [])
    expect(t.reads.list(t.actor)).toEqual([])
    expect(() => t.reads.read(t.actor, { nodeId: a.nodeId, instance: a.instance, generation: 1 })).toThrow(/^component_not_connected$/)
  })
  it('lists duplicate names and two live instances of one node (newest generation first)', () => {
    const t = setup()
    const a = t.card('Contador'), b = t.card('Contador')
    t.edges.add(a.nodeId).add(b.nodeId)
    const second = ComponentBinding.parse({ ...a, instance: randomUUID(), generation: 2 })
    t.cards.push({ binding: second, exposes })
    t.exposed.open(second, 'card')
    const rows = t.reads.list(t.actor)
    expect(rows.map(row => [row.nodeId, row.generation])).toEqual([[a.nodeId, 2], [a.nodeId, 1], [b.nodeId, 1]])
    expect(t.reads.summary(t.actor).map(row => row.nodeId)).toEqual([a.nodeId, b.nodeId])
  })
  it('fails a read over 512 KiB with its envelope, asking for --key', () => {
    const t = setup()
    const nodeId = randomUUID(), value = binding(t.workspace, nodeId)
    const big = 'x'.repeat(COMPONENT_READ_RESPONSE_BYTES / 4)
    const values = Object.fromEntries(['a', 'b', 'c', 'd'].map(key => [key, { value: big, bytes: big.length + 2, updatedAt: 1, revision: 1 }]))
    const reads = new ComponentReads({
      nodes: () => [{ nodeId, title: 'Grande', componentId: 'contador' }],
      cards: () => [{ binding: value, exposes: [] }],
      exposed: { snapshot: () => ({ binding: value, kind: 'card', revision: 4, values }) },
      live: () => true,
      connected: () => true,
      messages: unused
    })
    expect(() => reads.read(t.actor, { nodeId, instance: value.instance, generation: 1 })).toThrow(/^component_limit_exceeded: .*--key/)
    expect(reads.read(t.actor, { nodeId, instance: value.instance, generation: 1, key: 'a' }).values.a.value).toBe(big)
  })
  it('counts the escaped output: C1/Cf values within the instance limits still fail over 512 KiB, one key passes', () => {
    const t = setup()
    const a = t.card('Contador')
    t.edges.add(a.nodeId)
    // Real state: four keys of U+009B (CSI) and U+202E (bidi), each 65522 bytes as the host's JSON, 262088 in all.
    for (const [index, char] of ['\u009b', '\u202e', '\u009b', '\u202e'].entries()) t.exposed.expose(a, `k${index}`, char.repeat(char === '\u009b' ? 32760 : 21840))
    const target = { nodeId: a.nodeId, instance: a.instance, generation: 1 }
    expect(() => t.reads.read(t.actor, target)).toThrow(/^component_limit_exceeded: .*--key/)
    for (const key of ['k0', 'k1']) {
      const one = t.reads.read(t.actor, { ...target, key })
      expect(Buffer.byteLength(componentSafeText(JSON.stringify(one)))).toBeLessThanOrEqual(COMPONENT_READ_RESPONSE_BYTES)
    }
  })
})
describe('component send (v1.3, Mensagens decision 2)', () => {
  const label = { name: 'Codex #1', provider: 'codex' }
  const text = (target: { nodeId: string, instance: string, generation: number }, data = 'oi') => ({ nodeId: target.nodeId, instance: target.instance, generation: target.generation, kind: 'text', data })
  it('lists each instance\'s messages state and delivers to the exact binding with the actor as sender', () => {
    const t = setup()
    const a = t.card('Contador'), mute = t.card('Mudo', t.workspace, 1, false)
    t.edges.add(a.nodeId).add(mute.nodeId)
    expect(t.reads.list(t.actor).map(row => row.messages)).toEqual([{ accepted: true, listening: false, description: 'ajusta o contador' }, { accepted: false, listening: false }])
    expect(t.reads.summary(t.actor).map(row => row.messages)).toEqual([true, false])
    t.listening.add(a.instance).add(mute.instance)
    expect(t.reads.list(t.actor)[0].messages).toEqual({ accepted: true, listening: true, description: 'ajusta o contador' })
    expect(t.reads.send(t.actor, label, { ...text(a), kind: 'json', data: '{"contador":5}' })).toEqual({ delivered: true, id: 'm1' })
    expect(t.posted).toEqual([{ instance: a.instance, envelope: { id: 'm1', from: { agentId: t.actor.agentId, name: 'Codex #1', provider: 'codex' }, at: t.clock.now, payload: { contador: 5 } } }])
    expect(t.reads.send(t.actor, label, text(a, 'olá')).id).toBe('m2')
    expect(t.posted[1].envelope.payload).toBe('olá')
    expect(() => t.reads.send(t.actor, label, text(mute))).toThrow(/^component_not_accepting$/)
    t.listening.delete(a.instance)
    expect(() => t.reads.send(t.actor, label, text(a))).toThrow(/^component_not_listening$/)
    // The input names the target only: an actor, a sender or extra fields are refused by the schema.
    t.listening.add(a.instance)
    for (const extra of [{ agentId: randomUUID() }, { from: { agentId: 'x', name: 'y', provider: 'z' } }, { workspaceId: t.workspace }]) expect(() => t.reads.send(t.actor, label, { ...text(a), ...extra })).toThrow()
    expect(t.posted).toHaveLength(2)
    // A connection the router no longer holds: listed as not listening (its declaration still shows), never sent.
    t.targets.delete(a.instance)
    expect(t.reads.list(t.actor)[0].messages).toEqual({ accepted: true, listening: false, description: 'ajusta o contador' })
    expect(() => t.reads.send(t.actor, label, text(a))).toThrow(/^component_document_changed$/)
  })
  it('refuses an old actor or generation, an edge removed between list and send and a stale binding before revealing the listener', () => {
    const t = setup()
    const a = t.card('Contador')
    t.edges.add(a.nodeId)
    t.listening.add(a.instance)
    const listed = t.reads.list(t.actor)[0]
    const target = { nodeId: listed.nodeId, instance: listed.instance!, generation: listed.generation! }
    expect(() => t.reads.send({ ...t.actor, generation: 2 }, label, text(target))).toThrow(/^component_not_connected$/)
    expect(() => t.reads.send({ ...t.actor, agentId: randomUUID() }, label, text(target))).toThrow(/^component_not_connected$/)
    t.state.live = false
    expect(() => t.reads.send(t.actor, label, text(target))).toThrow(/^component_not_connected$/)
    t.state.live = true
    t.edges.delete(a.nodeId)
    expect(() => t.reads.send(t.actor, label, text(target))).toThrow(/^component_not_connected$/)
    // The generic refusal comes first: not accepting, not listening, an oversized payload or a spent budget never show.
    const mute = t.card('Mudo', t.workspace, 1, false)
    for (const value of [mute, a]) expect(() => t.reads.send(t.actor, label, text(value, 'x'.repeat(70000)))).toThrow(/^component_not_connected$/)
    expect(() => t.reads.send(t.actor, label, text({ nodeId: randomUUID(), instance: randomUUID(), generation: 1 }))).toThrow(/^component_not_connected$/)
    // Out of the layout, even with the edge and the live, listening instance.
    t.edges.add(a.nodeId)
    t.nodes.set(t.workspace, t.nodes.get(t.workspace)!.filter(node => node.nodeId !== a.nodeId))
    expect(() => t.reads.send(t.actor, label, text(target))).toThrow(/^component_not_connected$/)
    t.nodes.get(t.workspace)!.push({ nodeId: a.nodeId, title: 'Contador', componentId: 'contador' })
    // Another componentId on the same node (the card now shows another package): not this instance.
    t.nodes.set(t.workspace, t.nodes.get(t.workspace)!.map(node => node.nodeId === a.nodeId ? { ...node, componentId: 'outro' } : node))
    expect(() => t.reads.send(t.actor, label, text(target))).toThrow(/^component_document_changed$/)
    t.nodes.set(t.workspace, t.nodes.get(t.workspace)!.map(node => node.nodeId === a.nodeId ? { ...node, componentId: 'contador' } : node))
    expect(t.reads.send(t.actor, label, text(target)).delivered).toBe(true)
    // Reloaded: the old binding fails and nothing reaches the new instance (never redirected), even when it listens.
    t.exposed.close(a.instance)
    t.targets.delete(a.instance)
    t.cards.splice(t.cards.findIndex(card => card.binding.instance === a.instance), 1)
    const reloaded = ComponentBinding.parse({ ...a, instance: randomUUID(), generation: 2 })
    t.cards.push({ binding: reloaded, exposes, messages: { description: 'ajusta o contador' } })
    t.exposed.open(reloaded, 'card')
    t.connect(reloaded, true)
    t.listening.add(reloaded.instance)
    const before = t.posted.length
    expect(() => t.reads.send(t.actor, label, text(target))).toThrow(/^component_document_changed$/)
    expect(() => t.reads.send(t.actor, label, text({ ...target, instance: reloaded.instance }))).toThrow(/^component_document_changed$/)
    expect(t.posted).toHaveLength(before)
    expect(t.reads.send(t.actor, label, text({ ...target, instance: reloaded.instance, generation: 2 })).delivered).toBe(true)
    expect(t.posted.at(-1)!.instance).toBe(reloaded.instance)
    // The router's connection under the same instance id but another manifest (a hash the card does not carry): refused.
    t.connect(ComponentBinding.parse({ ...reloaded, manifestHash: 'b'.repeat(64) }), true)
    expect(() => t.reads.send(t.actor, label, text({ ...target, instance: reloaded.instance, generation: 2 }))).toThrow(/^component_document_changed$/)
  })
  it('never targets a preview, even one attached under a connected node\'s binding', () => {
    const t = setup()
    const a = t.card('Contador')
    t.edges.add(a.nodeId)
    const preview = binding(t.workspace, a.nodeId, 7)
    t.exposed.open(preview, 'preview')
    t.cards.push({ binding: preview, exposes, messages: { description: 'x' } })
    t.connect(preview, true, 'preview')
    t.listening.add(preview.instance)
    expect(() => t.reads.send(t.actor, label, text({ nodeId: a.nodeId, instance: preview.instance, generation: 7 }))).toThrow(/^component_document_changed$/)
    // Even if the bridge listed it as a card, the router's connection says preview: the inbox refuses the kind.
    t.exposed.close(preview.instance)
    t.exposed.open(preview, 'card')
    expect(() => t.reads.send(t.actor, label, text({ nodeId: a.nodeId, instance: preview.instance, generation: 7 }))).toThrow(/^component_document_changed$/)
    expect(t.posted).toEqual([])
  })
  it('caps an agent at 30/s across instances (fan-out), refused without a queue, and the next second admits again', () => {
    const t = setup()
    const cards = [t.card('A'), t.card('B'), t.card('C'), t.card('D')]
    for (const value of cards) { t.edges.add(value.nodeId); t.listening.add(value.instance) }
    for (const value of cards.slice(0, 3)) for (let i = 0; i < COMPONENT_MESSAGE_PAIR_RATE; i++) t.reads.send(t.actor, label, text(value))
    expect(t.posted).toHaveLength(COMPONENT_MESSAGE_AGENT_RATE)
    // A fourth component, untouched: the agent's own budget is spent.
    expect(() => t.reads.send(t.actor, label, text(cards[3]))).toThrow(/^component_limit_exceeded$/)
    // The limit error never carries the payload.
    try { t.reads.send(t.actor, label, text(cards[3], 'segredo')) } catch (error) { expect(String(error)).not.toContain('segredo') }
    expect(t.posted).toHaveLength(COMPONENT_MESSAGE_AGENT_RATE)
    t.clock.now += 1000
    expect(t.reads.send(t.actor, label, text(cards[3])).delivered).toBe(true)
  })
})
describe('dispatcher component.list/read', () => {
  it('serves the caller as actor and adds its connected components to stcore list', async () => {
    const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
    const session = testAgent(registry, randomUUID())
    const dispatcher = new Dispatcher(registry, requests)
    try {
      expect(await dispatcher.rpc(session, 'component.list', {})).toEqual([])
      await expect(dispatcher.rpc(session, 'component.read', { nodeId: randomUUID(), instance: randomUUID(), generation: 1 })).rejects.toThrow('component_not_connected')
      await expect(dispatcher.rpc(session, 'component.send', { nodeId: randomUUID(), instance: randomUUID(), generation: 1, kind: 'text', data: 'oi' })).rejects.toThrow('component_not_connected')
      const nodeId = randomUUID(), value = binding(session.workspaceId, nodeId)
      const exposed = new ComponentExposed()
      exposed.open(value, 'card')
      exposed.expose(value, 'contador', 2)
      const seen: ComponentReadActor[] = []
      const posted: ComponentMessageEnvelope[] = []
      const inbox = new ComponentInbox({ id: () => 'm1', target: instance => instance === value.instance ? {
        binding: value, kind: 'card', manifest: { messages: { description: 'd' } } as unknown as ComponentManifest, listening: () => true, post: envelope => { posted.push(envelope) }
      } : undefined })
      dispatcher.useComponents(new ComponentReads({
        nodes: () => [{ nodeId, title: 'Contador', componentId: 'contador' }],
        cards: () => [{ binding: value, exposes }],
        exposed,
        live: actor => { seen.push(actor); return true },
        connected: (agentId, node) => agentId === session.id && node === nodeId,
        messages: inbox
      }))
      expect(() => dispatcher.useComponents({} as ComponentReads)).toThrow('components_already_started')
      expect((await dispatcher.rpc(session, 'component.list', {}) as { instance: string }[])[0].instance).toBe(value.instance)
      await expect(dispatcher.rpc(session, 'component.list', { extra: 1 })).rejects.toThrow()
      expect(await dispatcher.rpc(session, 'component.read', { nodeId, instance: value.instance, generation: 1 })).toMatchObject({ untrusted: true, values: { contador: { value: 2 } } })
      expect(seen.at(-1)).toEqual({ workspaceId: session.workspaceId, agentId: session.id, generation: session.generation })
      expect((await dispatcher.rpc(session, 'list', {}) as { type: string }[]).filter(row => row.type === 'component')).toEqual([{ id: nodeId, nodeId, title: 'Contador', type: 'component', componentId: 'contador', state: 'connected', keys: 1, messages: false }])
      // component.send: the actor and its labels from the authenticated session (its card's title; its CLI, unknown without the engine).
      seen.length = 0
      expect(await dispatcher.rpc(session, 'component.send', { nodeId, instance: value.instance, generation: 1, kind: 'text', data: 'oi' })).toEqual({ delivered: true, id: 'm1' })
      expect(seen.at(-1)).toEqual({ workspaceId: session.workspaceId, agentId: session.id, generation: session.generation })
      expect(posted).toEqual([{ id: 'm1', from: { agentId: session.id, name: 'sem card', provider: 'engine' }, at: expect.any(Number), payload: 'oi' }])
      await expect(dispatcher.rpc(session, 'component.send', { nodeId, instance: value.instance, generation: 1, kind: 'text', data: 'oi', agentId: randomUUID() })).rejects.toThrow()
      expect(posted).toHaveLength(1)
    } finally {
      await dispatcher.close()
      db.close()
    }
  })
})
