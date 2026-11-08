import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { componentSwitchedData, type ComponentManifest } from '../../../packages/protocol/components'
import { migrate } from '../database'
import { proofOf, proven } from '../wiring/component-grants'
import { ComponentBridge, type ComponentPort } from './bridge'
import { ComponentRouter } from './router'
import { ComponentReadApi } from './api'
import { Store } from '../store'
import type { Layout } from '../../../packages/protocol'
import { ComponentReservationGate } from './studio'
import { keepComponentIdentity, switchComponent, switchRelated, type SwitchDeps, type SwitchNode, type SwitchPackage } from './switch'

const manifest = (id: string, origin?: string): ComponentManifest => ({ schemaVersion: 1, id, name: id, icon: 'component', defaultSize: { width: 200, height: 200 }, requests: { agents: true }, ...(origin ? { origin } : {}) })
const factoryPkg = (id: string): SwitchPackage => ({ manifest: manifest(id), factory: true })
const userPkg = (id: string, origin?: string): SwitchPackage => ({ manifest: manifest(id, origin), factory: false })
const code = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: Error) => error.message)
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

// A model of wiring/components.ts around one card: the saved node, the card's epoch and instance (component:reserve
// takes the gate's ticket and an epoch before reading the package, and checks both and the node's componentId after),
// the bridge with a router whose detach aborts the instance's calls in flight, and component:switch's deps.
function harness(packages: Record<string, SwitchPackage | undefined>, initial: { componentId: string, componentOrigin?: string }) {
  const workspaceId = randomUUID(), nodeId = randomUUID()
  let node: SwitchNode | undefined = { workspaceId, nodeId, ...initial }
  let epoch = 0, closed = false, instance: string | undefined
  // The real router: detach aborts the connection's calls in flight (api.invoke is spied per test).
  const api = new ComponentReadApi({ workspace: id => ({ id, name: 'W', cwd: '.' }), agents: {} as never, decision: () => true, theme: () => ({}) })
  const router = new ComponentRouter(api)
  vi.spyOn(router, 'detach')
  const port: ComponentPort = { on: vi.fn(), start: vi.fn(), close: vi.fn(), postMessage: vi.fn() }
  const bridge = new ComponentBridge({ channel: () => ({ port1: port, port2: port }), transfer: vi.fn(), escape: vi.fn(), router })
  const gate = new ComponentReservationGate(vi.fn())
  const order: string[] = []
  const pauses = new Map<string, Promise<void>>()
  const load = async (componentId: string) => {
    await pauses.get(componentId)
    const pkg = packages[componentId]
    if (!pkg) throw new Error('ENOENT')
    return pkg
  }
  const current = () => { if (!node || closed) throw new Error('component_not_found'); return { ...node } }
  const reserve = async () => {
    const target = current(), mine = ++epoch, ticket = gate.ticket(target.componentId)
    const pkg = await load(target.componentId)
    if (closed || epoch !== mine || !gate.valid(target.componentId, ticket) || current().componentId !== target.componentId) throw new Error('component_document_changed')
    const reservation = bridge.reserve(workspaceId, nodeId, { root: '', manifest: pkg.manifest, manifestHash: 'a'.repeat(64) }, 1)
    instance = reservation.binding.instance
    return reservation.binding
  }
  const deps: SwitchDeps = {
    node: (workspace, id) => { const value = current(); if (workspace !== value.workspaceId || id !== value.nodeId) throw new Error('component_not_found'); return value },
    load,
    ticket: id => gate.ticket(id),
    valid: (id, ticket) => gate.valid(id, ticket),
    end: () => { order.push('end'); epoch++; if (instance) bridge.destroy(instance); instance = undefined },
    save: (_target, result) => { order.push('save'); node = componentSwitchedData(node!, result) },
    closed: () => closed
  }
  return {
    workspaceId, nodeId, bridge, gate, router, api, order, pauses, reserve, deps,
    node: () => node, setNode: (value: SwitchNode | undefined) => { node = value }, close: () => { closed = true },
    switch: (componentId: string) => switchComponent(deps, { workspaceId, nodeId, componentId })
  }
}

describe('component switch: relation (decision 3)', () => {
  it('relates a factory component and a user package whose origin is its id, both ways only', () => {
    expect(switchRelated({ id: 'hello', pkg: factoryPkg('hello') }, { id: 'hello-copy', pkg: userPkg('hello-copy', 'hello') })).toBe(true)
    expect(switchRelated({ id: 'hello-copy', pkg: userPkg('hello-copy', 'hello') }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(true)
    // The -copy suffix proves nothing without origin.
    expect(switchRelated({ id: 'hello', pkg: factoryPkg('hello') }, { id: 'hello-copy', pkg: userPkg('hello-copy') })).toBe(false)
    expect(switchRelated({ id: 'hello-copy', pkg: userPkg('hello-copy') }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(false)
    // Another factory's copy, two user packages, two factory ones, the same id.
    expect(switchRelated({ id: 'hello', pkg: factoryPkg('hello') }, { id: 'status-copy', pkg: userPkg('status-copy', 'status') })).toBe(false)
    expect(switchRelated({ id: 'mine', pkg: userPkg('mine', 'hello') }, { id: 'mine-copy', pkg: userPkg('mine-copy', 'mine') })).toBe(false)
    expect(switchRelated({ id: 'hello', pkg: factoryPkg('hello') }, { id: 'status', pkg: factoryPkg('status') })).toBe(false)
    expect(switchRelated({ id: 'hello', pkg: factoryPkg('hello') }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(false)
    // A copy that is gone: only the origin recorded in the node, and only to a factory one.
    expect(switchRelated({ id: 'hello-copy', pkg: null, recorded: 'hello' }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(true)
    expect(switchRelated({ id: 'hello-copy', pkg: null }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(false)
    expect(switchRelated({ id: 'hello-copy', pkg: null, recorded: 'status' }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(false)
    expect(switchRelated({ id: 'hello', pkg: null, recorded: 'hello' }, { id: 'hello-copy', pkg: userPkg('hello-copy', 'hello') })).toBe(false)
    // A copy that parses decides by its own manifest, not by what the node recorded.
    expect(switchRelated({ id: 'hello-copy', pkg: userPkg('hello-copy'), recorded: 'hello' }, { id: 'hello', pkg: factoryPkg('hello') })).toBe(false)
  })
})

describe('component switch: component:switch (decision 4)', () => {
  const packages = { hello: factoryPkg('hello'), status: factoryPkg('status'), 'hello-copy': userPkg('hello-copy', 'hello'), 'hello-copy-2': userPkg('hello-copy-2'), 'other-copy': userPkg('other-copy', 'status') }

  it('switches a factory card to its copy and back, ending the instance before saving the node', async () => {
    const h = harness(packages, { componentId: 'hello' })
    const old = await h.reserve()
    expect(await h.switch('hello-copy')).toEqual({ componentId: 'hello-copy', componentOrigin: 'hello' })
    expect(h.order).toEqual(['end', 'save'])
    expect(h.bridge.card(old.instance)).toBeUndefined()
    expect(h.node()).toMatchObject({ componentId: 'hello-copy', componentOrigin: 'hello' })
    const copy = await h.reserve()
    expect(copy.componentId).toBe('hello-copy')
    expect(await h.switch('hello')).toEqual({ componentId: 'hello' })
    expect(h.node()).toEqual({ workspaceId: h.workspaceId, nodeId: h.nodeId, componentId: 'hello' })
  })

  it('refuses a relation by suffix alone, another factory, the same id, a missing or invalid target', async () => {
    const h = harness(packages, { componentId: 'hello' })
    await h.reserve()
    expect(await code(h.switch('hello-copy-2'))).toBe('component_switch_denied')
    expect(await code(h.switch('other-copy'))).toBe('component_switch_denied')
    expect(await code(h.switch('status'))).toBe('component_switch_denied')
    expect(await code(h.switch('hello'))).toBe('component_switch_denied')
    expect(await code(h.switch('nope-copy'))).toBe('component_manifest_invalid')
    expect(await code(switchComponent(h.deps, { workspaceId: h.workspaceId, nodeId: h.nodeId, componentId: '../x' }))).toBe('component_protocol_invalid')
    expect(await code(switchComponent(h.deps, { workspaceId: h.workspaceId, nodeId: h.nodeId, componentId: 'hello-copy', extra: 1 }))).toBe('component_protocol_invalid')
    // Nothing ended, nothing saved.
    expect(h.order).toEqual([])
    expect(h.node()?.componentId).toBe('hello')
  })

  it('goes back to the original from a copy that is gone only through the recorded origin', async () => {
    const gone = harness({ hello: factoryPkg('hello') }, { componentId: 'hello-copy', componentOrigin: 'hello' })
    expect(await gone.switch('hello')).toEqual({ componentId: 'hello' })
    expect(gone.node()?.componentOrigin).toBeUndefined()
    const unrecorded = harness({ hello: factoryPkg('hello') }, { componentId: 'hello-copy' })
    expect(await code(unrecorded.switch('hello'))).toBe('component_switch_denied')
  })

  it('refuses a reservation that was reading the old package when the switch landed', async () => {
    const h = harness(packages, { componentId: 'hello' })
    const pause = deferred()
    h.pauses.set('hello', pause.promise)
    const reserving = code(h.reserve())
    h.pauses.delete('hello')
    // The switch reads both packages too; let it read hello without the pause.
    expect(await h.switch('hello-copy')).toMatchObject({ componentId: 'hello-copy' })
    pause.resolve()
    expect(await reserving).toBe('component_document_changed')
  })

  it('refuses a switch whose node changed, closed or whose package was swapped while it read', async () => {
    for (const change of ['node', 'removed', 'closed', 'studio'] as const) {
      const h = harness(packages, { componentId: 'hello' })
      await h.reserve()
      const pause = deferred()
      h.pauses.set('hello-copy', pause.promise)
      const switching = code(h.switch('hello-copy'))
      await Promise.resolve()
      let release: (() => void) | undefined
      if (change === 'node') h.setNode({ ...h.node()!, componentId: 'status' })
      if (change === 'removed') h.setNode(undefined)
      if (change === 'closed') h.close()
      if (change === 'studio') release = h.gate.hold('hello-copy')
      pause.resolve()
      expect(await switching).toBe({ node: 'component_document_changed', removed: 'component_not_found', closed: 'component_shutdown', studio: 'component_document_changed' }[change])
      release?.()
      expect(h.order).toEqual([])
    }
  })

  it('aborts the old instance http call in flight through the real router, drops its answer and refuses its proof', async () => {
    const h = harness(packages, { componentId: 'hello' })
    const old = await h.reserve(), proof = proofOf(old)
    // The connection the echo would attach, with an http.request that never answers by itself.
    const sent: unknown[] = []
    h.router.attach(old, { ...manifest('hello'), requests: { http: ['https://a.test'] } }, message => sent.push(message), () => true)
    let signal: AbortSignal | undefined
    vi.spyOn(h.api, 'invoke').mockImplementation((_binding, _request, current) => { signal = current; return new Promise(() => {}) })
    const pending = h.router.receive(old.instance, { version: 1, kind: 'request', requestId: randomUUID(), method: 'http.request', params: { url: 'https://a.test/x' } })
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal?.aborted).toBe(false)
    await h.switch('hello-copy')
    expect(h.router.detach).toHaveBeenCalledWith(old.instance)
    await pending
    expect(signal?.aborted).toBe(true)
    expect(sent).toEqual([])
    expect(() => proven(h.bridge.card(old.instance)?.binding, { workspaceId: h.workspaceId, nodeId: h.nodeId }, proof)).toThrow('component_document_changed')
    const next = await h.reserve()
    expect(() => proven(next, { workspaceId: h.workspaceId, nodeId: h.nodeId }, proof)).toThrow('component_document_changed')
    expect(proven(next, { workspaceId: h.workspaceId, nodeId: h.nodeId }, proofOf(next)).componentId).toBe('hello-copy')
  })

  it('copies no grant: the source keeps its decisions, the target only its own', async () => {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const h = harness(packages, { componentId: 'hello' })
    db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(h.workspaceId, 'Test', '.', '{}')
    db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?)').run('hello', 'a'.repeat(64), h.workspaceId, 'agents', 1)
    const rows = () => db.prepare('SELECT component_id, capability FROM component_decisions ORDER BY component_id').all()
    const before = rows()
    await h.reserve()
    await h.switch('hello-copy')
    expect(rows()).toEqual(before)
    expect(rows().some(row => (row as { component_id: string }).component_id === 'hello-copy')).toBe(false)
  })
})

describe('component switch: a layout save crossing it (RECUSO P2)', () => {
  // What layout:save does (wiring/ipc-workspaces.ts) before writing: the saved component cards keep main's identity.
  const layoutSave = (store: Store, workspaceId: string, layout: Layout) => store.saveLayout(workspaceId, keepComponentIdentity(store.workspace(workspaceId).layout, layout))
  function setup() {
    const store = new Store(':memory:'), workspace = store.create('p', process.cwd()), nodeId = randomUUID(), other = randomUUID()
    const layout: Layout = { nodes: [
      { id: nodeId, type: 'component', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Olá', componentId: 'hello' } },
      { id: other, type: 'note', schemaVersion: 1, position: { x: 500, y: 0 }, data: { title: 'Nota' } }
    ], edges: [] }
    store.saveLayout(workspace.id, layout)
    const packages: Record<string, SwitchPackage> = { hello: factoryPkg('hello'), 'hello-copy': userPkg('hello-copy', 'hello') }
    const pauses = new Map<string, Promise<void>>()
    const deps: SwitchDeps = {
      node: (workspaceId, id) => {
        const card = store.workspace(workspaceId).layout.nodes.find(each => each.id === id && each.type === 'component')
        if (!card) throw new Error('component_not_found')
        return { workspaceId, nodeId: id, componentId: String(card.data.componentId), ...(typeof card.data.componentOrigin === 'string' ? { componentOrigin: card.data.componentOrigin } : {}) }
      },
      load: async id => { await pauses.get(id); return packages[id] ?? Promise.reject(new Error('ENOENT')) },
      ticket: () => 0, valid: () => true, end: () => {}, closed: () => false,
      save: (target, result) => {
        const saved = store.workspace(target.workspaceId).layout
        store.saveLayout(target.workspaceId, { ...saved, nodes: saved.nodes.map(each => each.id === target.nodeId ? { ...each, data: componentSwitchedData(each.data, result) } : each) })
      }
    }
    const card = () => store.workspace(workspace.id).layout.nodes.find(each => each.id === nodeId)!
    return { store, workspaceId: workspace.id, nodeId, layout, deps, pauses, card }
  }

  it('a stale save (the card dragged while the switch read) arriving after it keeps the move and the switched identity, with no later save', async () => {
    const s = setup(), pause = deferred()
    s.pauses.set('hello-copy', pause.promise)
    const switching = switchComponent(s.deps, { workspaceId: s.workspaceId, nodeId: s.nodeId, componentId: 'hello-copy' })
    // The renderer drags the card: its queued save still says hello.
    const stale: Layout = { ...s.layout, nodes: s.layout.nodes.map(node => node.id === s.nodeId ? { ...node, position: { x: 40, y: 60 } } : node) }
    pause.resolve()
    expect(await switching).toEqual({ componentId: 'hello-copy', componentOrigin: 'hello' })
    layoutSave(s.store, s.workspaceId, stale)
    // The renderer's next save fails (never reaches main): main and the disk are already on the copy.
    expect(s.card()).toMatchObject({ position: { x: 40, y: 60 }, data: { componentId: 'hello-copy', componentOrigin: 'hello', title: 'Olá' } })
  })

  it('a stale save landing before the switch publishes changes nothing it should not', async () => {
    const s = setup(), pause = deferred()
    s.pauses.set('hello-copy', pause.promise)
    const switching = switchComponent(s.deps, { workspaceId: s.workspaceId, nodeId: s.nodeId, componentId: 'hello-copy' })
    layoutSave(s.store, s.workspaceId, { ...s.layout, nodes: s.layout.nodes.map(node => node.id === s.nodeId ? { ...node, position: { x: 7, y: 8 } } : node) })
    pause.resolve()
    await switching
    expect(s.card()).toMatchObject({ position: { x: 7, y: 8 }, data: { componentId: 'hello-copy', componentOrigin: 'hello' } })
  })

  it('a save never changes or drops a saved card identity, but a new card brings its own', () => {
    const s = setup()
    layoutSave(s.store, s.workspaceId, { ...s.layout, nodes: s.layout.nodes.map(node => node.id === s.nodeId ? { ...node, data: { title: 'Renomeado', componentId: 'status', componentOrigin: 'status' } } : node) })
    expect(s.card().data).toEqual({ title: 'Renomeado', componentId: 'hello' })
    const fresh = randomUUID()
    layoutSave(s.store, s.workspaceId, { ...s.layout, nodes: [...s.layout.nodes, { id: fresh, type: 'component', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'C', componentId: 'hello-copy', componentOrigin: 'hello' } }] })
    expect(s.store.workspace(s.workspaceId).layout.nodes.find(node => node.id === fresh)?.data).toMatchObject({ componentId: 'hello-copy', componentOrigin: 'hello' })
  })
})
