import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { ComponentBinding, ComponentManifest, COMPONENT_EXPOSE_RATE } from '../../../packages/protocol/components'
import { ComponentReadApi } from './api'
import { ComponentAgents } from './agents'
import { ComponentRouter } from './router'
import { ComponentBridge, type ComponentPort } from './bridge'
import { ComponentExposed } from './exposed'
import { componentSdk } from './protocol'

const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: {} })
const binding = (workspaceId: string = randomUUID(), nodeId: string = randomUUID(), generation = 1) => ComponentBinding.parse({ workspaceId, nodeId, componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation })
// A JSON string value whose JSON text is exactly n bytes (the quotes count).
const sized = (n: number) => 'x'.repeat(n - 2)
function setup() {
  const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'unknown', cards: () => [] })
  const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Workspace', cwd: '/w' }), decision: () => false, agents, theme: () => ({}) })
  const changed = vi.fn()
  let now = 1_000_000
  const exposed = new ComponentExposed({ now: () => now, changed })
  const router = new ComponentRouter(api, () => now, exposed)
  const messages: { result?: { ok: boolean, value?: unknown, code?: string } }[] = []
  const attach = (target = binding(), kind: 'card' | 'preview' = 'card') => {
    router.attach(target, manifest, message => messages.push(message as typeof messages[number]), () => true, kind)
    return target
  }
  const call = async (target: ComponentBinding, method: string, params: object = {}) => {
    const before = messages.length
    const accepted = await router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
    return { accepted, result: messages.length > before ? messages.at(-1)!.result : undefined }
  }
  return { exposed, router, attach, call, changed, messages, tick: (ms: number) => { now += ms } }
}
afterEach(() => vi.useRealTimers())

describe('manifest v1.2 exposes', () => {
  const base = { schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: {} }
  it('accepts documented keys and refuses duplicates, bad keys, extra fields and more than 32', () => {
    expect(ComponentManifest.parse({ ...base, exposes: [{ key: 'contador', label: 'Cliques' }, { key: 'saudacao', label: 'Saudação', description: 'Do setting' }] }).exposes).toHaveLength(2)
    expect(ComponentManifest.parse(base).exposes).toBeUndefined()
    const duplicate = ComponentManifest.safeParse({ ...base, exposes: [{ key: 'a', label: 'A' }, { key: 'a', label: 'B' }] })
    expect(duplicate.success).toBe(false)
    expect(duplicate.error?.issues[0].message).toBe('exposes keys must be unique')
    expect(ComponentManifest.safeParse({ ...base, exposes: [{ key: '_a', label: 'A' }] }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, exposes: [{ key: 'a', label: 'A', type: 'number' }] }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, exposes: [{ key: 'a', label: 'A\nforged' }] }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, exposes: Array.from({ length: 33 }, (_, i) => ({ key: `k${i}`, label: 'K' })) }).success).toBe(false)
  })
})

describe('component exposed state (v1.2)', () => {
  it('publishes, lists metadata only, snapshots with revision and removes', async () => {
    const s = setup()
    const target = s.attach()
    expect((await s.call(target, 'expose', { key: 'contador', value: 3 })).result).toEqual({ ok: true, value: { key: 'contador', bytes: 1, revision: 1 } })
    expect((await s.call(target, 'expose', { key: 'nada', value: null })).result).toEqual({ ok: true, value: { key: 'nada', bytes: 4, revision: 2 } })
    expect((await s.call(target, 'expose.list')).result?.value).toEqual([
      { key: 'contador', bytes: 1, updatedAt: 1_000_000, revision: 1 },
      { key: 'nada', bytes: 4, updatedAt: 1_000_000, revision: 2 }
    ])
    const snapshot = s.exposed.snapshot(target.instance)!
    expect(snapshot.revision).toBe(2)
    expect(snapshot.values.contador.value).toBe(3)
    expect(snapshot.values.nada.value).toBeNull()
    expect((await s.call(target, 'unexpose', { key: 'contador' })).result).toEqual({ ok: true, value: { key: 'contador', revision: 3 } })
    // Removing an absent key is a no-op (same revision).
    expect((await s.call(target, 'unexpose', { key: 'contador' })).result).toEqual({ ok: true, value: { key: 'contador', revision: 3 } })
    expect(Object.keys(s.exposed.snapshot(target.instance)!.values)).toEqual(['nada'])
    s.router.close()
  })

  it('rejects bad keys and values with closed errors, never detaching, and preserves the whole state', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'expose', { key: 'ok', value: { a: [1, 'b'] } })
    const before = s.exposed.snapshot(target.instance)
    const deep = (n: number): unknown => n === 0 ? 1 : [deep(n - 1)]
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    for (const [params, code] of [
      [{ key: '__proto__', value: 1 }, 'component_invalid_key'],
      [{ key: '1abc', value: 1 }, 'component_invalid_key'],
      [{ key: 'a'.repeat(65), value: 1 }, 'component_invalid_key'],
      [{ key: 'k' }, 'component_invalid_value'],
      [{ key: 'k', value: Number.NaN }, 'component_invalid_value'],
      [{ key: 'k', value: new Date(0) }, 'component_invalid_value'],
      [{ key: 'k', value: new Map() }, 'component_invalid_value'],
      [{ key: 'k', value: deep(33) }, 'component_invalid_value'],
      [{ key: 'k', value: sized(65537) }, 'component_limit_exceeded']
    ] as const) {
      const { accepted, result } = await s.call(target, 'expose', params)
      expect(accepted, JSON.stringify(params).slice(0, 40)).toBe(true)
      expect(result).toEqual({ ok: false, code })
    }
    expect(s.exposed.snapshot(target.instance)).toEqual(before)
    // 32 nested containers and 64 KiB exactly are fine.
    expect((await s.call(target, 'expose', { key: 'deep', value: deep(32) })).result?.ok).toBe(true)
    expect((await s.call(target, 'expose', { key: 'big', value: sized(65536) })).result?.ok).toBe(true)
    // A cycle is rejected by the host too (the bridge drops the message before JSON).
    expect(() => s.exposed.expose(target, 'c', cyclic)).toThrow('component_invalid_value')
    s.router.close()
  })

  it('keys like constructor are plain data; an own __proto__ in a value never pollutes', async () => {
    const s = setup()
    const target = s.attach()
    const value = JSON.parse('{"__proto__":{"polluted":true},"x":1}')
    expect((await s.call(target, 'expose', { key: 'constructor', value })).result?.ok).toBe(true)
    expect((await s.call(target, 'expose', { key: 'toString', value: 'v' })).result?.ok).toBe(true)
    const snapshot = s.exposed.snapshot(target.instance)!
    expect(Object.keys(snapshot.values)).toEqual(['constructor', 'toString'])
    expect(JSON.stringify(snapshot.values['constructor']!.value)).toBe('{"__proto__":{"polluted":true},"x":1}')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    s.router.close()
  })

  it('enforces 32 keys and 256 KiB per instance, 4 MiB per workspace, preserving the previous state', async () => {
    const s = setup()
    const target = s.attach()
    // Each call in its own window, so the rate never defers.
    const call = (value: ComponentBinding, method: string, params: object) => {
      s.tick(1000)
      return s.call(value, method, params)
    }
    for (let i = 0; i < 32; i++) expect((await call(target, 'expose', { key: `k${i}`, value: i })).result?.ok).toBe(true)
    expect((await call(target, 'expose', { key: 'k32', value: 1 })).result).toEqual({ ok: false, code: 'component_limit_exceeded' })
    // Replacing an existing key is still fine at 32 keys.
    expect((await call(target, 'expose', { key: 'k0', value: 'again' })).result?.ok).toBe(true)
    const second = s.attach(binding(target.workspaceId))
    for (let i = 0; i < 4; i++) expect((await call(second, 'expose', { key: `b${i}`, value: sized(65536) })).result?.ok).toBe(true)
    const full = s.exposed.snapshot(second.instance)
    expect((await call(second, 'expose', { key: 'b4', value: 1 })).result).toEqual({ ok: false, code: 'component_limit_exceeded' })
    // Growing an existing key past the instance total is refused too.
    expect((await call(second, 'unexpose', { key: 'b3' })).result?.ok).toBe(true)
    expect((await call(second, 'expose', { key: 'b3', value: sized(65535) })).result?.ok).toBe(true)
    expect((await call(second, 'expose', { key: 'b4', value: 1 })).result?.ok).toBe(true)
    const kept = s.exposed.snapshot(second.instance)
    expect((await call(second, 'expose', { key: 'b4', value: 12 })).result).toEqual({ ok: false, code: 'component_limit_exceeded' })
    expect(s.exposed.snapshot(second.instance)).toEqual(kept)
    expect(full!.revision).toBeLessThan(kept!.revision)
    // Workspace: 15 more full instances fill 4 MiB together with the first ones (second: 256 KiB, target: small).
    const workspaceId = randomUUID()
    const fill: ComponentBinding[] = []
    for (let n = 0; n < 16; n++) {
      const instance = s.attach(binding(workspaceId))
      fill.push(instance)
      for (let i = 0; i < 4; i++) expect((await call(instance, 'expose', { key: `b${i}`, value: sized(65536) })).result?.ok).toBe(true)
    }
    const last = s.attach(binding(workspaceId))
    expect((await call(last, 'expose', { key: 'one', value: 1 })).result).toEqual({ ok: false, code: 'component_limit_exceeded' })
    // Another workspace is unaffected; freeing room in this one lets it publish.
    expect((await call(target, 'expose', { key: 'k1', value: 2 })).result?.ok).toBe(true)
    s.router.detach(fill[0].instance)
    expect((await call(last, 'expose', { key: 'one', value: 1 })).result?.ok).toBe(true)
    s.router.close()
  })

  it('takes the 64 KiB value across the bridge under the 72 KiB expose cap and drops a bigger message', async () => {
    const s = setup()
    const target = s.attach()
    expect((await s.call(target, 'expose', { key: 'big', value: sized(65536) })).result).toEqual({ ok: true, value: { key: 'big', bytes: 65536, revision: 1 } })
    const huge = await s.call(target, 'expose', { key: 'big', value: sized(73729) })
    expect(huge.accepted).toBe(false)
    expect(s.exposed.snapshot(target.instance)).toBeUndefined()
  })

  it('is per connection: detach, reattach and late messages of an old connection never write', async () => {
    const s = setup()
    const target = s.attach()
    await s.call(target, 'expose', { key: 'a', value: 1 })
    s.changed.mockClear()
    s.router.detach(target.instance)
    expect(s.exposed.snapshot(target.instance)).toBeUndefined()
    expect(s.changed).toHaveBeenCalledOnce()
    expect((await s.call(target, 'expose', { key: 'a', value: 2 })).result).toBeUndefined()
    expect(() => s.exposed.expose(target, 'a', 2)).toThrow('component_document_changed')
    // The same node's next instance starts empty; a binding with the old generation is refused.
    const next = s.attach(binding(target.workspaceId, target.nodeId, 2))
    expect(s.exposed.snapshot(next.instance)!.values).toEqual({})
    expect(() => s.exposed.expose({ ...next, generation: 1 }, 'a', 1)).toThrow('component_document_changed')
    // Re-attaching the same instance also resets.
    await s.call(next, 'expose', { key: 'a', value: 1 })
    s.attach(next)
    expect(s.exposed.snapshot(next.instance)!.values).toEqual({})
    s.router.close()
    expect(s.exposed.instances()).toEqual([])
  })

  it('keeps a preview apart from cards', async () => {
    const s = setup()
    const card = s.attach()
    const preview = s.attach(binding(card.workspaceId), 'preview')
    await s.call(preview, 'expose', { key: 'p', value: 1 })
    expect(s.exposed.instances('card').map(value => value.binding.instance)).toEqual([card.instance])
    expect(s.exposed.instances('preview').map(value => value.binding.instance)).toEqual([preview.instance])
    expect(s.exposed.snapshot(preview.instance)!.kind).toBe('preview')
    s.router.close()
  })

  it('above 20 updates/s drops the excess without error (last applied value stays), outside the 30/s', async () => {
    const s = setup()
    const target = s.attach()
    for (let i = 0; i < COMPONENT_EXPOSE_RATE; i++) expect((await s.call(target, 'expose', { key: `k${i % 2}`, value: i })).result?.ok).toBe(true)
    const before = s.exposed.snapshot(target.instance)
    const results = []
    for (let i = 0; i < 30; i++) results.push((await s.call(target, 'expose', { key: 'k0', value: 100 + i })).result)
    results.push((await s.call(target, 'unexpose', { key: 'k1' })).result)
    expect(results.every(result => result?.ok === true && (result.value as { dropped?: boolean, revision: number }).dropped === true && (result.value as { revision: number }).revision === 20)).toBe(true)
    expect(s.exposed.snapshot(target.instance)).toEqual(before)
    expect(s.exposed.snapshot(target.instance)!.values.k0.value).toBe(18)
    // The next second applies again.
    s.tick(1000)
    expect((await s.call(target, 'expose', { key: 'k0', value: 'next' })).result?.value).toEqual({ key: 'k0', bytes: 6, revision: 21 })
    s.router.close()
  })

  it('a burst of distinct big keys past the rate retains nothing beyond the limits, in several instances and workspaces', async () => {
    const s = setup()
    const workspaces = [randomUUID(), randomUUID()]
    const targets = workspaces.flatMap(workspaceId => Array.from({ length: 3 }, () => s.attach(binding(workspaceId))))
    for (const target of targets) {
      for (let i = 0; i < COMPONENT_EXPOSE_RATE; i++) await s.call(target, 'expose', { key: 'seed', value: 0 })
      for (let i = 0; i < 100; i++) {
        const { accepted, result } = await s.call(target, 'expose', { key: `k${i}`, value: sized(65536) })
        expect(accepted).toBe(true)
        expect(result).toEqual({ ok: true, value: { key: `k${i}`, bytes: 65536, revision: 20, dropped: true } })
      }
    }
    for (const value of s.exposed.instances()) expect({ keys: value.keys, bytes: value.bytes }).toEqual({ keys: 1, bytes: 1 })
    // Nothing waits for a later window either.
    s.tick(5000)
    for (const value of s.exposed.instances()) expect({ keys: value.keys, bytes: value.bytes }).toEqual({ keys: 1, bytes: 1 })
    // Over-limit updates still answer with the error, also while the rate would drop them.
    const [first] = targets
    for (let i = 0; i < 4; i++) await s.call(first, 'expose', { key: `b${i}`, value: sized(65536) })
    s.tick(1000)
    expect((await s.call(first, 'expose', { key: 'b0', value: sized(65536) })).result?.ok).toBe(true)
    for (let i = 0; i < COMPONENT_EXPOSE_RATE; i++) await s.call(first, 'expose', { key: 'seed', value: 0 })
    expect((await s.call(first, 'expose', { key: 'b9', value: sized(65536) })).result).toEqual({ ok: false, code: 'component_limit_exceeded' })
    s.router.close()
  })

  it('cleans up when the bridge destroys the instance and passes the instance kind', async () => {
    const s = setup()
    let listener!: (event: { data: unknown }) => void
    const port: ComponentPort = { on: (_event, handler) => { listener = handler }, postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
    const bridge = new ComponentBridge({ router: s.router, channel: () => ({ port1: port, port2: port }), transfer: vi.fn(), escape: vi.fn() })
    const pkg = { root: '/unused', manifest, manifestHash: 'a'.repeat(64) }
    const reservation = bridge.reservePreview(randomUUID(), pkg, 1)
    const frame = { frameTreeNodeId: 1, processId: 2, routingId: 3 }
    bridge.navigate(1, frame, reservation.src)
    bridge.get(reservation.binding.instance)!.loaded = true
    bridge.echo(1, frame, bridge.hello(1, reservation.binding.instance))
    listener({ data: { version: 1, kind: 'request', requestId: randomUUID(), method: 'expose', params: { key: 'a', value: 1 } } })
    await vi.waitFor(() => expect(s.exposed.snapshot(reservation.binding.instance)?.values.a.value).toBe(1))
    expect(s.exposed.snapshot(reservation.binding.instance)!.kind).toBe('preview')
    bridge.destroy(reservation.binding.instance)
    expect(s.exposed.snapshot(reservation.binding.instance)).toBeUndefined()
  })
})

describe('SDK expose (v1.2)', () => {
  type BrowserPort = { postMessage: ReturnType<typeof vi.fn>, start: ReturnType<typeof vi.fn>, onmessage?: (event: { data: unknown }) => void }
  type Sdk = { expose: ((key: unknown, value?: unknown) => Promise<unknown>) & { list: () => Promise<unknown> }, unexpose: (key: unknown) => Promise<unknown> }
  function sdk() {
    let windowMessage!: (event: { source: unknown, data: unknown, ports: BrowserPort[] }) => void
    const parent = { postMessage: vi.fn() }
    const window: { staticcore?: Sdk } = {}
    runInNewContext(componentSdk, { parent, window, crypto: { randomUUID }, TextEncoder, queueMicrotask, addEventListener: (name: string, callback: typeof windowMessage) => { if (name === 'message') windowMessage = callback }, removeEventListener: () => {}, setTimeout, clearTimeout })
    windowMessage({ source: parent, data: { version: 1, kind: 'hello', instance: 'instance', nonce: 'nonce' }, ports: [] })
    const port: BrowserPort = { postMessage: vi.fn(), start: vi.fn() }
    windowMessage({ source: parent, data: { version: 1, kind: 'component:port', instance: 'instance' }, ports: [port] })
    const sent = (method: string) => port.postMessage.mock.calls.map(([message]) => message).filter(message => message.method === method)
    const answer = (message: { requestId: string }, value: unknown) => port.onmessage!({ data: { version: 1, kind: 'response', requestId: message.requestId, result: { ok: true, value } } })
    return { staticcore: window.staticcore!, sent, answer }
  }
  it('coalesces per key in a microtask (last wins) and resolves every call with that message', async () => {
    const t = sdk()
    const value = { n: 1 }
    const first = t.staticcore.expose('contador', value)
    value.n = 2
    const second = t.staticcore.expose('contador', { n: 3 })
    const other = t.staticcore.expose('saudacao', 'oi')
    expect(t.sent('expose')).toHaveLength(0)
    await Promise.resolve()
    const messages = t.sent('expose')
    expect(messages.map(message => message.params)).toEqual([{ key: 'contador', value: { n: 3 } }, { key: 'saudacao', value: 'oi' }])
    t.answer(messages[0], { key: 'contador', bytes: 7, revision: 1 })
    t.answer(messages[1], { key: 'saudacao', bytes: 4, revision: 2 })
    expect(await first).toEqual({ key: 'contador', bytes: 7, revision: 1 })
    expect(await second).toEqual({ key: 'contador', bytes: 7, revision: 1 })
    expect(await other).toEqual({ key: 'saudacao', bytes: 4, revision: 2 })
    // A copy is taken at call time: changing the object later in the tick does not leak.
    const later = { n: 1 }
    void t.staticcore.expose('copy', later)
    later.n = 9
    await Promise.resolve()
    expect(t.sent('expose').at(-1).params.value).toEqual({ n: 1 })
    // unexpose coalesces with expose of the same key; list goes straight through.
    void t.staticcore.expose('gone', 1)
    void t.staticcore.unexpose('gone')
    await Promise.resolve()
    expect(t.sent('unexpose').map(message => message.params)).toEqual([{ key: 'gone' }])
    expect(t.sent('expose').some(message => message.params.key === 'gone')).toBe(false)
    void t.staticcore.expose.list()
    expect(t.sent('expose.list')).toHaveLength(1)
  })
  it('resends once, ~100 ms later, an update the host dropped, unless a newer one of that key came since', async () => {
    const t = sdk()
    const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
    void t.staticcore.expose('contador', 1)
    void t.staticcore.expose('outro', 'a')
    await Promise.resolve()
    const [first, other] = t.sent('expose')
    t.answer(first, { key: 'contador', bytes: 1, revision: 20, dropped: true })
    t.answer(other, { key: 'outro', bytes: 3, revision: 20, dropped: true })
    await Promise.resolve()
    expect(t.sent('expose')).toHaveLength(2)
    await wait(150)
    // Both retained keys go out together, once.
    const resent = t.sent('expose').slice(2)
    expect(resent.map(message => message.params)).toEqual([{ key: 'contador', value: 1 }, { key: 'outro', value: 'a' }])
    // A resend dropped again is not retried.
    t.answer(resent[0], { key: 'contador', bytes: 1, revision: 20, dropped: true })
    await wait(150)
    expect(t.sent('expose')).toHaveLength(4)
    // Superseded: a newer update of the key queued before the timer cancels the retained one.
    void t.staticcore.expose('contador', 2)
    await Promise.resolve()
    const second = t.sent('expose')[4]
    t.answer(second, { key: 'contador', bytes: 1, revision: 21, dropped: true })
    await Promise.resolve()
    void t.staticcore.expose('contador', 3)
    await Promise.resolve()
    await wait(150)
    expect(t.sent('expose').slice(4).map(message => message.params.value)).toEqual([2, 3])
    // An older update's late dropped answer never resends it over a newer one in flight.
    void t.staticcore.expose('k', 'old')
    await Promise.resolve()
    const old = t.sent('expose').at(-1)
    void t.staticcore.expose('k', 'new')
    await Promise.resolve()
    t.answer(old, { key: 'k', bytes: 5, revision: 22, dropped: true })
    await wait(150)
    expect(t.sent('expose').filter(message => message.params.key === 'k').map(message => message.params.value)).toEqual(['old', 'new'])
  })
  it('rejects non-JSON values and bad keys locally, before sending; null is a value; 32 keys fit in one tick', async () => {
    const t = sdk()
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    for (const value of [undefined, () => 1, 10n, cyclic, Number.POSITIVE_INFINITY, { f: () => 1 }, new Date(0)]) {
      await expect(t.staticcore.expose('k', value)).rejects.toThrow('component_invalid_value')
    }
    await expect(t.staticcore.expose('k', sized(65537))).rejects.toThrow('component_limit_exceeded')
    await expect(t.staticcore.expose('__proto__', 1)).rejects.toThrow('component_invalid_key')
    await expect(t.staticcore.unexpose(7)).rejects.toThrow('component_invalid_key')
    await Promise.resolve()
    expect(t.sent('expose')).toHaveLength(0)
    void t.staticcore.expose('nulo', null)
    for (let i = 0; i < 31; i++) void t.staticcore.expose(`k${i}`, i)
    await Promise.resolve()
    expect(t.sent('expose')).toHaveLength(32)
    expect(t.sent('expose')[0].params).toEqual({ key: 'nulo', value: null })
  })
})
