import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { PortalUrl } from '../../../packages/protocol/portal'

export type PortalNetworkPolicy = { allowPrivate: boolean }
export type ResolveAddresses = (hostname: string) => Promise<string[]>
// Must bind Chromium's actual connection to these addresses (e.g. controlled proxy).
// Optional future strengthening; v1 accepts public DNS with best-effort lookup (Fable decision).
export type PinPortalHost = (workspaceId: string, url: string, addresses: readonly string[]) => Promise<void>
function normalizedAddress(value: string): string {
  const address = value.replace(/^\[|\]$/g, '').toLowerCase()
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(address)
  if (!mapped) return address
  const upper = parseInt(mapped[1], 16)
  const lower = parseInt(mapped[2], 16)
  return `${upper >> 8}.${upper & 255}.${lower >> 8}.${lower & 255}`
}
export function addressAllowed(input: string, policy: PortalNetworkPolicy): boolean {
  const address = normalizedAddress(input)
  if (address === '127.0.0.1' || address === '::1') return true
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number)
    if (a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168) return policy.allowPrivate
    if (a === 0 || a === 127 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19) || a >= 224) return false
    return true
  }
  if (isIP(address) === 6) {
    if (/^f[cd]/.test(address)) return policy.allowPrivate
    return /^[23][a-f0-9]{0,3}:/.test(address)
  }
  return false
}
export function persistedPortalUrl(input: string): string {
  try {
    const url = new URL(input)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    url.username = ''
    url.password = ''
    return url.href.slice(0, 4096)
  } catch {
    return ''
  }
}
export function publicPortalUrl(input: string): string {
  const safe = persistedPortalUrl(input)
  if (!safe) return ''
  const url = new URL(safe)
  const sensitive = /^(token|code|access_token|id_token|refresh_token|key|api_key|apikey|sig|signature|password|passwd|auth|authorization|secret|client_secret)$/i
  const redact = (params: URLSearchParams) => {
    for (const key of [...params.keys()]) {
      if (sensitive.test(key)) params.set(key, '[redacted]')
    }
  }
  redact(url.searchParams)
  if (url.hash.includes('=')) {
    const fragment = new URLSearchParams(url.hash.slice(1))
    redact(fragment)
    url.hash = fragment.toString()
  }
  return url.href.slice(0, 4096)
}
export class PortalNavigation {
  constructor(private policy: (workspaceId: string) => PortalNetworkPolicy, private resolve: ResolveAddresses = async hostname => (await lookup(hostname, { all: true })).map(item => item.address), private pin?: PinPortalHost) {}
  async authorize(workspaceId: string, input: string, resource = false): Promise<string> {
    const value = resource ? input.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:') : input
    const parsed = PortalUrl.safeParse(value)
    if (!parsed.success) throw new Error('portal_navigation_denied')
    const url = new URL(value)
    const hostname = normalizedAddress(url.hostname)
    const policy = this.policy(workspaceId)
    if ((hostname === 'local' || hostname.endsWith('.local')) && !policy.allowPrivate) throw new Error('portal_navigation_denied')
    if (hostname === 'localhost') return input
    let addresses: string[]
    try { addresses = isIP(hostname) ? [hostname] : await this.resolve(hostname) } catch { throw new Error('portal_navigation_denied') }
    if (!addresses.length || addresses.some(address => !addressAllowed(address, policy))) throw new Error('portal_navigation_denied')
    // An untrusted DNS name cannot alias loopback. Explicit localhost/literal loopback remain permitted.
    if (!isIP(hostname) && addresses.some(address => ['127.0.0.1', '::1'].includes(normalizedAddress(address)))) throw new Error('portal_navigation_denied')
    if (!isIP(hostname)) {
      try { await this.pin?.(workspaceId, input, addresses) } catch { throw new Error('portal_navigation_denied') }
    }
    return input
  }
}
