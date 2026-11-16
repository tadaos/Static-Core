import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID, webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { migrate } from '../database'
import { ComponentDecisionKey, ComponentHandshake, ComponentRequest } from '../../../packages/protocol/components'
import { ComponentBridge, truncateBytes, type ComponentPort } from './bridge'
import { componentProtocol, componentSdk } from './protocol'
import { ComponentPreviews, previewHandlers } from './preview'
import { ComponentReservationGate, packageFiles } from './studio'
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
  const loadCosts: number[] = []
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
    // Tests: the clock time each next package read takes (a slow disk).
    load: async () => { clock += loadCosts.shift() ?? 0; return loadPackage(directory, 'demo') },
    files: packageFiles,
    delay: async ms => { clock += ms },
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
  return { directory, db, workspaces, closedWorkspaces, decisions, secrets, bridge, previews, router, send, log, watches, gate, connect, allowPersisted, rows, tick: (ms: number) => { clock += ms }, now: () => clock, origin, serveDocument, loadCosts }
}

describe('studio preview: draft overlay (B1)', () => {
  const text = async (response: Response) => ({ status: response.status, body: await response.text(), type: response.headers.get('content-type'), csp: response.headers.get('content-security-policy'), nosniff: response.headers.get('x-content-type-options') })
  // The renderer's side of a draft reload: the new src navigated, its document loaded; then any path of it.
  const open = async (s: Awaited<ReturnType<typeof setup>>, result: unknown) => {
    // A draft's answer says ok; a reservation's is just the instance.
    expect(result).toMatchObject({ instance: expect.any(String), src: expect.any(String) })
    if ('ok' in (result as object)) expect(result).toMatchObject({ ok: true })
    const { instance, src } = result as { instance: string, src: string }
    expect(s.bridge.navigate(10, frame, src)).toBe(true)
    const document = await text(await s.serveDocument(new Request(src)))
    return { instance, src, document, get: async (name: string) => text(await s.serveDocument(new Request(`stcore-component://${instance}/${name}`))) }
  }
  const manifest = (origin: string, extra: Record<string, unknown> = {}) => JSON.stringify({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: { storage: true, http: [origin] }, secrets: [{ key: 'token', label: 'Token', origins: [origin], inject: { header: 'Authorization', format: 'Bearer {value}' } }], ...extra })

  it('serves the draft over the disk with the same headers, reloads with a new instance and leaves the disk alone', async () => {
    const s = await setup()
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
    await writeFile(path.join(s.directory, 'demo', 'logo.png'), Buffer.from([1, 2, 3]))
    const a = await s.connect()
    const disk = await (await open(s, await s.previews.clearDraft({ instance: a.instance }))).get('app.js')
    const draft = await open(s, await s.previews.draft({ instance: s.bridge.previewOf(10)!.binding.instance, files: { 'index.html': '<p>draft</p>', 'app.js': 'draft()' } }))
    expect(s.bridge.preview(a.instance)).toBeUndefined()
    expect(draft.document).toMatchObject({ status: 200, body: '<p>draft</p>', type: 'text/html; charset=utf-8', nosniff: 'nosniff' })
    expect(draft.document.csp).toBe(disk.csp?.replaceAll(/stcore-component:\/\/[^ ;]+/g, `stcore-component://${draft.instance}`))
    expect(await draft.get('app.js')).toMatchObject({ status: 200, body: 'draft()', type: 'text/javascript; charset=utf-8' })
    // Case-insensitive like the disk; binaries and files not in the draft come from the disk.
    expect((await draft.get('App.js')).body).toBe('draft()')
    expect((await draft.get('logo.png')).status).toBe(200)
    expect((await draft.get('__sdk/v1.js')).body).toContain('staticcore')
    // Never component.json, never outside the package, never a query.
    expect((await draft.get('component.json')).status).toBe(403)
    expect((await draft.get('..%2Fdemo%2Fapp.js')).status).toBe(403)
    expect((await s.serveDocument(new Request(`stcore-component://${draft.instance}/app.js?x=1`))).status).toBe(403)
    expect(await readFile(path.join(s.directory, 'demo', 'app.js'), 'utf8')).toBe('disk()')
    // The old instance's token and document are gone: its src no longer loads.
    expect((await s.serveDocument(new Request(draft.src.replace(draft.instance, a.instance)))).status).toBe(403)
    // Discard: the disk again, a new instance.
    const cleared = await open(s, await previewHandlers(s.previews)['studio:preview-draft-clear']({ instance: draft.instance }))
    expect(cleared.instance).not.toBe(draft.instance)
    expect((await cleared.get('app.js')).body).toBe('disk()')
    s.bridge.close()
  })
  it('a card instance never gets a draft, and a card is never served one', async () => {
    const s = await setup()
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
    const a = await s.connect()
    const card = s.bridge.reserve(s.workspaces[0], randomUUID(), s.bridge.preview(a.instance)!.pkg, 10)
    await expect(s.previews.draft({ instance: card.binding.instance, files: { 'app.js': 'x' } })).rejects.toThrow('component_document_changed')
    await expect(s.previews.draft({ instance: randomUUID(), files: { 'app.js': 'x' } })).rejects.toThrow('component_document_changed')
    await open(s, await s.previews.draft({ instance: a.instance, files: { 'app.js': 'draft()' } }))
    expect(s.bridge.navigate(10, { ...frame, frameTreeNodeId: 9 }, card.src)).toBe(true)
    await s.serveDocument(new Request(card.src))
    expect(await (await s.serveDocument(new Request(`stcore-component://${card.binding.instance}/app.js`))).text()).toBe('disk()')
    // Even a draft map planted on a card is ignored: only kind preview reads it.
    s.bridge.card(card.binding.instance)!.draft = new Map([['app.js', { data: Buffer.from('planted'), mime: 'text/javascript; charset=utf-8' }]])
    expect(await (await s.serveDocument(new Request(`stcore-component://${card.binding.instance}/app.js`))).text()).toBe('disk()')
    s.bridge.close()
  })
  it('checks every name and byte: traversal, __sdk, folders, binaries, case collisions, quotas on the effective view', async () => {
    const s = await setup()
    const a = await s.connect()
    const refused = (files: Record<string, string>) => previewHandlers(s.previews)['studio:preview-draft']({ instance: a.instance, files })
    await expect(refused({ '../evil.js': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'sub/app.js': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ '__sdk.js': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'Component.json': '{}' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'con.js': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'notes.txt': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'logo.png': 'x' })).rejects.toThrow('component_forbidden')
    await expect(refused({ 'a.js': 'x', 'A.js': 'y' })).rejects.toThrow('component_exists')
    await expect(refused({ 'a.js': '\uD800' })).rejects.toThrow('component_protocol_invalid')
    await expect(previewHandlers(s.previews)['studio:preview-draft']({ instance: a.instance, files: { 'a.js': 1 } })).rejects.toThrow('component_protocol_invalid')
    await expect(previewHandlers(s.previews)['studio:preview-draft']({ instance: a.instance, files: {}, extra: 1 })).rejects.toThrow('component_protocol_invalid')
    await expect(refused({ 'a.js': 'é'.repeat(1024 * 1024 + 1) })).rejects.toThrow('component_limit_exceeded')
    await expect(refused(Object.fromEntries(Array.from({ length: 65 }, (_, n) => [`f${n}.js`, ''])))).rejects.toThrow('component_limit_exceeded')
    // The disk counts: index.html and component.json plus 62 new names is 64; one more is over.
    expect(await refused(Object.fromEntries(Array.from({ length: 62 }, (_, n) => [`f${n}.js`, ''])))).toMatchObject({ ok: true })
    const now = s.bridge.previewOf(10)!.binding.instance
    await expect(previewHandlers(s.previews)['studio:preview-draft']({ instance: now, files: Object.fromEntries(Array.from({ length: 63 }, (_, n) => [`f${n}.js`, ''])) })).rejects.toThrow('component_limit_exceeded')
    // A name the disk has in another case.
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
    await expect(previewHandlers(s.previews)['studio:preview-draft']({ instance: now, files: { 'App.js': 'x' } })).rejects.toThrow('component_exists')
    // Refusals publish nothing: the last good instance is still the preview.
    expect(s.bridge.previewOf(10)!.binding.instance).toBe(now)
    s.bridge.close()
  })
  it('the draft manifest governs hash and capabilities; an invalid one answers zod issues', async () => {
    const s = await setup()
    const a = await s.connect()
    const diskHash = a.binding.manifestHash
    const invalid = await s.previews.draft({ instance: a.instance, files: { 'component.json': '{"schemaVersion":1,"id":"demo"}' } })
    expect(invalid).toMatchObject({ ok: false, code: 'component_manifest_invalid' })
    expect((invalid as { issues: { path: unknown[] }[] }).issues.length).toBeGreaterThan(0)
    expect(await s.previews.draft({ instance: a.instance, files: { 'component.json': '{nope' } })).toMatchObject({ ok: false, issues: [{ path: [], message: expect.stringContaining('JSON') }] })
    expect(await s.previews.draft({ instance: a.instance, files: { 'component.json': manifest(s.origin, { id: 'other' }) } })).toMatchObject({ ok: false, issues: [{ path: ['id'] }] })
    // Nothing runs while blocked; a valid draft unblocks.
    expect(s.bridge.previewOf(10)).toBeUndefined()
    const json = manifest(s.origin, { name: 'Rascunho' })
    const drafted = await open(s, await s.previews.draft({ instance: a.instance, files: { 'component.json': json } }))
    const binding = s.bridge.preview(drafted.instance)!.binding
    expect(binding.manifestHash).toBe(createHash('sha256').update(json).digest('hex'))
    expect(binding.manifestHash).not.toBe(diskHash)
    expect(s.previews.status().name).toBe('Rascunho')
    expect(await readFile(path.join(s.directory, 'demo', 'component.json'), 'utf8')).not.toContain('Rascunho')
    s.bridge.close()
  })
  it('a draft manifest that widens permissions gets nothing it was not granted, a changed secret loses its grant', async () => {
    const other = await serve(echoAuth)
    const s = await setup(await serve(echoAuth))
    const a = await s.connect()
    s.secrets.set(s.bridge.preview(a.instance)!.pkg.manifest, a.binding.workspaceId, 'token', SECRET)
    s.previews.grant({ capability: 'storage', allowed: true })
    s.previews.grant({ capability: `http:${s.origin}`, allowed: true })
    s.previews.grant({ capability: 'secret:token', allowed: true })
    // Widened: a new origin, git, and the secret now also sent to the new origin.
    const wide = JSON.stringify({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: { storage: true, git: true, http: [s.origin, other] }, secrets: [{ key: 'token', label: 'Token', origins: [s.origin, other], inject: { header: 'Authorization', format: 'Bearer {value}' } }] })
    const drafted = await open(s, await s.previews.draft({ instance: a.instance, files: { 'component.json': wide } }))
    expect(s.previews.status().grants).toEqual([
      { capability: 'git', decision: 'undecided' }, { capability: 'storage', decision: 'allowed' }, { capability: `http:${s.origin}`, decision: 'allowed' },
      { capability: `http:${other}`, decision: 'undecided' }, { capability: 'secret:token', decision: 'undecided' }
    ])
    const binding = s.bridge.preview(drafted.instance)!.binding
    expect(s.previews.permits(binding, 'git')).toBe(false)
    expect(s.previews.permits(binding, `http:${other}`)).toBe(false)
    expect(s.previews.permits(binding, 'secret:token')).toBe(false)
    expect(s.previews.permits(binding, 'storage')).toBe(true)
    // Back to the disk's manifest: the old secret terms match again.
    await open(s, await s.previews.clearDraft({ instance: drafted.instance }))
    expect(s.previews.status().grants.find(each => each.capability === 'secret:token')).toEqual({ capability: 'secret:token', decision: 'allowed' })
    s.bridge.close()
  })
  it('an invalid draft manifest blocks execution: instance, bridge, protocol, old calls and reservations, until an explicit way out', async () => {
    for (const bad of ['{nope', '{"schemaVersion":1,"id":"demo"}', manifest('https://api.test', { id: 'other' })]) {
      const s = await setup()
      await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
      const a = await s.connect()
      s.previews.grant({ capability: 'storage', allowed: true })
      s.previews.grant({ capability: `http:${s.origin}`, allowed: true })
      expect(await a.call('storage.set', { key: 'k', value: 1 })).toMatchObject({ ok: true })
      const blocked = await s.previews.draft({ instance: a.instance, files: { 'component.json': bad } })
      expect(blocked).toMatchObject({ ok: false, code: 'component_manifest_invalid' })
      // The running disk instance ended: no preview, its port closed, its bridge gone, its paths 403.
      expect(s.bridge.previewOf(10)).toBeUndefined()
      expect(a.port.close).toHaveBeenCalled()
      expect(s.watches.at(-1)!.stop).toHaveBeenCalled()
      expect(s.previews.permits(a.binding, 'storage')).toBe(false)
      expect((await s.serveDocument(new Request(`stcore-component://${a.instance}/app.js`))).status).toBe(403)
      const before = a.port.postMessage.mock.calls.length
      expect(await s.router.receive(a.instance, ComponentRequest.parse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'storage.get', params: { key: 'k' } }))).toBeUndefined()
      expect(a.port.postMessage.mock.calls.length).toBe(before)
      expect(() => s.previews.status()).toThrow('component_not_found')
      expect(() => s.previews.hello({ instance: a.instance })).toThrow('component_handshake_failed')
      // No reservation revives anything (the watcher's after a save included), as long as the error stands.
      await expect(previewHandlers(s.previews)['studio:preview-reserve']({ workspaceId: s.workspaces[0], componentId: 'demo' })).rejects.toThrow('component_manifest_invalid')
      expect(s.bridge.previewOf(10)).toBeUndefined()
      // Explicit resume: the last valid preview (here the disk), a new instance; reservations work again.
      const resumed = await open(s, await previewHandlers(s.previews)['studio:preview-draft-resume']({ instance: a.instance }))
      expect(resumed.instance).not.toBe(a.instance)
      expect((await resumed.get('app.js')).body).toBe('disk()')
      expect(await s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' })).toMatchObject({ instance: expect.any(String) })
      s.bridge.close()
    }
  })
  it('resume brings back the last valid draft snapshot; a clear or a valid draft also ends the block', async () => {
    const s = await setup()
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
    const a = await s.connect()
    const v1 = await open(s, await s.previews.draft({ instance: a.instance, files: { 'app.js': 'v1()' } }))
    expect(await s.previews.draft({ instance: v1.instance, files: { 'app.js': 'v2()', 'component.json': '{nope' } })).toMatchObject({ ok: false })
    expect(s.bridge.preview(v1.instance)).toBeUndefined()
    await expect(s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' })).rejects.toThrow('component_manifest_invalid')
    const resumed = await open(s, await s.previews.resumeDraft({ instance: v1.instance }))
    expect((await resumed.get('app.js')).body).toBe('v1()')
    expect(await s.previews.draft({ instance: resumed.instance, files: { 'component.json': '{nope' } })).toMatchObject({ ok: false })
    const cleared = await open(s, await s.previews.clearDraft({ instance: resumed.instance }))
    expect((await cleared.get('app.js')).body).toBe('disk()')
    expect(await s.previews.draft({ instance: cleared.instance, files: { 'component.json': '{nope' } })).toMatchObject({ ok: false })
    const fixed = await open(s, await s.previews.draft({ instance: cleared.instance, files: { 'app.js': 'v3()' } }))
    expect((await fixed.get('app.js')).body).toBe('v3()')
    s.bridge.close()
  })
  it('counts the 2/s interval from the effective publication, even when the package read is slow', async () => {
    const s = await setup()
    const a = await s.connect()
    const times: number[] = []
    const reservePreview = s.bridge.reservePreview.bind(s.bridge)
    s.bridge.reservePreview = (...args) => { times.push(s.now()); return reservePreview(...args) }
    // The first replacement's read takes 600 ms, the second's none.
    s.loadCosts.push(600, 0)
    const first = s.previews.draft({ instance: a.instance, files: { 'index.html': '1' } })
    const second = s.previews.draft({ instance: a.instance, files: { 'index.html': '2' } })
    // The second was waiting, not superseded by a third: both publish.
    expect(await first).toMatchObject({ ok: true })
    expect(await second).toMatchObject({ ok: true })
    expect(times).toHaveLength(2)
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(500)
    s.bridge.close()
  })
  it('one replacement at a time, coalesced, at most 2/s; a stale or superseded call is refused', async () => {
    const s = await setup()
    const a = await s.connect()
    const first = s.previews.draft({ instance: a.instance, files: { 'index.html': '1' } })
    const second = s.previews.draft({ instance: a.instance, files: { 'index.html': '2' } })
    const third = s.previews.draft({ instance: a.instance, files: { 'index.html': '3' } })
    const started = s.now()
    await expect(second).rejects.toThrow('component_draft_superseded')
    const one = await first, three = await third
    expect(one).toMatchObject({ ok: true })
    expect(s.now() - started).toBeGreaterThanOrEqual(500)
    expect((await open(s, three)).document.body).toBe('3')
    // A call naming an instance the preview no longer has (the one before the last reload) is refused.
    await expect(s.previews.clearDraft({ instance: (one as { instance: string }).instance })).rejects.toThrow('component_document_changed')
    s.bridge.close()
  })
  it('typing, saving, typing: the draft survives the save reload and a failed save, and the newest buffer wins', async () => {
    const s = await setup()
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'v0')
    const a = await s.connect()
    const v1 = await open(s, await s.previews.draft({ instance: a.instance, files: { 'app.js': 'v1', 'index.html': '<p>dirty</p>' } }))
    // A failed save changes nothing on disk: the draft is still the preview.
    expect((await v1.get('app.js')).body).toBe('v1')
    // app.js saved: the watcher ends the instance, the studio reserves again; the other dirty buffer is still there.
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'v1')
    s.watches.at(-1)!.invalidate()
    expect(s.bridge.preview(v1.instance)).toBeUndefined()
    const saved = await open(s, await s.previews.reserve({ workspaceId: s.workspaces[0], componentId: 'demo' }))
    expect(saved.document.body).toBe('<p>dirty</p>')
    // Typing again before the studio's own post-save snapshot: a late clear naming the old instance cannot erase it.
    const v2 = await open(s, await s.previews.draft({ instance: saved.instance, files: { 'app.js': 'v2', 'index.html': '<p>dirty</p>' } }))
    await expect(s.previews.clearDraft({ instance: saved.instance })).rejects.toThrow('component_document_changed')
    expect((await v2.get('app.js')).body).toBe('v2')
    expect(await readFile(path.join(s.directory, 'demo', 'app.js'), 'utf8')).toBe('v1')
    s.bridge.close()
  })
  it('is released on destroy, project closing, package invalidation and another component or project', async () => {
    const s = await setup()
    await writeFile(path.join(s.directory, 'demo', 'app.js'), 'disk()')
    const draftOn = async (workspaceId = s.workspaces[0]) => {
      const a = await s.connect(workspaceId)
      return open(s, await s.previews.draft({ instance: a.instance, files: { 'app.js': 'draft()' } }))
    }
    const reserved = async (workspaceId = s.workspaces[0]) => (await open(s, await s.previews.reserve({ workspaceId, componentId: 'demo' }))).get('app.js')
    await draftOn()
    s.previews.destroy()
    expect((await reserved()).body).toBe('disk()')
    await draftOn()
    expect((await reserved(s.workspaces[1])).body).toBe('disk()')
    await draftOn()
    s.gate.hold('demo')()
    expect((await reserved()).body).toBe('disk()')
    const pending = (await draftOn()).instance
    const waiting = s.previews.draft({ instance: pending, files: { 'app.js': 'late()' } })
    s.closedWorkspaces.add(s.workspaces[0])
    s.previews.workspaceClosed(s.workspaces[0])
    await expect(waiting).rejects.toThrow('component_document_changed')
    expect(s.bridge.previewOf(10)).toBeUndefined()
    s.bridge.close()
  })
})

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
    expect(await a.call('secrets.status')).toEqual({ ok: true, value: [{ key: 'token', set: true, allowed: false, required: false }] })
    expect(await a.call('http.request', { url: `${origin}/x` })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    s.previews.grant({ capability: `http:${origin}`, allowed: true })
    const body = async () => { const result = await a.call('http.request', { url: `${origin}/x` }); return JSON.parse((result.value as { body: string }).body) }
    expect(await body()).toEqual({ authorization: null })
    s.previews.grant({ capability: 'secret:token', allowed: true })
    expect(await a.call('secrets.status')).toEqual({ ok: true, value: [{ key: 'token', set: true, allowed: true, required: false }] })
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
