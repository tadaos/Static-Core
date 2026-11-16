import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { migrate } from '../database'
import { ComponentBinding, ComponentDecisionKey, ComponentHttpInput, ComponentManifest, ComponentRequest, componentConfigApplies, componentSecretJoin } from '../../../packages/protocol/components'
import { ComponentSecrets, cancelOnSecretChange, componentSecretsHandlers } from './secrets'
import { ComponentDecisions } from './decisions'
import { ComponentHttp } from './http'
import { ComponentAgents } from './agents'
import { ComponentReadApi } from './api'
import { componentSdk } from './protocol'
import { asked } from '../wiring/component-grants'

const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
async function serve(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
const base = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'component' as const, defaultSize: { width: 200, height: 200 } }
const SECRET = 'tok-$&-segredo-123'
const secret = (key: string, origins: string[], header: 'Authorization' | 'X-API-Key' = 'Authorization', format = 'Bearer {value}') => ({ key, label: key, origins, inject: { header, format } })
function setup(origins: string[], secrets: ReturnType<typeof secret>[], safe = { isEncryptionAvailable: vi.fn(() => true), encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)), decryptString: vi.fn((value: Buffer) => value.toString().slice(10)) }) {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(binding.workspaceId, 'Test', '.', '{}')
  const manifest = ComponentManifest.parse({ ...base, requests: { http: origins }, secrets })
  const store = new ComponentSecrets(db, safe)
  const decisions = new ComponentDecisions(db)
  const allow = (capability: string, allowed = true) => decisions.decide(ComponentDecisionKey.parse({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }), allowed)
  const http = new ComponentHttp({
    fetch: (url, options) => fetch(url, options),
    origins: () => manifest.requests.http ?? [],
    permits: (_binding, capability) => decisions.permits({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }),
    secrets: { declared: () => manifest.secrets ?? [], value: (_binding, key) => store.value(binding.componentId, binding.workspaceId, key) }
  })
  cancelOnSecretChange(decisions, store, http)
  return { db, binding, manifest, store, decisions, allow, http, safe }
}
// A server that answers with the auth headers it received (the reflection case).
const echo: RequestListener = (request, response) => {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ authorization: request.headers.authorization ?? null, apiKey: request.headers['x-api-key'] ?? null }))
}

describe('component secrets: manifest v1.1', () => {
  it('stays compatible with v1 and validates the secrets field', () => {
    const http = ['https://api.test', 'https://other.test']
    expect(ComponentManifest.safeParse({ ...base, requests: {} }).success).toBe(true)
    expect(ComponentManifest.safeParse({ ...base, requests: { http }, secrets: [secret('a', ['https://api.test']), secret('b', http, 'X-API-Key', '{value}')] }).success).toBe(true)
    expect(ComponentManifest.safeParse({ ...base, requests: { http }, secrets: Array.from({ length: 9 }, (_, i) => secret(`k${i}`, [http[0]], i % 2 ? 'Authorization' : 'X-API-Key')) }).success).toBe(false)
    for (const bad of [
      [secret('a', ['https://api.test']), secret('a', ['https://other.test'])],
      [secret('a', ['https://elsewhere.test'])],
      [secret('a', [])],
      [secret('a', ['https://api.test', 'https://api.test'])],
      [secret('a', ['https://api.test'], 'Cookie' as 'Authorization')],
      [secret('a', ['https://api.test'], 'Authorization', 'Bearer')],
      [secret('a', ['https://api.test'], 'Authorization', '{value}{value}')],
      [secret('a', ['https://api.test'], 'Authorization', 'Bearer {value}\r\nX: y')],
      [secret('a', ['https://api.test']), secret('b', ['https://api.test'])],
      [{ ...secret('a', ['https://api.test']), extra: true }],
      [{ ...secret('a', ['https://api.test']), inject: { header: 'Authorization', format: '{value}', more: 1 } }]
    ]) expect(ComponentManifest.safeParse({ ...base, requests: { http }, secrets: bad }).success, JSON.stringify(bad)).toBe(false)
  })
  it('asks a per-key decision secret:<key> and accepts it as a decision key', () => {
    const manifest = ComponentManifest.parse({ ...base, requests: { http: ['https://api.test'] }, secrets: [secret('token', ['https://api.test'])] })
    expect(asked(manifest)).toEqual(['http:https://api.test', 'secret:token'])
    const key = { componentId: 'demo', manifestHash: 'a'.repeat(64), workspaceId: randomUUID() }
    expect(ComponentDecisionKey.safeParse({ ...key, capability: 'secret:token' }).success).toBe(true)
    expect(ComponentDecisionKey.safeParse({ ...key, capability: 'secret:' }).success).toBe(false)
    expect(ComponentDecisionKey.safeParse({ ...key, capability: 'secret:1x' }).success).toBe(false)
  })
})

describe('component secrets: storage and host IPC', () => {
  it('encrypts, never lists a value, fails closed without safeStorage and cascades with the workspace', () => {
    const s = setup(['https://api.test'], [secret('token', ['https://api.test'])])
    expect(s.store.state(s.manifest, s.binding.workspaceId)).toEqual({ componentId: 'demo', secrets: [{ key: 'token', label: 'token', set: false, required: false }] })
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    const row = s.db.prepare('SELECT secret FROM component_secrets').get() as { secret: Uint8Array }
    expect(Buffer.from(row.secret).toString()).toBe(`encrypted:${SECRET}`)
    expect(JSON.stringify(s.store.state(s.manifest, s.binding.workspaceId))).not.toContain(SECRET)
    expect(s.store.state(s.manifest, s.binding.workspaceId).secrets[0].set).toBe(true)
    expect(() => s.store.set(s.manifest, s.binding.workspaceId, 'other', SECRET)).toThrow('component_secret_invalid')
    for (const bad of ['', 'a\nb', 'x'.repeat(8193), 'é'.repeat(4097)]) expect(() => s.store.set(s.manifest, s.binding.workspaceId, 'token', bad)).toThrow('component_secret_invalid')
    s.safe.isEncryptionAvailable.mockReturnValue(false)
    expect(() => s.store.set(s.manifest, s.binding.workspaceId, 'token', 'new')).toThrow('component_credential_unavailable')
    expect(() => s.store.value('demo', s.binding.workspaceId, 'token')).toThrow('component_credential_unavailable')
    s.safe.isEncryptionAvailable.mockReturnValue(true)
    expect(s.store.value('demo', s.binding.workspaceId, 'token')).toBe(SECRET)
    s.db.prepare('DELETE FROM workspaces').run()
    expect(s.db.prepare('SELECT count(*) n FROM component_secrets').get()).toMatchObject({ n: 0 })
  })
  it('answers the IPC with closed codes and never echoes the value', async () => {
    const s = setup(['https://api.test'], [secret('token', ['https://api.test'])])
    let open = true
    const ipc = componentSecretsHandlers({ secrets: s.store, workspace: () => ({ closed: !open }), load: async id => { if (id !== 'demo') throw new Error('nope'); return s.manifest } })
    const target = { workspaceId: s.binding.workspaceId, componentId: 'demo' }
    expect(await ipc.set({ ...target, key: 'token', value: SECRET })).toEqual({ componentId: 'demo', secrets: [{ key: 'token', label: 'token', set: true, required: false }] })
    expect(await ipc.state(target)).toEqual({ componentId: 'demo', secrets: [{ key: 'token', label: 'token', set: true, required: false }] })
    for (const bad of [{ ...target, key: 'token', value: `${SECRET}\u0000` }, { ...target, key: 'token', value: SECRET, extra: 1 }, { ...target, key: 'nope', value: SECRET }]) {
      const error = await ipc.set(bad).then(() => new Error('accepted'), value => value as Error)
      expect(error.message).toBe('component_secret_invalid')
      expect(JSON.stringify(error) + String(error.stack)).not.toContain(SECRET)
    }
    await expect(ipc.state({ ...target, componentId: 'missing' })).rejects.toThrow('component_manifest_invalid')
    open = false
    await expect(ipc.set({ ...target, key: 'token', value: 'other' })).rejects.toThrow('component_not_found')
    open = true
    expect(await ipc.remove({ ...target, key: 'token' })).toEqual({ componentId: 'demo', secrets: [{ key: 'token', label: 'token', set: false, required: false }] })
  })
})

describe('component secrets: http injection', () => {
  it('v2 V2: a write token (use actions) never reaches http.request, even granted, filled and alone on its origin', async () => {
    const origin = await serve(echo)
    const write = { ...secret('write', [origin]), use: 'actions' } as unknown as ReturnType<typeof secret>
    const s = setup([origin], [secret('read', [origin], 'Authorization', 'Read {value}'), write])
    s.allow(`http:${origin}`); s.allow('secret:read'); s.allow('secret:write')
    s.store.set(s.manifest, s.binding.workspaceId, 'write', SECRET)
    const call = async (input = {}) => JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/x`, ...input }))).body)
    expect(await call()).toEqual({ authorization: null, apiKey: null })
    expect(await call({ method: 'POST', body: '{}' })).toEqual({ authorization: null, apiKey: null })
    s.store.set(s.manifest, s.binding.workspaceId, 'read', 'r1')
    expect(await call()).toEqual({ authorization: 'Read r1', apiKey: null })
    const only = setup([origin], [write])
    only.allow(`http:${origin}`); only.allow('secret:write')
    only.store.set(only.manifest, only.binding.workspaceId, 'write', SECRET)
    expect(JSON.parse((await only.http.request(only.binding, ComponentHttpInput.parse({ url: `${origin}/x` }))).body)).toEqual({ authorization: null, apiKey: null })
  })
  it('injects only with the origin grant, the per-key decision and a value; the origin may reflect it', async () => {
    const origin = await serve(echo)
    const s = setup([origin], [secret('token', [origin])])
    const call = async () => JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/x` }))).body)
    await expect(call()).rejects.toThrow('component_permission_denied')
    s.allow(`http:${origin}`)
    expect(await call()).toEqual({ authorization: null, apiKey: null })
    s.allow('secret:token')
    expect(await call()).toEqual({ authorization: null, apiKey: null })
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    // Reflection (documented in §6.4 §10): the app never hands the key to the component, but the origin's server can
    // send it back in the body, which reaches the iframe like any response.
    expect(await call()).toEqual({ authorization: `Bearer ${SECRET}`, apiKey: null })
    s.allow('secret:token', false)
    expect(await call()).toEqual({ authorization: null, apiKey: null })
  })
  it('does not inject outside the secret origins, and keeps the old rule (Authorization dropped) there', async () => {
    const inside = await serve(echo), outside = await serve(echo)
    const s = setup([inside, outside], [secret('key', [inside], 'X-API-Key', '{value}')])
    s.allow(`http:${inside}`); s.allow(`http:${outside}`); s.allow('secret:key')
    s.store.set(s.manifest, s.binding.workspaceId, 'key', SECRET)
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: inside }))).body)).toEqual({ authorization: null, apiKey: SECRET })
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: outside, headers: { Authorization: 'mine' } }))).body)).toEqual({ authorization: null, apiKey: null })
  })
  it('refuses the iframe sending a secret header where a secret applies, before contacting the server', async () => {
    let hits = 0
    const origin = await serve((request, response) => { hits++; echo(request, response) })
    const s = setup([origin], [secret('token', [origin])])
    s.allow(`http:${origin}`)
    for (const headers of [{ Authorization: 'Bearer forged' }, { 'x-api-key': 'forged' }]) {
      await expect(s.http.request(s.binding, ComponentHttpInput.parse({ url: origin, headers }))).rejects.toMatchObject({ message: 'component_http_denied', mayHaveActed: false })
    }
    expect(hits).toBe(0)
  })
  it('drops the injected header on a redirect to another origin, even a granted one, and keeps it on the same origin', async () => {
    const seen: (string | null)[] = []
    const target = await serve((request: IncomingMessage, response) => { seen.push(request.headers.authorization ?? null); echo(request, response) })
    const origin = await serve((request, response) => {
      if (request.url === '/same') { response.statusCode = 302; response.setHeader('location', '/final'); response.end(); return }
      if (request.url === '/final') { echo(request, response); return }
      response.statusCode = 307; response.setHeader('location', `${target}/landed`); response.end()
    })
    const s = setup([origin, target], [secret('token', [origin, target])])
    s.allow(`http:${origin}`); s.allow(`http:${target}`); s.allow('secret:token')
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/away` }))).body)).toEqual({ authorization: null, apiKey: null })
    expect(seen).toEqual([null])
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/same` }))).body)).toEqual({ authorization: `Bearer ${SECRET}`, apiKey: null })
  })
  it('cancels the calls in flight on revocation, on a key change and on removal, never quoting the value', async () => {
    let arrived!: () => void
    const origin = await serve(() => { arrived() /* never answers */ })
    const s = setup([origin], [secret('token', [origin])])
    s.allow(`http:${origin}`); s.allow('secret:token')
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    const pending = () => {
      const reached = new Promise<void>(resolve => { arrived = resolve })
      return { reached, call: s.http.request(s.binding, ComponentHttpInput.parse({ url: origin, method: 'POST', body: 'x' })).then(() => new Error('answered') as Error & { mayHaveActed?: boolean }, error => error as Error & { mayHaveActed?: boolean }) }
    }
    let flight = pending()
    await flight.reached
    s.allow('secret:token', false)
    let error = await flight.call
    expect(error).toMatchObject({ message: 'component_permission_denied', mayHaveActed: true })
    expect(JSON.stringify(error) + String(error.stack)).not.toContain(SECRET)
    s.allow('secret:token')
    flight = pending()
    await flight.reached
    s.store.set(s.manifest, s.binding.workspaceId, 'token', 'novo-valor')
    error = await flight.call
    expect(error).toMatchObject({ message: 'component_cancelled', mayHaveActed: true })
    flight = pending()
    await flight.reached
    s.store.remove('demo', s.binding.workspaceId, 'token')
    expect(await flight.call).toMatchObject({ message: 'component_cancelled', mayHaveActed: true })
    // Another component's key or another workspace does not touch these calls (cancelSecret filters by tuple and key).
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    flight = pending()
    await flight.reached
    s.http.cancelSecret({ componentId: 'other', workspaceId: s.binding.workspaceId }, 'token', 'component_cancelled')
    s.http.cancelSecret({ componentId: 'demo', workspaceId: s.binding.workspaceId }, 'unrelated', 'component_cancelled')
    s.http.cancelSecret({ componentId: 'demo', workspaceId: s.binding.workspaceId, manifestHash: 'b'.repeat(64) }, 'token', 'component_permission_denied')
    const raced = await Promise.race([flight.call, new Promise(resolve => setTimeout(() => resolve('still pending'), 100))])
    expect(raced).toBe('still pending')
    s.http.cancelSecret({ componentId: 'demo', workspaceId: s.binding.workspaceId }, 'token', 'component_cancelled')
    expect(await flight.call).toMatchObject({ message: 'component_cancelled' })
  })
  it('answers component_credential_unavailable (no request) when the value cannot be decrypted', async () => {
    let hits = 0
    const origin = await serve((request, response) => { hits++; echo(request, response) })
    const s = setup([origin], [secret('token', [origin])])
    s.allow(`http:${origin}`); s.allow('secret:token')
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    s.safe.isEncryptionAvailable.mockReturnValue(false)
    await expect(s.http.request(s.binding, ComponentHttpInput.parse({ url: origin }))).rejects.toMatchObject({ message: 'component_credential_unavailable', mayHaveActed: false })
    expect(hits).toBe(0)
  })
})

describe('component secrets: bridge', () => {
  it('secrets.status gives key, set and allowed for the live manifest, never a value; the SDK exposes it', async () => {
    const s = setup(['https://api.test'], [secret('token', ['https://api.test']), secret('key', ['https://api.test'], 'X-API-Key', '{value}')])
    s.store.set(s.manifest, s.binding.workspaceId, 'token', SECRET)
    s.allow('secret:key')
    const api = new ComponentReadApi({
      workspace: id => ({ id, name: 'Test', cwd: '.' }),
      decision: key => s.decisions.permits(key),
      agents: new ComponentAgents({ registry: { list: () => [] } as never, cards: () => [] }),
      theme: () => ({}),
      secrets: s.store
    })
    const request = ComponentRequest.parse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'secrets.status', params: {} })
    const value = await api.invoke(s.binding, request, undefined, s.manifest)
    expect(value).toEqual([{ key: 'token', set: true, allowed: false, required: false }, { key: 'key', set: false, allowed: true, required: false }])
    expect(JSON.stringify(value)).not.toContain(SECRET)
    expect(ComponentRequest.safeParse({ ...request, params: { key: 'token' } }).success).toBe(false)
    expect(componentSdk).toContain("secrets: Object.freeze({status: () => call('secrets.status')})")
  })
})

// T1 (Trello plan): required and a secret in parts.
const KEY = 'k3y-abc', TOKEN = 'tok-xyz-987'
const trello = (origins: string[]) => ({
  key: 'trello', label: 'Trello', required: true, origins,
  fields: [{ key: 'apiKey', label: 'API key' }, { key: 'token', label: 'Token' }, { key: 'note', label: 'Nota', required: false }],
  inject: { header: 'Authorization' as const, format: 'OAuth oauth_consumer_key="{apiKey}", oauth_token="{token}"{note}' }
})
describe('component secrets: T1 required and parts', () => {
  const parse = (value: unknown) => ComponentManifest.safeParse({ ...base, requests: { http: ['https://api.test'] }, secrets: [value] }).success
  it('keeps old manifests valid and checks fields against the format', () => {
    expect(parse(secret('token', ['https://api.test']))).toBe(true)
    expect(parse({ ...secret('token', ['https://api.test']), required: true })).toBe(true)
    expect(parse(trello(['https://api.test']))).toBe(true)
    const t = trello(['https://api.test'])
    expect(parse({ ...t, inject: { ...t.inject, format: 'OAuth {apiKey} {token}' } })).toBe(false)
    expect(parse({ ...t, inject: { ...t.inject, format: 'OAuth {apiKey} {token} {note} {note}' } })).toBe(false)
    expect(parse({ ...t, inject: { ...t.inject, format: 'OAuth {apiKey} {token} {note} {other}' } })).toBe(false)
    expect(parse({ ...t, inject: { ...t.inject, format: '{value} {apiKey} {token} {note}' } })).toBe(false)
    expect(parse({ ...t, fields: [...t.fields, { key: 'token', label: 'x' }] })).toBe(false)
    expect(parse({ ...t, fields: [{ key: 'value', label: 'x' }], inject: { ...t.inject, format: 'Bearer {value}' } })).toBe(false)
    expect(parse({ ...secret('token', ['https://api.test'], 'Authorization', 'Bearer token') })).toBe(false)
  })
  it('joins the parts in the host, stores one value, refuses bad parts without quoting them, and injects as is', async () => {
    const origin = await serve(echo)
    const s = setup([origin], [trello([origin]) as never, secret('simple', [origin], 'X-API-Key', '{value}')])
    const target = { workspaceId: s.binding.workspaceId, componentId: 'demo' }
    const ipc = componentSecretsHandlers({ secrets: s.store, workspace: () => ({}), load: async () => s.manifest })
    expect((await ipc.state(target)).secrets[0]).toEqual({ key: 'trello', label: 'Trello', set: false, required: true, fields: [
      { key: 'apiKey', label: 'API key', required: true }, { key: 'token', label: 'Token', required: true }, { key: 'note', label: 'Nota', required: false }] })
    expect(s.store.missing(s.manifest, target.workspaceId).map(each => each.key)).toEqual(['trello'])
    for (const parts of [{ apiKey: KEY }, { apiKey: KEY, token: '  ' }, { apiKey: KEY, token: `${TOKEN}"` }, { apiKey: KEY, token: `a\\b` }, { apiKey: KEY, token: TOKEN, extra: 'x' }, { apiKey: KEY, token: 'a\nb' }]) {
      const failure = await ipc.set({ ...target, key: 'trello', parts }).catch(error => String(error))
      expect(failure).toContain('component_secret_invalid')
      expect(failure).not.toContain(KEY)
    }
    await expect(ipc.set({ ...target, key: 'trello', value: `OAuth ${KEY}` })).rejects.toThrow('component_secret_invalid')
    await expect(ipc.set({ ...target, key: 'simple', parts: { a: 'b' } })).rejects.toThrow('component_secret_invalid')
    await expect(ipc.set({ ...target, key: 'trello', value: 'x', parts: {} })).rejects.toThrow('component_secret_invalid')
    const state = await ipc.set({ ...target, key: 'trello', parts: { apiKey: ` ${KEY} `, token: TOKEN } })
    expect(JSON.stringify(state)).not.toContain(KEY)
    expect(state.secrets[0].set).toBe(true)
    expect(s.store.missing(s.manifest, target.workspaceId)).toEqual([])
    expect(s.store.value('demo', target.workspaceId, 'trello')).toBe(`OAuth oauth_consumer_key="${KEY}", oauth_token="${TOKEN}"`)
    s.allow(`http:${origin}`); s.allow('secret:trello')
    expect(JSON.parse((await s.http.request(s.binding, ComponentHttpInput.parse({ url: `${origin}/x` }))).body).authorization).toBe(`OAuth oauth_consumer_key="${KEY}", oauth_token="${TOKEN}"`)
  })
  it('joins in one pass: a placeholder inside a part stays literal', () => {
    const pair = { key: 'p', label: 'p', origins: ['https://api.test'], fields: [{ key: 'first', label: 'a' }, { key: 'second', label: 'b' }], inject: { header: 'Authorization' as const, format: 'Pair {first} / {second}' } }
    const manifest = ComponentManifest.parse({ ...base, requests: { http: ['https://api.test'] }, secrets: [pair] })
    expect(componentSecretJoin(manifest.secrets![0], { first: 'literal-{second}', second: 'token' })).toBe('Pair literal-{second} / token')
    expect(componentSecretJoin(manifest.secrets![0], { first: '{first}', second: '$&' })).toBe('Pair {first} / $&')
  })
  it('tells listeners when a part secret is set or removed (the card reads what is missing again)', () => {
    const s = setup(['https://api.test'], [trello(['https://api.test']) as never])
    const seen: unknown[] = []
    s.store.onChange(change => seen.push(change))
    s.store.setParts(s.manifest, s.binding.workspaceId, 'trello', { apiKey: KEY, token: TOKEN })
    s.store.remove('demo', s.binding.workspaceId, 'trello')
    expect(seen).toEqual([{ componentId: 'demo', workspaceId: s.binding.workspaceId, key: 'trello' }, { componentId: 'demo', workspaceId: s.binding.workspaceId, key: 'trello' }])
    expect(componentConfigApplies({ workspaceId: s.binding.workspaceId, componentId: 'demo' }, s.binding.workspaceId, 'demo')).toBe(true)
    expect(componentConfigApplies({ workspaceId: s.binding.workspaceId, componentId: 'demo' }, s.binding.workspaceId, 'other')).toBe(false)
    expect(componentConfigApplies({ workspaceId: randomUUID(), componentId: 'demo' }, s.binding.workspaceId, 'demo')).toBe(false)
  })
  it('secrets.status and settings.status say what is required and what is missing', async () => {
    const s = setup(['https://api.test'], [trello(['https://api.test']) as never])
    const manifest = ComponentManifest.parse({ ...s.manifest, settings: [
      { key: 'board', label: 'Quadro', type: 'text', required: true }, { key: 'every', label: 'Intervalo', type: 'number', required: true, default: 60 }, { key: 'loose', label: 'Livre', type: 'text' }] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Test', cwd: '.' }), decision: () => false, agents: new ComponentAgents({ registry: { list: () => [] } as never, cards: () => [] }), theme: () => ({}), secrets: s.store })
    const call = (method: string) => api.invoke(s.binding, ComponentRequest.parse({ version: 1, kind: 'request', requestId: randomUUID(), method, params: {} }), undefined, manifest)
    expect(await call('secrets.status')).toEqual([{ key: 'trello', set: false, allowed: false, required: true }])
    expect(await call('settings.status')).toEqual([{ key: 'board', required: true, set: false }, { key: 'every', required: true, set: true }, { key: 'loose', required: false, set: false }])
    expect(componentSdk).toContain("status: () => call('settings.status')")
  })
})
