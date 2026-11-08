import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { migrate } from '../database'
import { ComponentDecisionKey, ComponentHandshake, ComponentRequest } from '../../../packages/protocol/components'
import { ComponentBridge, truncateBytes, type ComponentPort } from './bridge'
import { componentProtocol, componentSdk } from './protocol'
import { ComponentPreviews, previewHandlers } from './preview'
import { ComponentReservationGate } from './studio'
import { ComponentRouter } from './router'
import { ComponentReadApi } from './api'
import { ComponentAgents } from './agents'
import { ComponentDecisions } from './decisions'
import { ComponentSecrets } from './secrets'
import { ComponentStorage } from './storage'
import { ComponentHttp } from './http'
import { loadPackage } from './packages'
import { decisionKey, proofOf, proven } from '../wiring/component-grants'

const temps: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})
async function serve(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
const echoAuth: RequestListener = (request, response) => {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ authorization: request.headers.authorization ?? null }))
}
const SECRET = 'tok-preview-123'
const frame = { frameTreeNodeId: 3, processId: 4, routingId: 5 }
type FakePort = ComponentPort & { listeners: ((event: { data: unknown, ports?: ComponentPort[] }) => void)[], postMessage: ReturnType<typeof vi.fn>, close: ReturnType<typeof vi.fn> }
const fakePort = (): FakePort => {
  const port = { listeners: [] as FakePort['listeners'], postMessage: vi.fn(), start: vi.fn(), close: vi.fn(), on: (_event: 'message', listener: FakePort['listeners'][number]) => { port.listeners.push(listener) } }
  return port as FakePort
}
async function setup(origin = 'https://api.test') {
  const directory = await mkdtemp(path.join(tmpdir(), 'stcore-preview-'))
  temps.push(directory)
  await mkdir(path.join(directory, 'demo'))
  const manifest = { schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: { storage: true, http: [origin] }, secrets: [{ key: 'token', label: 'Token', origins: [origin], inject: { header: 'Authorization', format: 'Bearer {value}' } }] }
  await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest))
  await writeFile(path.join(directory, 'demo', 'index.html'), '<script src="/__sdk/v1.js"></script>')
  const db = new DatabaseSync(':memory:')
  migrate(db)
  const workspaces: string[] = [randomUUID(), randomUUID()]
  for (const id of workspaces) db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(id, 'Test', '.', '{}')
  const closedWorkspaces = new Set<string>()
  const decisions = new ComponentDecisions(db)
  const secrets = new ComponentSecrets(db, { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(`encrypted:${value}`), decryptString: (value: Buffer) => value.toString().slice(10) })
  const channels: { port1: FakePort, port2: FakePort }[] = []
  let clock = 1_000_000
  // eslint-disable-next-line prefer-const
  let previews: ComponentPreviews
  const scope = { is: (b: Parameters<ComponentPreviews['is']>[0]) => previews.is(b), permits: (b: Parameters<ComponentPreviews['permits']>[0], c: string) => previews.permits(b, c), storage: (b: Parameters<ComponentPreviews['storage']>[0]) => previews.storage(b) }
  // eslint-disable-next-line prefer-const
  let bridge: ComponentBridge
  const live = (instance: string) => bridge.get(instance)
  const http = new ComponentHttp({
    fetch: (url, options) => fetch(url, options),
    origins: binding => live(binding.instance)?.pkg.manifest.requests.http ?? [],
    permits: (binding, capability) => scope.is(binding) ? scope.permits(binding, capability) : decisions.permits(decisionKey(binding, capability)),
    secrets: { declared: binding => live(binding.instance)?.pkg.manifest.secrets ?? [], value: (binding, key) => secrets.value(binding.componentId, binding.workspaceId, key) }
  })
  const api = new ComponentReadApi({
    workspace: id => ({ id, name: 'Test', cwd: '.', closed: closedWorkspaces.has(id) }),
    decision: key => decisions.permits(key),
    agents: new ComponentAgents({ registry: { list: () => [] } as never, cards: () => [] }),
    theme: () => ({}),
    storage: new ComponentStorage(db), http, secrets, preview: scope
  })
  const router = new ComponentRouter(api)
  const send = vi.fn()
  const log = vi.fn()
  bridge = new ComponentBridge({
    now: () => clock,
    channel: () => { const pair = { port1: fakePort(), port2: fakePort() }; channels.push(pair); return pair },
    transfer: vi.fn(), escape: vi.fn(),
    destroyed: (binding, kind) => { if (kind === 'preview') previews.destroyed(binding) },
    log: (binding, level, text) => { log(binding, level, text); previews.log(binding, level, text) },
    router
  })
  const gate = new ComponentReservationGate(id => previews.componentInvalidated(id))
  const watches: { changed: (event: { node: { workspaceId: string, nodeId: string }, reason: 'files' | 'manifest' }) => void, invalidate: () => void, stop: ReturnType<typeof vi.fn> }[] = []
  previews = new ComponentPreviews({
    bridge, embedder: () => 10,
    workspace: id => { if (!workspaces.includes(id) || closedWorkspaces.has(id)) throw new Error('component_not_found') },
    load: () => loadPackage(directory, 'demo'),
    gate,
    watch: (_root, node, changed, invalidate) => { const each = { changed: (event: Parameters<typeof changed>[0]) => changed(event), invalidate, stop: vi.fn(), node }; watches.push(each); return each.stop },
    send, router, messages: router.messages, http, closed: () => false, now: () => clock
  })
  const serveDocument = componentProtocol(bridge, () => ({}))
  // The renderer's part of the handshake: the authorized navigation, the document load, hello and echo.
  const connect = async (workspaceId = workspaces[0]) => {
    const reservation = await previews.reserve({ workspaceId, componentId: 'demo' })
    expect(bridge.navigate(10, frame, reservation.src)).toBe(true)
    expect((await serveDocument(new Request(reservation.src))).status).toBe(200)
    const hello = previews.hello({ instance: reservation.instance })
    previews.echo(hello)
    const { port1 } = channels.at(-1)!
    const binding = bridge.preview(reservation.instance)!.binding
    const emit = (data: unknown) => { for (const listener of port1.listeners) listener({ data }) }
    const call = async (method: string, params: unknown = {}) => {
      const requestId = randomUUID()
      await router.receive(reservation.instance, ComponentRequest.parse({ version: 1, kind: 'request', requestId, method, params }))
      const response = port1.postMessage.mock.calls.map(([message]) => message as { requestId?: string, result: { ok: boolean, value?: unknown, code?: string } }).find(message => message.requestId === requestId)
      return response!.result
    }
    return { ...reservation, hello, port: port1, binding, emit, call }
  }
  const allowPersisted = (binding: { componentId: string, manifestHash: string, workspaceId: string }, capability: string) =>
    decisions.decide(ComponentDecisionKey.parse({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }), true)
  const rows = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  return { directory, db, workspaces, closedWorkspaces, decisions, secrets, bridge, previews, router, send, log, watches, gate, connect, allowPersisted, rows, tick: (ms: number) => { clock += ms }, origin }
}

describe('studio preview: instance', () => {
  it('reserves a preview with the card host rules, a hello carrying preview: true, and no card resolution', async () => {
    const s = await setup()
    const preview = await s.connect()
    expect(preview.hello).toMatchObject({ version: 1, kind: 'hello', instance: preview.instance, preview: true })
    expect(ComponentHandshake.safeParse(preview.hello).success).toBe(true)
    expect(preview.src).toMatch(new RegExp(`^stcore-component://${preview.instance}/index\\.html\\?token=[a-f0-9]{64}$`))
    // The card lookups (owned/current in the wiring) never resolve it, and its nodeId is no card's.
    expect(s.bridge.card(preview.instance)).toBeUndefined()
    expect(s.bridge.preview(preview.instance)?.kind).toBe('preview')
    // A preview proof never passes a card's decision check (component:authorize/revoke/credential).
    const node = { workspaceId: preview.binding.workspaceId, nodeId: preview.binding.nodeId }
    expect(() => proven(s.bridge.card(preview.instance)?.binding, node, proofOf(preview.binding))).toThrow('component_document_changed')
    // A card's hello carries no preview flag, and its echo with one is refused.
    const pkg = s.bridge.preview(preview.instance)!.pkg
    const card = s.bridge.reserve(s.workspaces[0], randomUUID(), pkg, 10)
    expect(s.bridge.navigate(10, { ...frame, frameTreeNodeId: 9 }, card.src)).toBe(true)
    await componentProtocol(s.bridge, () => ({}))(new Request(card.src))
    const hello = s.bridge.hello(10, card.binding.instance)
    expect(hello).not.toHaveProperty('preview')
    expect(() => s.bridge.echo(10, { ...frame, frameTreeNodeId: 9 }, { ...hello, preview: true })).toThrow('component_handshake_failed')
    // The preview IPC never handshakes a card's instance.
    expect(() => s.previews.hello({ instance: card.binding.instance })).toThrow('component_handshake_failed')
    s.bridge.close()
  })
  it('keeps one preview per window: a new reservation ends the previous one quietly', async () => {
    const s = await setup()
    const first = await s.connect()
    const second = await s.connect()
    expect(s.bridge.preview(first.instance)).toBeUndefined()
    expect(first.port.close).toHaveBeenCalled()
    expect(s.bridge.preview(second.instance)).toBeDefined()
    expect(s.send).not.toHaveBeenCalledWith('studio:preview-revoked', expect.anything())
    expect(s.watches[0].stop).toHaveBeenCalled()
    // A late hello or echo for the old instance is refused.
    expect(() => s.previews.hello({ instance: first.instance })).toThrow('component_handshake_failed')
    s.bridge.close()
  })
  it('ends on destroy, on the project closing, on another project and when the package is replaced', async () => {
    const s = await setup()
    const a = await s.connect()
    s.previews.destroy()
    expect(s.bridge.preview(a.instance)).toBeUndefined()
    expect(() => s.previews.status()).toThrow('component_not_found')
    const b = await s.connect()
    s.closedWorkspaces.add(s.workspaces[0])
    s.previews.workspaceClosed(s.workspaces[0])
    expect(s.bridge.preview(b.instance)).toBeUndefined()
    expect(s.send).toHaveBeenCalledWith('studio:preview-revoked', { instance: b.instance })
    await expect(s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' })).rejects.toThrow('component_not_found')
    const c = await s.connect(s.workspaces[1])
    s.previews.workspaceClosed(s.workspaces[0])
    expect(s.bridge.preview(c.instance)).toBeDefined()
    // A studio transaction on the component (import/delete) ends it as a manifest change.
    s.gate.hold('demo')()
    expect(s.bridge.preview(c.instance)).toBeUndefined()
    expect(s.send).toHaveBeenCalledWith('studio:preview-changed', { instance: c.instance, reason: 'manifest' })
    s.bridge.close()
  })
  it('a reservation superseded during its package read is refused; a held component refuses reservations', async () => {
    const s = await setup()
    const late = s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' })
    s.previews.destroy()
    await expect(late).rejects.toThrow('component_document_changed')
    const release = s.gate.hold('demo')
    await expect(s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' })).rejects.toThrow('component_document_changed')
    release()
    expect(s.bridge.previewOf(10)).toBeUndefined()
    // IPC errors stay closed codes.
    await expect(previewHandlers(s.previews)['studio:preview-reserve']({ workspaceId: 'x' })).rejects.toThrow('component_protocol_invalid')
  })
  it('its files watcher ends the instance and tells the studio; the session survives the new reservation', async () => {
    const s = await setup()
    const a = await s.connect()
    s.previews.grant({ capability: 'storage', allowed: true })
    await a.call('storage.set', { key: 'k', value: 1 })
    s.watches.at(-1)!.invalidate()
    s.watches.at(-1)!.changed({ node: { workspaceId: a.binding.workspaceId, nodeId: a.binding.nodeId }, reason: 'files' })
    expect(s.bridge.preview(a.instance)).toBeUndefined()
    expect(s.send).toHaveBeenCalledWith('studio:preview-changed', { instance: a.instance, reason: 'files' })
    expect(s.send).not.toHaveBeenCalledWith('studio:preview-revoked', expect.anything())
    const b = await s.connect()
    expect(s.previews.status().grants).toEqual([
      { capability: 'storage', decision: 'allowed' }, { capability: `http:${s.origin}`, decision: 'undecided' }, { capability: 'secret:token', decision: 'undecided' }
    ])
    expect(await b.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: 1 })
    s.bridge.close()
  })
})

describe('studio preview: session grants and storage', () => {
  it('uses only session grants (never the persisted decisions) and never writes them to SQLite', async () => {
    const s = await setup()
    const a = await s.connect()
    // The card's persisted decision for the same tuple does not reach the preview.
    s.allowPersisted(a.binding, 'storage')
    expect(await a.call('storage.get', { key: 'k' })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    const before = s.rows('component_decisions')
    expect(s.previews.grant({ capability: 'storage', allowed: true }).grants[0]).toEqual({ capability: 'storage', decision: 'allowed' })
    expect(s.rows('component_decisions')).toBe(before)
    expect(await a.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: null })
    expect(() => s.previews.grant({ capability: 'git', allowed: true })).toThrow('component_permission_denied')
    expect(() => s.previews.grant({ capability: 'storage' })).toThrow('component_protocol_invalid')
    s.previews.grant({ capability: 'storage', allowed: false })
    expect(await a.call('storage.get', { key: 'k' })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    // A dead preview binding is never judged by persisted decisions.
    s.previews.destroy()
    expect(s.previews.is(a.binding)).toBe(true)
    expect(s.previews.permits(a.binding, 'storage')).toBe(false)
    s.bridge.close()
  })
  it('keeps storage in memory with the same quotas, apart from the persisted namespace, and drops it on destroy', async () => {
    const s = await setup()
    const a = await s.connect()
    s.previews.grant({ capability: 'storage', allowed: true })
    expect(await a.call('storage.set', { key: 'k', value: { n: 1 } })).toMatchObject({ ok: true, mayHaveActed: true })
    expect(await a.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: { n: 1 } })
    expect(s.rows('component_storage')).toBe(0)
    expect(await a.call('storage.set', { key: 'big', value: 'x'.repeat(65537) })).toMatchObject({ ok: false, code: 'component_storage_quota' })
    expect(await a.call('storage.remove', { key: 'k' })).toMatchObject({ ok: true })
    expect(await a.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: null })
    await a.call('storage.set', { key: 'k', value: 2 })
    s.previews.destroy()
    const b = await s.connect()
    expect(s.previews.status().grants[0].decision).toBe('undecided')
    s.previews.grant({ capability: 'storage', allowed: true })
    expect(await b.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: null })
    // Another project starts another session.
    await b.call('storage.set', { key: 'k', value: 3 })
    const c = await s.connect(s.workspaces[1])
    s.previews.grant({ capability: 'storage', allowed: true })
    expect(await c.call('storage.get', { key: 'k' })).toEqual({ ok: true, value: null })
    s.bridge.close()
  })
  it('keeps secrets off without a session grant, even with persisted grants and a value; status says allowed:false', async () => {
    const origin = await serve(echoAuth)
    const s = await setup(origin)
    const a = await s.connect()
    s.secrets.set(s.bridge.preview(a.instance)!.pkg.manifest, a.binding.workspaceId, 'token', SECRET)
    s.allowPersisted(a.binding, `http:${origin}`)
    s.allowPersisted(a.binding, 'secret:token')
    expect(await a.call('secrets.status')).toEqual({ ok: true, value: [{ key: 'token', set: true, allowed: false }] })
    expect(await a.call('http.request', { url: `${origin}/x` })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    s.previews.grant({ capability: `http:${origin}`, allowed: true })
    const body = async () => { const result = await a.call('http.request', { url: `${origin}/x` }); return JSON.parse((result.value as { body: string }).body) }
    expect(await body()).toEqual({ authorization: null })
    s.previews.grant({ capability: 'secret:token', allowed: true })
    expect(await a.call('secrets.status')).toEqual({ ok: true, value: [{ key: 'token', set: true, allowed: true }] })
    expect(await body()).toEqual({ authorization: `Bearer ${SECRET}` })
    s.previews.grant({ capability: 'secret:token', allowed: false })
    expect(await body()).toEqual({ authorization: null })
    s.bridge.close()
  })
})

describe('studio preview: test message (v1.3)', () => {
  it('reaches only this window\'s live preview, as the reserved test sender, with the host rules', async () => {
    const s = await setup()
    const manifestPath = path.join(s.directory, 'demo', 'component.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    // Without the declaration: not accepting (even while listening).
    const plain = await s.connect()
    await plain.call('on', { event: 'message' })
    const route = previewHandlers(s.previews)['studio:preview-message']
    await expect(route({ instance: plain.instance, kind: 'text', data: 'oi' })).rejects.toThrow('component_not_accepting')
    await writeFile(manifestPath, JSON.stringify({ ...manifest, messages: { description: 'Teste' } }))
    const preview = await s.connect()
    await expect(route({ instance: preview.instance, kind: 'text', data: 'oi' })).rejects.toThrow('component_not_listening')
    await preview.call('on', { event: 'message' })
    const result = await route({ instance: preview.instance, kind: 'json', data: '{"contador":5}' }) as { delivered: true, id: string }
    expect(result).toEqual({ delivered: true, id: expect.any(String) })
    const events = preview.port.postMessage.mock.calls.map(([message]) => message as { kind: string, event?: string, value?: unknown }).filter(message => message.kind === 'event' && message.event === 'message')
    expect(events).toEqual([expect.objectContaining({ value: { id: result.id, from: { agentId: 'preview', name: 'Teste', provider: 'preview' }, at: expect.any(Number), payload: { contador: 5 } } })])
    // The previous preview, a card's instance or an invalid input: never a target.
    await expect(route({ instance: plain.instance, kind: 'text', data: 'oi' })).rejects.toThrow('component_document_changed')
    const card = s.bridge.reserve(s.workspaces[0], randomUUID(), s.bridge.preview(preview.instance)!.pkg, 10)
    await expect(route({ instance: card.binding.instance, kind: 'text', data: 'oi' })).rejects.toThrow('component_document_changed')
    await expect(route({ instance: preview.instance, kind: 'html', data: 'oi' })).rejects.toThrow('component_protocol_invalid')
    await expect(route({ instance: preview.instance, kind: 'json', data: '{bad' })).rejects.toThrow('component_invalid_value')
    await expect(route({ instance: preview.instance, kind: 'text', data: 'x'.repeat(16383) })).rejects.toThrow('component_limit_exceeded')
    // No preview at all (the studio closed it).
    s.previews.destroy()
    await expect(route({ instance: preview.instance, kind: 'text', data: 'oi' })).rejects.toThrow('component_not_found')
    s.bridge.close()
  })
})

describe('studio preview: console', () => {
  it('relays a preview log (truncated to 2 KiB, 50 a second) and ignores a card log', async () => {
    const s = await setup()
    const a = await s.connect()
    a.emit({ version: 1, kind: 'log', level: 'warn', text: 'olá' })
    expect(s.send).toHaveBeenCalledWith('studio:preview-log', { instance: a.instance, level: 'warn', text: 'olá', at: expect.any(Number) })
    a.emit({ version: 1, kind: 'log', level: 'log', text: 'é'.repeat(3000) })
    const long = s.log.mock.calls.at(-1)![2] as string
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(2048)
    expect(long.startsWith('éé')).toBe(true)
    s.log.mockClear()
    for (let i = 0; i < 60; i++) a.emit({ version: 1, kind: 'log', level: 'info', text: String(i) })
    expect(s.log).toHaveBeenCalledTimes(48)
    s.tick(1000)
    a.emit({ version: 1, kind: 'log', level: 'info', text: 'next' })
    expect(s.log).toHaveBeenCalledTimes(49)
    expect(s.bridge.preview(a.instance)).toBeDefined()
    // A malformed log closes the preview like any protocol error.
    a.emit({ version: 1, kind: 'log', level: 'debug', text: 'x' })
    await vi.waitFor(() => expect(s.bridge.preview(a.instance)).toBeUndefined())
    // A card's log line never reaches the studio, and its port stays open.
    const pkg = (await loadPackage(s.directory, 'demo'))
    const card = s.bridge.reserve(s.workspaces[0], randomUUID(), pkg, 10)
    expect(s.bridge.navigate(10, { ...frame, frameTreeNodeId: 8 }, card.src)).toBe(true)
    await componentProtocol(s.bridge, () => ({}))(new Request(card.src))
    s.bridge.echo(10, { ...frame, frameTreeNodeId: 8 }, s.bridge.hello(10, card.binding.instance))
    s.log.mockClear()
    const port = (s.bridge.card(card.binding.instance)!.port as FakePort)
    for (const listener of port.listeners) listener({ data: { version: 1, kind: 'log', level: 'error', text: 'card' } })
    expect(s.log).not.toHaveBeenCalled()
    expect(port.close).not.toHaveBeenCalled()
    expect(s.bridge.card(card.binding.instance)).toBeDefined()
    s.bridge.close()
  })
  it('truncates UTF-8 safely', () => {
    expect(truncateBytes('abc', 2)).toBe('ab')
    expect(truncateBytes('😀😀', 5)).toBe('😀')
    expect(truncateBytes('ok', 10)).toBe('ok')
  })
})

describe('studio preview: SDK console relay', () => {
  // The SDK in a bare context: its parent, the hello and the port, like the iframe gets them.
  const run = (preview: boolean) => {
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    const parent = { postMessage: vi.fn() }
    const original = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const context: Record<string, unknown> = {
      parent, console: { ...original }, crypto: webcrypto, Date, JSON, Object, Array, String, Error, Map, Set, Promise, Uint8Array, setTimeout, clearTimeout,
      document: { documentElement: { style: { setProperty: vi.fn() } } },
      addEventListener: (type: string, fn: (event: unknown) => void) => { const set = listeners.get(type) ?? new Set(); set.add(fn); listeners.set(type, set) },
      removeEventListener: (type: string, fn: (event: unknown) => void) => { listeners.get(type)?.delete(fn) }
    }
    context.window = context
    vm.createContext(context)
    vm.runInContext(componentSdk, context)
    const dispatch = (type: string, event: unknown) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(event) }
    // An error of the component's first run, before the hello.
    dispatch('error', { message: 'boom', filename: 'hello.js', lineno: 2, colno: 3 })
    const instance = randomUUID()
    dispatch('message', { source: parent, data: { version: 1, kind: 'hello', instance, nonce: 'a'.repeat(64), ...(preview ? { preview: true } : {}) }, ports: [] })
    const port = { postMessage: vi.fn(), start: vi.fn(), onmessage: null }
    dispatch('message', { source: parent, data: { version: 1, kind: 'component:port', instance }, ports: [port] })
    const logs = () => port.postMessage.mock.calls.map(([message]) => message).filter(message => message.kind === 'log')
    return { context, dispatch, logs, original, parent }
  }
  it('captures console, errors and rejections only when the hello says preview, at most 50 a second', () => {
    const p = run(true)
    expect(p.parent.postMessage.mock.calls[1][0]).toMatchObject({ kind: 'hello', preview: true })
    expect(p.logs()[0]).toEqual({ version: 1, kind: 'log', level: 'error', text: 'boom (hello.js:2:3)' })
    const consoleApi = p.context.console as Record<string, (...args: unknown[]) => void>
    consoleApi.log('oi', { a: 1 })
    expect(p.original.log).toHaveBeenCalledWith('oi', { a: 1 })
    expect(p.logs().at(-1)).toEqual({ version: 1, kind: 'log', level: 'log', text: 'oi {"a":1}' })
    p.dispatch('unhandledrejection', { reason: 'nope' })
    expect(p.logs().at(-1)).toMatchObject({ level: 'error', text: 'Unhandled rejection: nope' })
    consoleApi.warn('x'.repeat(5000))
    expect((p.logs().at(-1) as { text: string }).text.length).toBe(2048)
    for (let i = 0; i < 100; i++) consoleApi.info(String(i))
    expect(p.logs().length).toBeLessThanOrEqual(50)
    const card = run(false)
    expect(card.logs()).toEqual([])
    expect(card.context.console).toMatchObject({ log: card.original.log })
    ;(card.context.console as { log: (text: string) => void }).log('hidden')
    card.dispatch('error', { message: 'later' })
    expect(card.logs()).toEqual([])
  })
})
