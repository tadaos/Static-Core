import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { migrate } from '../database'
import { ComponentAction, ComponentBinding, ComponentDecisionKey, ComponentHttpInput, ComponentManifest, componentSecretHelpUrl } from '../../../packages/protocol/components'
import { ActionGrants } from './action-grants'
import { ComponentDecisions } from './decisions'
import { ComponentHttp } from './http'
import { ComponentSecrets, executorSecret } from './secrets'

// Trello v3 W3 (main): one key for reading and writing, help links, the factory preset's intent and the v2 migration.
const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})
async function serve(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
const base = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'component' as const, defaultSize: { width: 200, height: 200 } }
const field = (key: string, extra: object = {}) => ({ key, label: key, ...extra })
const key = (extra: object = {}, origin = 'https://api.trello.com') => ({ key: 'trello', label: 'Trello', origins: [origin], inject: { header: 'Authorization', format: 'Bearer {value}' }, ...extra })
const parse = (secrets: object[], requests: object = { http: ['https://api.trello.com'] }) => ComponentManifest.safeParse({ ...base, requests, secrets }).success

describe('W3 manifest: methods, replaces, help', () => {
  it('keeps current manifests valid and checks the new fields', () => {
    expect(parse([key()])).toBe(true)
    expect(parse([key({ methods: ['GET'] })])).toBe(true)
    expect(parse([key({ methods: ['GET', 'GET'] })])).toBe(false)
    expect(parse([key({ methods: [] })])).toBe(false)
    expect(parse([key({ methods: ['GET'], use: 'actions' })])).toBe(false)
    expect(parse([key({ methods: ['TRACE'] })])).toBe(false)
    expect(parse([key({ replaces: ['trelloWrite'] })])).toBe(true)
    expect(parse([key({ replaces: ['trello'] })])).toBe(false)
    expect(parse([key({ replaces: ['old'] }), { ...key({}, 'https://api.trello.com'), key: 'old', use: 'actions' }])).toBe(false)
    // one key per origin and header serves the executor
    expect(parse([key({ methods: ['GET'] }), { ...key({ use: 'actions' }), key: 'write' }])).toBe(false)
    expect(parse([key(), { ...key({ use: 'actions' }), key: 'write' }])).toBe(true)
  })
  it('a help link is https on requests.open, with placeholders only of the other fields', () => {
    const open = { http: ['https://api.trello.com'], open: ['https://trello.com'] }
    const fields = (help: object) => [field('apiKey', { help }), field('token')]
    const secret = (help: object) => key({ fields: fields(help), inject: { header: 'Authorization', format: 'K {apiKey} T {token}' } })
    expect(parse([secret({ label: 'Pegar', url: 'https://trello.com/app-key' })], open)).toBe(true)
    expect(parse([key({ fields: [field('apiKey'), field('token', { help: { label: 'Autorizar', url: 'https://trello.com/1/authorize?key={apiKey}&scope=read,write&expiration=never' } })], inject: { header: 'Authorization', format: 'K {apiKey} T {token}' } })], open)).toBe(true)
    // own field, unknown field, origin outside requests.open, http, placeholder in the host, credentials
    expect(parse([secret({ label: 'x', url: 'https://trello.com/x?k={apiKey}' })], open)).toBe(false)
    expect(parse([secret({ label: 'x', url: 'https://trello.com/x?k={other}' })], open)).toBe(false)
    expect(parse([secret({ label: 'x', url: 'https://evil.test/x' })], open)).toBe(false)
    expect(parse([secret({ label: 'x', url: 'https://trello.com/x' })], { http: ['https://api.trello.com'] })).toBe(false)
    expect(parse([secret({ label: 'x', url: 'http://trello.com/x' })], open)).toBe(false)
    expect(parse([secret({ label: 'x', url: 'https://{token}.trello.com/x' })], open)).toBe(false)
    expect(parse([secret({ label: 'x', url: 'https://u:p@trello.com/x' })], open)).toBe(false)
  })
  it('the host fills a help link URL-encoded, and gives no link for an empty or unknown part', () => {
    const template = 'https://trello.com/1/authorize?key={apiKey}&scope=read,write&expiration=never'
    expect(componentSecretHelpUrl(template, { apiKey: ' a b&c=d/ ' })).toBe('https://trello.com/1/authorize?key=a%20b%26c%3Dd%2F&scope=read,write&expiration=never')
    expect(componentSecretHelpUrl(template, { apiKey: '  ' })).toBeNull()
    expect(componentSecretHelpUrl(template, {})).toBeNull()
    expect(componentSecretHelpUrl('https://trello.com/{apiKey}', { apiKey: '@evil.test/x' })).toBe('https://trello.com/%40evil.test%2Fx')
    expect(componentSecretHelpUrl('http://trello.com/x', {})).toBeNull()
    expect(componentSecretHelpUrl('https://{apiKey}.test/x', { apiKey: 'a' })).toBeNull()
  })
})

describe('W3 one key: http.request is limited to the declared methods', () => {
  function setup(origin: string, secret: object) {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(binding.workspaceId, 'Test', '.', '{}')
    const manifest = ComponentManifest.parse({ ...base, requests: { http: [origin] }, secrets: [{ key: 'trello', label: 'T', origins: [origin], inject: { header: 'Authorization', format: 'Bearer {value}' }, ...secret }] })
    const safe = { isEncryptionAvailable: vi.fn(() => true), encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)), decryptString: vi.fn((value: Buffer) => value.toString().slice(10)) }
    const store = new ComponentSecrets(db, safe)
    const decisions = new ComponentDecisions(db)
    const allow = (capability: string) => decisions.decide(ComponentDecisionKey.parse({ componentId: 'demo', manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }), true)
    const http = new ComponentHttp({
      fetch: (url, options) => fetch(url, options), origins: () => [origin],
      permits: (_b, capability) => decisions.permits({ componentId: 'demo', manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }),
      secrets: { declared: () => manifest.secrets ?? [], value: (_b, name) => store.value('demo', binding.workspaceId, name) }
    })
    allow(`http:${origin}`); allow('secret:trello')
    store.set(manifest, binding.workspaceId, 'trello', 'tok')
    return { binding, manifest, http }
  }
  it('GET carries the key; any other method is refused before a request is sent, and the executor still finds the key', async () => {
    let received = 0
    const origin = await serve((request, response) => { received++; response.end(JSON.stringify({ authorization: request.headers.authorization ?? null })) })
    const s = setup(origin, { methods: ['GET'] })
    const call = (method: string) => s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/x`, method, ...(method === 'GET' ? {} : { body: '{}' }) }))
    expect(JSON.parse((await call('GET')).body)).toEqual({ authorization: 'Bearer tok' })
    expect(received).toBe(1)
    await expect(s.http.request(s.binding, ComponentHttpInput.parse({ url: origin + '/x?%5Fmethod=PUT' }))).rejects.toThrow('component_http_denied')
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) await expect(call(method), method).rejects.toThrow('component_http_denied')
    expect(received).toBe(1)
    expect(executorSecret(s.manifest.secrets, origin)?.key).toBe('trello')
  })
  it('a key without methods keeps the old behaviour and is not an executor key', async () => {
    const origin = await serve((request, response) => response.end(JSON.stringify({ authorization: request.headers.authorization ?? null })))
    const s = setup(origin, {})
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/x`, method: 'POST', body: '{}' }))).body)).toEqual({ authorization: 'Bearer tok' })
    expect(executorSecret(s.manifest.secrets, origin)).toBeUndefined()
  })
  it('checks the effective method before following a same-origin redirect', async () => {
    const received: string[] = []
    const origin = await serve((request, response) => {
      received.push(request.method!)
      if (request.url === '/start') response.writeHead(303, { location: '/finish' })
      response.end()
    })
    const s = setup(origin, { methods: ['POST'] })
    await expect(s.http.request(s.binding, ComponentHttpInput.parse({ url: origin + '/start', method: 'POST' }))).rejects.toThrow('component_http_denied')
    expect(received).toEqual(['POST'])
  })
})

describe('W3 preset: intent per action and actor, granted once when the scope is ready', () => {
  const scope = { path: '/cards/{id}', field: 'idBoard', storageKey: 'board', storageField: 'id' }
  const rename = ComponentAction.parse({ key: 'rename', label: 'Renomear', method: 'PUT', origin: 'https://api.trello.com', path: '/1/cards/{id}', params: { id: { type: 'id', label: 'Card' } }, scope })
  const remove = ComponentAction.parse({ key: 'remove', label: 'Excluir', method: 'DELETE', origin: 'https://api.trello.com', path: '/1/cards/{id}', params: { id: { type: 'id', label: 'Card' } }, scope, risk: 'destructive' })
  const open = ComponentAction.parse({ key: 'noscope', label: 'Sem escopo', method: 'POST', origin: 'https://api.trello.com', path: '/1/cards/{id}/x', params: { id: { type: 'id', label: 'Card' } } })
  const declarations = [rename, remove, open]
  function build() {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(binding.workspaceId, 'Test', '.', '{}')
    const storage: { board?: { id: string } } = {}
    const grants = new ActionGrants(db, (_b, name) => (storage as Record<string, unknown>)[name])
    return { db, binding, storage, grants }
  }
  it('registers the intent, grants nothing while the scope is not ready, then grants both actors once without a click', () => {
    const { db, binding, storage, grants } = build()
    expect(grants.intend(binding, declarations)).toEqual({ granted: 0, intended: 2 })
    expect(grants.list(binding, declarations).actions.every(each => !each.allowed.component && !each.allowed.agent)).toBe(true)
    storage.board = { id: 'b1' }
    expect(grants.settle(binding, declarations)).toEqual({ granted: 2, intended: 0 })
    const view = grants.list(binding, declarations)
    expect(view.actions.find(each => each.key === 'rename')!.allowed).toEqual({ component: true, agent: true })
    expect(view.actions.find(each => each.key === 'remove')!.allowed).toEqual({ component: false, agent: false })
    expect(view.actions.find(each => each.key === 'noscope')!.allowed).toEqual({ component: false, agent: false })
    expect(view.destructive).toEqual({ component: false, agent: false })
    expect(view.actions.map(each => [each.key, each.method])).toEqual([['rename', 'PUT'], ['remove', 'DELETE'], ['noscope', 'POST']])
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_action_intents').get()).toMatchObject({ n: 0 })
    // changing the board later does not reapply, and a second settle does nothing
    storage.board = { id: 'b2' }
    expect(grants.settle(binding, declarations)).toEqual({ granted: 0, intended: 0 })
    expect(grants.permits(binding, rename, 'component')).toBe(false)
  })
  it('grants right away when the scope is already ready, never twice, and a revoked grant stays revoked', () => {
    const { binding, storage, grants } = build()
    storage.board = { id: 'b1' }
    expect(grants.intend(binding, declarations)).toEqual({ granted: 2, intended: 0 })
    const revision = grants.list(binding, declarations).revision
    grants.edit(binding, declarations, { revision, actor: 'agent', allowed: false, change: { kind: 'actions', keys: ['rename'] } })
    expect(grants.intend(binding, declarations)).toEqual({ granted: 2, intended: 0 })
  })
  it('is per node: another card with the same package gets nothing', () => {
    const { db, binding, storage, grants } = build()
    const other = { ...binding, nodeId: randomUUID() }
    grants.intend(binding, declarations)
    storage.board = { id: 'b1' }
    expect(grants.settle(other, declarations)).toEqual({ granted: 0, intended: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_action_grants').get()).toMatchObject({ n: 0 })
  })
  it('revoking before board selection cancels only that actor’s intent', () => {
    const { binding, storage, grants } = build()
    grants.intend(binding, declarations)
    grants.edit(binding, declarations, { revision: grants.list(binding, declarations).revision, actor: 'agent', allowed: false, change: { kind: 'actions', keys: ['rename'] } })
    storage.board = { id: 'b1' }
    expect(grants.settle(binding, declarations).granted).toBe(1)
    expect(grants.permits(binding, rename, 'agent')).toBe(false)
  })
  it.each(['action:rename', 'storage', 'secret:trello', 'http:https://api.trello.com', 'manifest'])('discards pending consent on %s', capability => {
    const { binding, storage, grants } = build()
    grants.intend(binding, declarations)
    if (capability === 'manifest') grants.bindManifest({ ...binding, manifestHash: 'b'.repeat(64) })
    else grants.revokeCapability(ComponentDecisionKey.parse({ workspaceId: binding.workspaceId, componentId: binding.componentId, manifestHash: binding.manifestHash, capability }))
    grants.bindManifest(binding)
    storage.board = { id: 'b1' }
    expect(grants.settle(binding, declarations)).toEqual({ granted: 0, intended: 0 })
  })
})

describe('W3 migration: trelloWrite becomes trello', () => {
  const origin = 'https://api.trello.com'
  const manifest = ComponentManifest.parse({ ...base, requests: { http: [origin] }, secrets: [key({ replaces: ['trelloWrite'], methods: ['GET'] })] })
  const oldManifest = ComponentManifest.parse({ ...base, requests: { http: [origin] }, secrets: [key(), { ...key({ use: 'actions' }), key: 'trelloWrite' }] })
  function build(safeOk = true) {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const workspace = randomUUID()
    db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(workspace, 'Test', '.', '{}')
    const safe = { isEncryptionAvailable: vi.fn(() => safeOk), encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)), decryptString: vi.fn((value: Buffer) => value.toString().slice(10)) }
    return { db, workspace, store: new ComponentSecrets(db, safe) }
  }
  const rows = (db: DatabaseSync) => (db.prepare('SELECT key FROM component_secrets ORDER BY key').all() as { key: string }[]).map(row => row.key)
  it('zero keys: nothing happens', () => {
    const { db, workspace, store } = build()
    expect(store.migrateLegacy(manifest, workspace)).toBe('none')
    expect(rows(db)).toEqual([])
  })
  it('only the old write key: it becomes trello, the old one goes after, and no permanent grant appears', () => {
    const { db, workspace, store } = build()
    store.set(oldManifest, workspace, 'trelloWrite', 'write-value')
    const changes: string[] = []
    store.onChange(change => changes.push(change.key))
    expect(store.migrateLegacy(manifest, workspace)).toBe('migrated')
    expect(rows(db)).toEqual(['trello'])
    expect(store.value('demo', workspace, 'trello')).toBe('write-value')
    expect(store.state(manifest, workspace).secrets[0]).toMatchObject({ key: 'trello', set: true })
    expect(changes).toContain('trello')
    expect(store.migrateLegacy(manifest, workspace)).toBe('none')
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_action_grants').get()).toMatchObject({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM component_action_intents').get()).toMatchObject({ n: 0 })
  })
  it('only the read key: nothing to adopt and it stays', () => {
    const { db, workspace, store } = build()
    store.set(oldManifest, workspace, 'trello', 'read-value')
    expect(store.migrateLegacy(manifest, workspace)).toBe('none')
    expect(rows(db)).toEqual(['trello'])
    expect(store.value('demo', workspace, 'trello')).toBe('read-value')
  })
  it('two keys: both kept and reported until the user chooses; the choice copies, then removes the old one', () => {
    const { db, workspace, store } = build()
    store.set(oldManifest, workspace, 'trello', 'read-value')
    store.set(oldManifest, workspace, 'trelloWrite', 'write-value')
    expect(store.migrateLegacy(manifest, workspace)).toBe('conflict')
    expect(rows(db)).toEqual(['trello', 'trelloWrite'])
    expect(store.state(manifest, workspace).secrets[0].legacy).toEqual(['trelloWrite'])
    expect(store.migrateLegacy(manifest, workspace, { key: 'other', from: 'trelloWrite' })).toBe('none')
    expect(store.migrateLegacy(manifest, workspace, { key: 'trello', from: 'trelloWrite' })).toBe('migrated')
    expect(rows(db)).toEqual(['trello'])
    expect(store.value('demo', workspace, 'trello')).toBe('write-value')
  })
  it('a failure writing the new key keeps the old one; no encryption keeps both; an old key still declared is not touched', () => {
    const { db, workspace, store } = build()
    store.set(oldManifest, workspace, 'trelloWrite', 'write-value')
    db.exec("CREATE TRIGGER no_trello BEFORE INSERT ON component_secrets WHEN NEW.key='trello' BEGIN SELECT RAISE(ABORT,'boom'); END")
    expect(store.migrateLegacy(manifest, workspace)).toBe('unavailable')
    expect(rows(db)).toEqual(['trelloWrite'])
    expect(store.value('demo', workspace, 'trelloWrite')).toBe('write-value')
    db.exec('DROP TRIGGER no_trello')
    const off = build(false)
    off.db.prepare('INSERT INTO component_secrets VALUES(?,?,?,?)').run('demo', off.workspace, 'trelloWrite', Buffer.from('encrypted:x'))
    expect(off.store.migrateLegacy(manifest, off.workspace)).toBe('unavailable')
    expect(rows(off.db)).toEqual(['trelloWrite'])
    expect(store.migrateLegacy(oldManifest, workspace)).toBe('none')
    expect(rows(db)).toEqual(['trelloWrite'])
  })
})
