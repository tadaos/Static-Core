import { describe, it, expect, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ComponentManifest } from '../../../packages/protocol/components'
import { listPackages, loadPackage, readContained } from './packages'
import { ComponentBridge, type ComponentPort } from './bridge'
import { componentProtocol, componentScheme } from './protocol'
import { watchComponent } from './watch'
import { ComponentTheme } from './theme'

const manifest = { schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'agents', defaultSize: { width: 300, height: 200 }, requests: {} }
const frame = { frameTreeNodeId: 3, processId: 4, routingId: 5 }
async function setup(theme: () => Record<string, string> = () => ({ '--stcore-color': '#ffffff' })) {
  const directory = await mkdtemp(path.join(tmpdir(), 'component-test-'))
  await mkdir(path.join(directory, 'demo'))
  await writeFile(path.join(directory, 'demo', 'component.json'), JSON.stringify(manifest))
  await writeFile(path.join(directory, 'demo', 'index.html'), '<script type="module" src="/__sdk/v1.js"></script>')
  const pkg = await loadPackage(directory, 'demo')
  const close = vi.fn()
  const port: ComponentPort = { on: vi.fn(), start: vi.fn(), close, postMessage: vi.fn() }
  const transfer = vi.fn()
  const bridge = new ComponentBridge({ channel: () => ({ port1: port, port2: port }), transfer, escape: vi.fn() })
  const reservation = bridge.reserve(randomUUID(), randomUUID(), pkg, 10)
  const handler = componentProtocol(bridge, theme)
  return { directory, pkg, bridge, reservation, handler, close, transfer, cleanup: () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}
describe('component isolation', () => {
  it('serves current theme CSS to existing and newly reserved instances', async () => {
    const theme = new ComponentTheme(), s = await setup(theme.tokens)
    try {
      expect(s.bridge.navigate(10, frame, s.reservation.src)).toBe(true)
      const css = async (instance: string) => (await s.handler(new Request(`stcore-component://${instance}/__sdk/theme.css`))).text()
      expect(await css(s.reservation.binding.instance)).toContain('--stcore-accent:#e6d94c')
      // The app's scrollbar comes after the tokens, on them (it follows a theme change by itself).
      expect(await css(s.reservation.binding.instance)).toMatch(/^:root\{[^}]*\}::-webkit-scrollbar\{width:12px;height:12px\}.*::-webkit-scrollbar-thumb\{background-color:color-mix\(in srgb,var\(--stcore-accent\) 55%,var\(--stcore-bg\)\)/)
      theme.set({ accent: '#ff3e9d', accent2: '#38e1ff', bg: '#0b0914', r: 9, scan: 0.06 })
      expect(await css(s.reservation.binding.instance)).toContain('--stcore-radius:9px')
      const fresh = s.bridge.reserve(randomUUID(), randomUUID(), s.pkg, 10)
      expect(s.bridge.navigate(10, { ...frame, frameTreeNodeId: 30, routingId: 50 }, fresh.src)).toBe(true)
      expect(await css(fresh.binding.instance)).toContain('--stcore-accent:#ff3e9d')
    } finally { s.bridge.close(); await s.cleanup() }
  })
  it('validates strict manifests, origins, dependency and size', () => {
    expect(ComponentManifest.safeParse(manifest).success).toBe(true)
    // The capabilities removed in 2026-12-21 are still accepted (and ignored), so an installed package keeps opening.
    for (const requests of [{ agents: true }, { context: true }, { agents: true, context: true, storage: true }]) expect(ComponentManifest.safeParse({ ...manifest, requests }).success).toBe(true)
    for (const value of [
      { ...manifest, unknown: true },
      { ...manifest, id: '../demo' },
      { ...manifest, requests: { unknown: true } },
      { ...manifest, requests: { http: ['https://example.com/path'] } },
      { ...manifest, defaultSize: { width: 1, height: 200 } }
    ]) expect(ComponentManifest.safeParse(value).success).toBe(false)
  })
  it('serves a single initial document, CSP headers and SDK, never manifests/traversal/siblings', async () => {
    const s = await setup()
    try {
      expect(componentScheme.privileges).not.toHaveProperty('bypassCSP')
      expect((await s.handler(new Request(s.reservation.src))).status).toBe(403)
      expect(s.bridge.navigate(10, frame, s.reservation.src)).toBe(true)
      const response = await s.handler(new Request(s.reservation.src))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-security-policy')).toContain(`script-src stcore-component://${s.reservation.binding.instance}`)
      expect(response.headers.get('access-control-allow-origin')).toBe('null')
      expect((await s.handler(new Request(s.reservation.src))).status).toBe(403)
      const origin = new URL(s.reservation.src).origin
      // Custom schemes have a null WHATWG origin; construct the authority explicitly.
      expect(origin).toBe('null')
      const base = `stcore-component://${s.reservation.binding.instance}`
      for (const suffix of ['/component.json', '/%252e%252e/secret.js', '/.hidden.js', '/x.exe']) {
        expect((await s.handler(new Request(base + suffix))).status).toBe(403)
      }
      expect((await s.handler(new Request(`${base}/__sdk/v1.js`))).status).toBe(200)
      expect((await s.handler(new Request(`${base}/__sdk/theme.css`))).status).toBe(200)
      expect((await s.handler(new Request(`stcore-component://${randomUUID()}/index.html`))).status).toBe(403)
    } finally {
      await s.cleanup()
    }
  })
  it('binds exact frame, rejects echo replay and closes ports on every later navigation', async () => {
    for (const url of ['about:blank', 'about:srcdoc', 'https://example.com', 'stcore-component://reload/index.html']) {
      const s = await setup()
      try {
        s.bridge.navigate(10, frame, s.reservation.src)
        await s.handler(new Request(s.reservation.src))
        const hello = s.bridge.hello(10, s.reservation.binding.instance)
        expect(() => s.bridge.echo(10, { ...frame, routingId: 99 }, hello)).toThrow('component_document_changed')
        s.bridge.echo(10, frame, hello)
        expect(s.transfer).toHaveBeenCalledOnce()
        expect(() => s.bridge.echo(10, frame, hello)).toThrow('component_handshake_failed')
        expect(s.bridge.navigate(10, frame, url)).toBe(false)
        expect(s.close).toHaveBeenCalledOnce()
        expect(s.bridge.get(hello.instance)).toBeUndefined()
      } finally {
        await s.cleanup()
      }
    }
  })
  it('revokes the instance whose bound frame starts another document (about:blank skips will-frame-navigate)', async () => {
    const s = await setup()
    try {
      s.bridge.started(10, frame)
      expect(s.bridge.navigate(10, frame, s.reservation.src)).toBe(true)
      s.bridge.started(10, { ...frame, frameTreeNodeId: 99 })
      s.bridge.started(11, frame)
      expect((await s.handler(new Request(s.reservation.src))).status).toBe(200)
      const css = () => s.handler(new Request(`stcore-component://${s.reservation.binding.instance}/__sdk/theme.css`)).then(response => response.status)
      expect(await css()).toBe(200)
      s.bridge.started(10, frame)
      expect(await css()).not.toBe(200)
      expect(() => s.bridge.hello(10, s.reservation.binding.instance)).toThrow('component_handshake_failed')
    } finally {
      await s.cleanup()
    }
  })
  it('invalidates handshake on reload before echo and replaces reservations', async () => {
    const s = await setup()
    try {
      s.bridge.navigate(10, frame, s.reservation.src)
      await s.handler(new Request(s.reservation.src))
      const hello = s.bridge.hello(10, s.reservation.binding.instance)
      expect(s.bridge.navigate(10, frame, s.reservation.src)).toBe(false)
      expect(() => s.bridge.echo(10, frame, hello)).toThrow()
      const next = s.bridge.reserve(s.reservation.binding.workspaceId, s.reservation.binding.nodeId, s.pkg, 10)
      expect(next.binding.generation).toBe(2)
    } finally {
      await s.cleanup()
    }
  })
  it('rejects symlinks and bounds file reads', async () => {
    const s = await setup()
    try {
      await mkdir(path.join(s.directory, 'outside'))
      await writeFile(path.join(s.directory, 'outside', 'secret.js'), 'secret')
      await symlink(path.join(s.directory, 'outside'), path.join(s.pkg.root, 'link'), 'junction')
      await expect(readContained(s.pkg.root, 'link/secret.js')).rejects.toThrow('component_forbidden')
      await writeFile(path.join(s.pkg.root, 'big.js'), Buffer.alloc(2 * 1024 * 1024 + 1))
      await expect(readContained(s.pkg.root, 'big.js')).rejects.toThrow('component_limit_exceeded')
    } finally {
      await s.cleanup()
    }
  })
  it('rejects duplicate packages and never rewrites invalid manifests', async () => {
    const s = await setup()
    try {
      const result = await listPackages([s.directory, s.directory])
      expect(result.packages).toEqual([])
      expect(result.rejected).toEqual(['demo'])
      await writeFile(path.join(s.pkg.root, 'component.json'), '{broken')
      expect((await listPackages([s.directory])).rejected).toEqual(['demo'])
    } finally {
      await s.cleanup()
    }
  })
  it('consumes the initial token before filesystem awaits and rejects expired handshakes', async () => {
    const s = await setup()
    try {
      s.bridge.navigate(10, frame, s.reservation.src)
      const responses = await Promise.all([s.handler(new Request(s.reservation.src)), s.handler(new Request(s.reservation.src))])
      expect(responses.map(response => response.status).sort()).toEqual([200, 403])
      s.bridge.get(s.reservation.binding.instance)!.expires = 0
      expect(() => s.bridge.hello(10, s.reservation.binding.instance)).toThrow('component_handshake_failed')
    } finally {
      await s.cleanup()
    }
  })
  it('watches changes, immediately invalidates and debounces manifest notification', async () => {
    const s = await setup()
    const changed = vi.fn()
    const invalidate = vi.fn()
    const stop = watchComponent(s.pkg.root, { workspaceId: s.reservation.binding.workspaceId, nodeId: s.reservation.binding.nodeId }, changed, invalidate, 20)
    try {
      await writeFile(path.join(s.pkg.root, 'component.json'), '{}')
      await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 2000 })
      expect(invalidate).toHaveBeenCalled()
      expect(changed.mock.calls.at(-1)?.[0].reason).toBe('manifest')
    } finally {
      stop()
      await s.cleanup()
    }
  })
})
