import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentHttpInput, ComponentJiraInput, ComponentCredentialCreate, ComponentCredentialUnselect } from '../../../packages/protocol/components'
import { migrate } from '../database'
import { ComponentCredentials } from './credentials'
import { ComponentHttp } from './http'

const servers: Server[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
async function serve(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
function credentials() {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(binding.workspaceId, 'Test', '.', '{}')
  const safe = { isEncryptionAvailable: vi.fn(() => true), encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)), decryptString: vi.fn((value: Buffer) => value.toString().slice(10)) }
  return { db, safe, service: new ComponentCredentials(db, safe) }
}
describe('component mediated HTTP and host credentials', () => {
  it('rejects non-global IPv6, 6to4 and .local. before contacting the transport', async () => {
    const fetcher = vi.fn(fetch)
    for (const address of ['2::1', '3:4::', '2002:7f00:1::', '2002:a00:1::']) {
      const http = new ComponentHttp({ fetch: fetcher, origins: () => ['https://public.test'], permits: () => true, resolve: async () => [address] })
      await expect(http.request(binding, ComponentHttpInput.parse({ url: 'https://public.test' }))).rejects.toThrow('component_http_denied')
    }
    const resolver = vi.fn(async () => ['2606:4700:4700::1111'])
    const local = new ComponentHttp({ fetch: fetcher, origins: () => ['https://x.local.'], permits: () => true, resolve: resolver })
    await expect(local.request(binding, ComponentHttpInput.parse({ url: 'https://x.local.' }))).rejects.toThrow('component_http_denied')
    expect(resolver).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('preserves permission revocation as the abort error, including after dispatch', async () => {
    const controller = new AbortController()
    let started!: () => void
    const dispatched = new Promise<void>(resolve => { started = resolve })
    const http = new ComponentHttp({ fetch: async () => {
      started()
      return new Promise<Response>(() => {})
    }, origins: () => ['http://localhost:1234'], permits: () => true })
    const pending = http.request(binding, ComponentHttpInput.parse({ url: 'http://localhost:1234', method: 'POST', body: 'x' }), controller.signal)
    const asserted = expect(pending).rejects.toMatchObject({ message: 'component_permission_denied', mayHaveActed: true })
    await dispatched
    controller.abort('component_permission_denied')
    await asserted
  })
  it('requires HTTPS for credentials except explicit HTTP localhost and unselects only the profile tuple', () => {
    const input = { label: 'Jira', origin: 'https://jira.test', kind: 'jira-dc', token: 'secret' }
    for (const origin of ['http://jira.test', 'http://10.0.0.1', 'http://localhost.evil', 'http://[::1]']) {
      expect(ComponentCredentialCreate.safeParse({ ...input, origin }).success).toBe(false)
    }
    for (const origin of ['https://jira.test', 'http://localhost:8080', 'http://127.0.0.1:8080']) {
      expect(ComponentCredentialCreate.safeParse({ ...input, origin }).success).toBe(true)
    }
    const s = credentials()
    const profile = s.service.create(input)
    const other = { ...binding, manifestHash: 'b'.repeat(64) }
    s.service.select(binding, profile.ref)
    s.service.select(other, profile.ref)
    s.service.unselect(binding)
    s.service.unselect(binding)
    expect(s.service.selected(binding)).toBeUndefined()
    expect(s.service.selected(other)?.ref).toBe(profile.ref)
    expect(s.service.list()).toEqual([profile])
    const { componentId, manifestHash, instance, generation } = binding
    expect(ComponentCredentialUnselect.parse({ workspaceId: binding.workspaceId, nodeId: binding.nodeId, proof: { componentId, manifestHash, instance, generation } })).toBeDefined()
    s.db.close()
  })
  it('requires exact manifest and grant, omits credential headers and filters responses on a real local server', async () => {
    let received: any
    const origin = await serve((request, response) => {
      received = request.headers
      response.setHeader('set-cookie', 'secret=never')
      response.setHeader('content-type', 'application/json')
      response.setHeader('x-secret', 'never')
      response.end('{"ok":true}')
    })
    let granted = false
    const http = new ComponentHttp({ fetch, origins: () => [origin], permits: (_binding, key) => granted && key === `http:${origin}` })
    const input = ComponentHttpInput.parse({ url: `${origin}/x`, headers: { Cookie: 'secret', Authorization: 'token', 'X-Secret': 'no', Accept: 'application/json' } })
    await expect(http.request(binding, input)).rejects.toThrow('component_permission_denied')
    granted = true
    const result = await http.request(binding, input)
    expect(result).toEqual({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
    expect(received.authorization).toBeUndefined()
    expect(received.cookie).toBeUndefined()
    expect(received['x-secret']).toBeUndefined()
    expect(received.accept).toBe('application/json')
    const other = new ComponentHttp({ fetch, origins: () => [], permits: () => true })
    await expect(other.request(binding, input)).rejects.toThrow('component_permission_denied')
  })
  it('revalidates redirect origins and blocks private/link-local and DNS aliases of loopback', async () => {
    let hits = 0
    const target = await serve((_request, response) => {
      hits++
      response.end('target')
    })
    const origin = await serve((_request, response) => {
      response.writeHead(302, { location: `${target}/next` })
      response.end()
    })
    const http = new ComponentHttp({ fetch, origins: () => [origin], permits: () => true })
    await expect(http.request(binding, ComponentHttpInput.parse({ url: origin }))).rejects.toThrow('component_permission_denied')
    expect(hits).toBe(0)
    for (const address of ['10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '127.0.0.1', '::1', 'fd00::1', '::ffff:7f00:1']) {
      const fetcher = vi.fn(fetch)
      const guarded = new ComponentHttp({ fetch: fetcher, origins: () => ['https://public.test'], permits: () => true, resolve: async () => [address] })
      await expect(guarded.request(binding, ComponentHttpInput.parse({ url: 'https://public.test' }))).rejects.toThrow('component_http_denied')
      expect(fetcher).not.toHaveBeenCalled()
    }
  })
  it('bounds body/response and discards a response after grant revocation', async () => {
    let permitted = true
    const origin = await serve((_request, response) => { response.end('x'.repeat(1048577)) })
    const http = new ComponentHttp({ fetch, origins: () => [origin], permits: () => permitted })
    const large = await http.request(binding, ComponentHttpInput.parse({ url: origin }))
    expect(large.truncated).toBe(true)
    expect(Buffer.byteLength(large.body)).toBe(1048576)
    await expect(http.request(binding, ComponentHttpInput.parse({ url: origin, method: 'POST', body: 'é'.repeat(140000) }))).rejects.toThrow('component_limit_exceeded')
    const revoked = new ComponentHttp({ fetch: async () => {
      permitted = false
      return new Response('private')
    }, origins: () => [origin], permits: () => permitted })
    await expect(revoked.request(binding, ComponentHttpInput.parse({ url: origin }))).rejects.toThrow('component_permission_denied')
  })
  it('aborts a stuck transport at the total deadline without exposing its error', async () => {
    vi.useFakeTimers()
    // AbortSignal.timeout uses the platform clock; a parent abort exercises the same race.
    const controller = new AbortController()
    const http = new ComponentHttp({ fetch: async () => new Promise<Response>(() => {}), origins: () => ['http://localhost:1234'], permits: () => true })
    const result = http.request(binding, ComponentHttpInput.parse({ url: 'http://localhost:1234' }), controller.signal)
    const assertion = expect(result).rejects.toThrow('component_timeout')
    controller.abort()
    await assertion
    const failed = new ComponentHttp({ fetch: async () => { throw new Error('/secret/file token=never') }, origins: () => ['http://localhost:1234'], permits: () => true })
    await expect(failed.request(binding, ComponentHttpInput.parse({ url: 'http://localhost:1234' }))).rejects.toThrow(/^component_http_failed$/)
  })
  it('persists encrypted secrets only, returns metadata, fails closed if encryption is unavailable', () => {
    const s = credentials()
    const meta = s.service.create({ label: 'Jira', origin: 'https://jira.test', kind: 'jira-cloud', email: 'user@example.com', token: 'TOP_SECRET' })
    expect(s.service.list()).toEqual([meta])
    expect(JSON.stringify(meta)).not.toContain('TOP_SECRET')
    expect(s.service.authorization(meta.origin)).toBe(`Basic ${Buffer.from('user@example.com:TOP_SECRET').toString('base64')}`)
    s.safe.isEncryptionAvailable.mockReturnValue(false)
    expect(() => s.service.create({ label: 'No', origin: 'https://other.test', kind: 'jira-dc', token: 'never' })).toThrow('component_credential_unavailable')
    expect(s.service.list()).toHaveLength(1)
    expect(() => s.service.authorization(meta.origin)).toThrow('component_credential_unavailable')
    s.service.delete(meta.ref)
    expect(s.service.list()).toEqual([])
    s.db.close()
  })
  it('maps Jira fields only and never returns server headers, body or account secrets', async () => {
    let auth = ''
    let url = ''
    let requestBody = ''
    const origin = await serve(async (request, response) => {
      auth = request.headers.authorization ?? ''
      url = request.url ?? ''
      for await (const chunk of request) requestBody += chunk
      response.setHeader('x-secret', 'SECRET_HEADER')
      response.end(JSON.stringify({ total: 1, secret: 'ROOT_SECRET', issues: [{ key: 'DEMO-1', secret: 'ISSUE_SECRET', fields: { summary: 'Hello', status: { name: 'Open', secret: 'no' }, assignee: { displayName: 'User', emailAddress: 'PRIVATE_EMAIL', accountId: 'PRIVATE_ACCOUNT' }, description: 'PRIVATE_DESCRIPTION' } }] }))
    })
    const s = credentials()
    const profile = s.service.create({ label: 'Local Jira', origin, kind: 'jira-dc', token: 'HOST_TOKEN' })
    s.service.select(binding, profile.ref)
    const http = new ComponentHttp({ fetch, origins: () => [origin], permits: () => true, credentials: s.service })
    expect(s.service.selected({ ...binding, manifestHash: 'b'.repeat(64) })).toBeUndefined()
    const result = await http.jira(binding, ComponentJiraInput.parse({ jql: 'project = DEMO', fields: ['summary', 'status', 'assignee'], maxResults: 1 }))
    expect(auth).toBe('Bearer HOST_TOKEN')
    expect(url).toBe('/rest/api/3/search')
    expect(JSON.parse(requestBody)).toMatchObject({ maxResults: 1, startAt: 0 })
    expect(result).toEqual({ issues: [{ key: 'DEMO-1', fields: { summary: 'Hello', status: { name: 'Open' }, assignee: { displayName: 'User' } } }], total: 1, startAt: 0, maxResults: 1 })
    expect(JSON.stringify(result)).not.toMatch(/SECRET|PRIVATE|HOST_TOKEN/)
    s.service.delete(profile.ref)
    expect(s.service.selected(binding)).toBeUndefined()
    await expect(http.jira(binding, ComponentJiraInput.parse({ jql: '', fields: ['key'] }))).rejects.toThrow('component_credential_unavailable')
    s.db.close()
  })
  it('never sends Jira credentials across origins and masks server errors', async () => {
    let leaked = false
    const target = await serve((_request, response) => {
      leaked = true
      response.end('bad')
    })
    let redirect = true
    const origin = await serve((_request, response) => {
      if (redirect) response.writeHead(307, { location: target })
      else response.writeHead(401)
      response.end('PASSWORD_ACCOUNT_INTERNAL_PATH')
    })
    const s = credentials()
    const profile = s.service.create({ label: 'Jira', origin, kind: 'jira-dc', token: 'SECRET' })
    s.service.select(binding, profile.ref)
    const http = new ComponentHttp({ fetch, origins: () => [origin, target], permits: () => true, credentials: s.service })
    const input = ComponentJiraInput.parse({ jql: '', fields: ['key'] })
    await expect(http.jira(binding, input)).rejects.toThrow('component_http_denied')
    expect(leaked).toBe(false)
    redirect = false
    await expect(http.jira(binding, input)).rejects.toThrow(/^component_jira_unavailable$/)
    s.db.close()
  })
})
