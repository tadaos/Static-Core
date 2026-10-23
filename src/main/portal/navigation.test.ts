import { expect, it } from 'vitest'
import { PortalNavigation, addressAllowed, persistedPortalUrl, publicPortalUrl } from './navigation'

it('allows only the specified loopback addresses by default, and public destinations', async () => {
  const navigation = new PortalNavigation(() => ({ allowPrivate: false }), async () => ['93.184.216.34'], async () => {})
  for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://[::1]/', 'https://example.org/', 'http://0x7f000001/']) {
    await expect(navigation.authorize('ws', url)).resolves.toBe(url)
  }
  await expect(navigation.authorize('ws', 'ws://localhost:3000/socket', true)).resolves.toBe('ws://localhost:3000/socket')
})
it('denies private DNS, mixed DNS, .local, unsafe schemes, credentials and metadata', async () => {
  const navigation = new PortalNavigation(() => ({ allowPrivate: false }), async () => ['93.184.216.34', '10.0.0.1'])
  for (const url of ['http://example.org/', 'http://10.1.2.3/', 'http://172.16.0.2/', 'http://192.168.0.1/', 'http://device.local/', 'http://[::ffff:a00:1]/', 'http://169.254.169.254/', 'file:///a', 'javascript:alert(1)', 'http://user:pass@example.org', 'http://localhost/\n']) {
    await expect(navigation.authorize('ws', url)).rejects.toThrow('portal_navigation_denied')
  }
  expect(addressAllowed('::', { allowPrivate: true })).toBe(false)
  expect(addressAllowed('127.0.0.2', { allowPrivate: true })).toBe(false)
})
it('private policy is workspace scoped, DNS errors fail closed, and exposed URLs omit secrets', async () => {
  const navigation = new PortalNavigation(workspaceId => ({ allowPrivate: workspaceId === 'allowed' }), async () => ['192.168.2.3'], async () => {})
  await expect(navigation.authorize('allowed', 'http://printer.local/')).resolves.toBe('http://printer.local/')
  await expect(navigation.authorize('other', 'http://printer.local/')).rejects.toThrow('portal_navigation_denied')
  const broken = new PortalNavigation(() => ({ allowPrivate: true }), async () => { throw new Error('private internal DNS detail') })
  await expect(broken.authorize('ws', 'https://example.org')).rejects.toThrow(/^portal_navigation_denied$/)
  expect(persistedPortalUrl('https://user:pass@example.org/path?token=secret#section')).toBe('https://example.org/path?token=secret#section')
  expect(publicPortalUrl('https://user:pass@example.org/path?page=2&token=secret#section')).toBe('https://example.org/path?page=2&token=%5Bredacted%5D#section')
  expect(publicPortalUrl('https://example.org/#access_token=secret')).not.toContain('secret')
  const unpinned = new PortalNavigation(() => ({ allowPrivate: false }), async () => ['93.184.216.34'])
  await expect(unpinned.authorize('ws', 'https://example.org')).resolves.toBe('https://example.org')
  const loopbackAlias = new PortalNavigation(() => ({ allowPrivate: true }), async () => ['93.184.216.34', '127.0.0.1'])
  await expect(loopbackAlias.authorize('ws', 'https://example.org')).rejects.toThrow('portal_navigation_denied')
})
