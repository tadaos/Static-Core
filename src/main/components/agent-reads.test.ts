import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { ComponentBinding, COMPONENT_READ_RESPONSE_BYTES, componentSafeText, type ComponentExpose } from '../../../packages/protocol/components'
import { ComponentExposed } from './exposed'
import { ComponentReads, type ComponentReadActor, type ComponentReadCard, type ComponentReadNode } from './agent-reads'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'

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
  const reads = new ComponentReads({
    nodes: id => nodes.get(id) ?? [],
    cards: () => cards,
    exposed,
    live: value => state.live && value.agentId === actor.agentId && value.generation === actor.generation && value.workspaceId === actor.workspaceId,
    connected: (agentId, nodeId) => agentId === agent && edges.has(nodeId)
  })
  // A component card on the canvas, its live instance attached (the router opens its exposed state on attach).
  const card = (title: string, ws = workspace, generation = 1) => {
    const nodeId = randomUUID(), value = binding(ws, nodeId, generation)
    nodes.get(ws)!.push({ nodeId, title, componentId: 'contador' })
    cards.push({ binding: value, exposes })
    exposed.open(value, 'card')
    return value
  }
  return { workspace, other, actor, nodes, cards, edges, state, exposed, reads, card }
}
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
    expect(t.reads.summary(t.actor)).toEqual([{ id: a.nodeId, nodeId: a.nodeId, title: 'Contador', type: 'component', componentId: 'contador', state: 'connected', keys: 2 }])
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
    expect(t.reads.list(t.actor)).toEqual([{ nodeId: a.nodeId, name: 'Contador', componentId: 'contador', instance: null, generation: null, state: 'disconnected', keys: [] }])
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
      connected: () => true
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
describe('dispatcher component.list/read', () => {
  it('serves the caller as actor and adds its connected components to stcore list', async () => {
    const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
    const session = registry.create(randomUUID(), 'codex')
    const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [])
    try {
      expect(await dispatcher.rpc(session, 'component.list', {})).toEqual([])
      await expect(dispatcher.rpc(session, 'component.read', { nodeId: randomUUID(), instance: randomUUID(), generation: 1 })).rejects.toThrow('component_not_connected')
      const nodeId = randomUUID(), value = binding(session.workspaceId, nodeId)
      const exposed = new ComponentExposed()
      exposed.open(value, 'card')
      exposed.expose(value, 'contador', 2)
      const seen: ComponentReadActor[] = []
      dispatcher.useComponents(new ComponentReads({
        nodes: () => [{ nodeId, title: 'Contador', componentId: 'contador' }],
        cards: () => [{ binding: value, exposes }],
        exposed,
        live: actor => { seen.push(actor); return true },
        connected: (agentId, node) => agentId === session.id && node === nodeId
      }))
      expect(() => dispatcher.useComponents({} as ComponentReads)).toThrow('components_already_started')
      expect((await dispatcher.rpc(session, 'component.list', {}) as { instance: string }[])[0].instance).toBe(value.instance)
      await expect(dispatcher.rpc(session, 'component.list', { extra: 1 })).rejects.toThrow()
      expect(await dispatcher.rpc(session, 'component.read', { nodeId, instance: value.instance, generation: 1 })).toMatchObject({ untrusted: true, values: { contador: { value: 2 } } })
      expect(seen.at(-1)).toEqual({ workspaceId: session.workspaceId, agentId: session.id, generation: session.generation })
      expect((await dispatcher.rpc(session, 'list', {}) as { type: string }[]).filter(row => row.type === 'component')).toEqual([{ id: nodeId, nodeId, title: 'Contador', type: 'component', componentId: 'contador', state: 'connected', keys: 1 }])
    } finally {
      await dispatcher.close()
      db.close()
    }
  })
})
