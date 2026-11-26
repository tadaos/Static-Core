import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { ComponentHttpInput, ComponentJiraInput, componentSecretHeaderValue, type ComponentBinding, type ComponentSecret } from '../../../packages/protocol/components'
import type { ComponentCredentials } from './credentials'

type HttpInput = ReturnType<typeof ComponentHttpInput.parse>
type JiraInput = ReturnType<typeof ComponentJiraInput.parse>
export type ComponentFetch = (url: string, options: RequestInit & { credentials: 'omit' }) => Promise<Response>
const safeHeaders = new Set(['accept', 'content-type', 'accept-language'])
const responseHeaders = new Set(['content-type', 'etag', 'last-modified', 'retry-after'])
function localhost(host: string) {
  return ['localhost', '127.0.0.1'].includes(host.toLowerCase())
}
function publicAddress(raw: string) {
  const host = raw.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a === 198 && [18, 19].includes(b) || a >= 224)
  }
  // Only global unicast, excluding IPv4-mapped/compatible, link-local and unique-local.
  return isIP(host) === 6 && /^[23][a-f0-9]{3}:/.test(host) && !/^2002:/.test(host)
}
export async function resolvePublicAddress(url: URL, resolve = async (name: string) => (await lookup(name, { all: true })).map(item => item.address)) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const name = hostname.replace(/\.+$/, '')
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local')) throw new Error('component_http_denied')
  try {
    const addresses = isIP(hostname) ? [hostname] : await resolve(hostname)
    if (addresses.length && addresses.every(publicAddress)) return addresses[0]
  } catch { /* Treat resolver failures as denied destinations. */ }
  throw new Error('component_http_denied')
}
function abortError(signal: AbortSignal) {
  return new Error(['component_permission_denied', 'component_cancelled'].includes(signal.reason) ? signal.reason : 'component_timeout')
}
// A call in flight carrying secrets: what cancelSecret matches (the tuple and the keys injected).
type SecretFlight = { componentId: string, workspaceId: string, manifestHash: string, instance: string, keys: Set<string>, controller: AbortController }
export class ComponentHttp {
  private flights = new Set<SecretFlight>()
  constructor(private deps: {
    fetch: ComponentFetch
    origins: (binding: ComponentBinding) => readonly string[]
    permits: (binding: ComponentBinding, capability: string) => boolean
    credentials?: Pick<ComponentCredentials, 'selected' | 'authorization'>
    resolve?: (hostname: string) => Promise<string[]>
    // §6.4 §10: the live instance's declared secrets (its manifest, never the iframe's word) and the host-only value.
    secrets?: {
      declared: (binding: ComponentBinding) => readonly ComponentSecret[]
      value: (binding: ComponentBinding, key: string) => string | undefined
    }
  }) {}
  // A key changed or was removed (component_cancelled), or its decision was revoked (component_permission_denied): the
  // calls in flight that carry it end. manifestHash narrows to one hash (a decision); a value is shared by every hash.
  // instance narrows to one instance (a studio preview session's grant, §6.4 §12).
  cancelSecret(target: { componentId: string, workspaceId: string, manifestHash?: string, instance?: string }, key: string, reason: 'component_cancelled' | 'component_permission_denied') {
    for (const flight of this.flights) {
      if (flight.componentId !== target.componentId || flight.workspaceId !== target.workspaceId || !flight.keys.has(key)) continue
      if (target.manifestHash !== undefined && flight.manifestHash !== target.manifestHash) continue
      if (target.instance !== undefined && flight.instance !== target.instance) continue
      flight.controller.abort(reason)
    }
  }
  private granted(binding: ComponentBinding, origin: string) {
    return this.deps.origins(binding).includes(origin) && this.deps.permits(binding, `http:${origin}`)
  }
  // v2 V3 (§22): the same destination policy (granted origin, no .local, every resolved address public, localhost only
  // over http) for the action executor, which never goes through http.request.
  destination(binding: ComponentBinding, input: string, signal: AbortSignal) {
    return this.authorize(binding, input, signal)
  }
  private async authorize(binding: ComponentBinding, input: string, signal: AbortSignal) {
    let url: URL
    try { url = new URL(input) } catch { throw new Error('component_http_denied') }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !this.granted(binding, url.origin)) throw new Error('component_permission_denied')
    if (localhost(url.hostname) && url.protocol !== 'http:') throw new Error('component_http_denied')
    if (!localhost(url.hostname)) await resolvePublicAddress(url, this.deps.resolve)
    if (signal.aborted) throw abortError(signal)
    if (!this.granted(binding, url.origin)) throw new Error('component_permission_denied')
    return url
  }
  private async perform(binding: ComponentBinding, input: HttpInput, parent: AbortSignal | undefined, authorization?: string) {
    if (input.body && Buffer.byteLength(input.body) > 262144) throw new Error('component_limit_exceeded')
    const timer = AbortSignal.timeout(15000)
    const own = new AbortController()
    const signal = AbortSignal.any(parent ? [parent, timer, own.signal] : [timer, own.signal])
    let mayHaveActed = false
    let flight: SecretFlight | undefined
    const operation = async () => {
      let url = await this.authorize(binding, input.url, signal)
      const initialOrigin = url.origin
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(input.headers)) {
        if (safeHeaders.has(key.toLowerCase()) && !/[\x00-\x1f\x7f]/.test(value)) headers[key.toLowerCase()] = value
      }
      if (authorization) headers.authorization = authorization
      // Secrets (§6.4 §10), generic http only: those declared for the first origin. If any applies, the iframe may not
      // send the headers a secret uses (no silent mix); each one is injected only with the origin's http grant (checked
      // by authorize), the per-key decision secret:<key> of this hash and a filled value.
      // v2 V2 (§21): a write token (use 'actions') is never a candidate here, whatever the grants.
      const applicable = authorization ? [] : (this.deps.secrets?.declared(binding) ?? []).filter(secret => secret.use !== 'actions' && secret.origins.includes(initialOrigin))
      if (applicable.length && Object.keys(input.headers).some(key => ['authorization', 'x-api-key'].includes(key.toLowerCase()))) throw new Error('component_http_denied')
      const injected: ComponentSecret[] = []
      for (const secret of applicable) {
        if (!this.deps.permits(binding, `secret:${secret.key}`)) continue
        const value = this.deps.secrets!.value(binding, secret.key)
        if (value === undefined) continue
        // W3: a key that declares its methods is refused, before anything is sent, with any other method.
        if (secret.methods && !secret.methods.includes(input.method)) throw new Error('component_http_denied')
        headers[secret.inject.header.toLowerCase()] = componentSecretHeaderValue(secret, value)
        injected.push(secret)
      }
      if (injected.length) {
        flight = { componentId: binding.componentId, workspaceId: binding.workspaceId, manifestHash: binding.manifestHash, instance: binding.instance, keys: new Set(injected.map(secret => secret.key)), controller: own }
        this.flights.add(flight)
        // Already settled (aborted while authorize awaited): the finally below has run, so leave nothing behind.
        if (signal.aborted) { this.flights.delete(flight); throw abortError(signal) }
      }
      const stillAllowed = () => injected.every(secret => this.deps.permits(binding, `secret:${secret.key}`))
      let method = input.method
      let body = method === 'GET' ? undefined : input.body
      for (let redirects = 0; redirects <= 5; redirects++) {
        url = await this.authorize(binding, url.href, signal)
        // Credential recipes never follow a redirect to another origin, even if separately granted.
        if (authorization && url.origin !== initialOrigin) throw new Error('component_http_denied')
        // An injected secret never follows a redirect to another origin (even a granted one); once dropped, it stays
        // dropped for the rest of the chain.
        if (url.origin !== initialOrigin) for (const secret of injected) delete headers[secret.inject.header.toLowerCase()]
        if (!stillAllowed()) throw new Error('component_permission_denied')
        for (const secret of injected) {
          if (!secret.methods || !Object.hasOwn(headers, secret.inject.header.toLowerCase())) continue
          const overridesMethod = [...url.searchParams.keys()].some(key => /^(?:_?method|httpMethod|x-http-method-override)$/i.test(key))
          if (!secret.methods.includes(method) || overridesMethod) throw new Error('component_http_denied')
        }
        mayHaveActed = true
        const response = await this.deps.fetch(url.href, { method, headers, body, redirect: 'manual', credentials: 'omit', signal, cache: 'no-store', referrerPolicy: 'no-referrer' })
        if (signal.aborted) {
          await response.body?.cancel()
          throw abortError(signal)
        }
        if (!this.granted(binding, url.origin)) {
          await response.body?.cancel()
          throw new Error('component_permission_denied')
        }
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location')
          await response.body?.cancel()
          if (!location || redirects === 5) throw new Error('component_http_denied')
          url = new URL(location, url)
          if (response.status === 303 || [301, 302].includes(response.status) && method === 'POST') {
            method = 'GET'
            body = undefined
          }
          continue
        }
        const chunks: Uint8Array[] = []
        let size = 0
        let truncated = false
        const reader = response.body?.getReader()
        try {
          while (reader) {
            const chunk = await reader.read()
            if (signal.aborted) {
              await reader.cancel()
              throw abortError(signal)
            }
            if (chunk.done) break
            const available = 1048576 - size
            if (chunk.value.byteLength > available) {
              chunks.push(chunk.value.subarray(0, available))
              truncated = true
              await reader.cancel()
              break
            }
            size += chunk.value.byteLength
            chunks.push(chunk.value)
          }
        } finally { reader?.releaseLock() }
        if (signal.aborted) throw abortError(signal)
        if (!this.granted(binding, url.origin) || !stillAllowed()) throw new Error('component_permission_denied')
        const permitted: Record<string, string> = {}
        response.headers.forEach((value, key) => {
          if (responseHeaders.has(key) && value.length <= 4096) permitted[key] = value
        })
        return { status: response.status, headers: permitted, body: Buffer.concat(chunks).toString('utf8'), ...(truncated ? { truncated: true } : {}) }
      }
      throw new Error('component_http_denied')
    }
    let abort: (() => void) | undefined
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(abortError(signal))
          if (signal.aborted) abort()
          else signal.addEventListener('abort', abort, { once: true })
        })
      ])
    } catch (error) {
      const code = signal.aborted ? abortError(signal).message : (error as Error)?.message
      const closed = ['component_permission_denied', 'component_http_denied', 'component_limit_exceeded', 'component_timeout', 'component_cancelled', 'component_credential_unavailable'].includes(code) ? code : 'component_http_failed'
      throw Object.assign(new Error(closed), { mayHaveActed })
    } finally {
      if (abort) signal.removeEventListener('abort', abort)
      if (flight) this.flights.delete(flight)
    }
  }
  request(binding: ComponentBinding, input: HttpInput, signal?: AbortSignal) {
    return this.perform(binding, ComponentHttpInput.parse(input), signal)
  }
  async jira(binding: ComponentBinding, raw: JiraInput, signal?: AbortSignal) {
    const input = ComponentJiraInput.parse(raw)
    const profile = this.deps.credentials?.selected(binding)
    if (!profile || !this.deps.credentials) throw Object.assign(new Error('component_credential_unavailable'), { mayHaveActed: false })
    const origin = profile.origin
    if (!this.granted(binding, origin)) throw Object.assign(new Error('component_permission_denied'), { mayHaveActed: false })
    const authorization = this.deps.credentials.authorization(origin, profile.ref)
    const result = await this.perform(binding, { url: `${origin}/rest/api/3/search`, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(input) }, signal, authorization)
    if (result.truncated || result.status < 200 || result.status >= 300) throw Object.assign(new Error('component_jira_unavailable'), { mayHaveActed: true })
    let value: any
    try { value = JSON.parse(result.body) } catch { throw Object.assign(new Error('component_jira_unavailable'), { mayHaveActed: true }) }
    if (!Array.isArray(value?.issues)) throw Object.assign(new Error('component_jira_unavailable'), { mayHaveActed: true })
    const encoded = authorization.slice(authorization.indexOf(' ') + 1)
    const decoded = authorization.startsWith('Basic ') ? Buffer.from(encoded, 'base64').toString('utf8') : encoded
    const token = authorization.startsWith('Basic ') ? decoded.slice(decoded.indexOf(':') + 1) : decoded
    const text = (item: unknown, max = 512) => {
      if (typeof item !== 'string') return null
      let safe = item
      for (const secret of [authorization, encoded, token]) {
        if (secret) safe = safe.split(secret).join('[redacted]')
      }
      return safe.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max)
    }
    const issues = value.issues.slice(0, input.maxResults).map((issue: any) => {
      const fields: Record<string, unknown> = {}
      for (const field of input.fields) {
        if (field === 'key') continue
        const item = issue?.fields?.[field]
        if (field === 'assignee') fields.assignee = item ? { displayName: text(item.displayName, 256) } : null
        else if (['status', 'priority', 'issuetype'].includes(field)) fields[field] = item ? { name: text(item.name, 128) } : null
        else fields[field] = text(item, field === 'summary' ? 2048 : 64)
      }
      return { key: text(issue?.key, 128), fields }
    })
    return { issues, startAt: input.startAt, maxResults: input.maxResults, total: Number.isSafeInteger(value.total) && value.total >= 0 ? Math.min(value.total, 1000000000) : null }
  }
}
