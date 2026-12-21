import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentHttpInput } from '../../../packages/protocol/components'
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
describe('component mediated HTTP', () => {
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
})
