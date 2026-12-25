import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session, WebContents, WebPreferences } from 'electron'
import { expect, it, vi } from 'vitest'
import { PortalViews, downloadName } from './views'
import { PortalNavigation } from './navigation'
import type { PortalBinding } from '../../../packages/protocol/portal'

class Guest extends EventEmitter {
  id = 42
  destroyed = false
  session: Session
  loadURL = vi.fn(async (_url: string) => {})
  setBackgroundThrottling = vi.fn()
  setWebRTCIPHandlingPolicy = vi.fn()
  setWindowOpenHandler = vi.fn()
  closeDevTools = vi.fn()
  navigationHistory = { canGoBack: vi.fn(() => true), canGoForward: vi.fn(() => false), goBack: vi.fn(), goForward: vi.fn() }
  stop = vi.fn()
  reload = vi.fn()
  constructor(session: Session) {
    super()
    this.session = session
  }
  isDestroyed() { return this.destroyed }
  close() {
    this.destroyed = true
    this.emit('destroyed')
  }
}
function setup(downloads?: string) {
  const embedder = Object.assign(new EventEmitter(), { id: 1, focus: vi.fn() })
  const session = Object.assign(new EventEmitter(), { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() } })
  const sessionForPartition = vi.fn(() => session as unknown as Session)
  const deactivate = vi.fn()
  const persistUrl = vi.fn()
  let time = 0
  const views = new PortalViews({ embedder: embedder as unknown as WebContents, ownsNode: () => true, sessionForPartition, navigation: new PortalNavigation(() => ({ allowPrivate: false }), async () => ['93.184.216.34'], async () => {}), deactivate, persistUrl, now: () => time, ...(downloads ? { downloadDir: (node: { portalId: string }) => join(downloads, node.portalId) } : {}) })
  const node = { workspaceId: randomUUID(), portalId: randomUUID() }
  const attach = (ticket = views.create(node), preferences: WebPreferences = {}) => {
    const event = { preventDefault: vi.fn() }
    const params = { src: ticket.src, partition: 'persist:attacker', allowpopups: 'true', preload: 'file:///bad' }
    embedder.emit('will-attach-webview', event, preferences, params)
    const guest = new Guest(session as unknown as Session)
    if (!event.preventDefault.mock.calls.length) embedder.emit('did-attach-webview', {}, guest)
    return { ticket, event, preferences, params, guest }
  }
  const binding = () => views.lifecycle.snapshot(node).binding
  return { views, node, attach, embedder, session, sessionForPartition, deactivate, persistUrl, binding, advance: () => { time += 30001 } }
}
it('hardens attach from main-owned token, consumes replay and never focuses on load', () => {
  const h = setup()
  const attached = h.attach(undefined, { preload: 'file:///bad', nodeIntegration: true, sandbox: false, additionalArguments: ['--unsafe'] })
  expect(attached.event.preventDefault).not.toHaveBeenCalled()
  expect(attached.preferences).toMatchObject({ partition: `persist:ws-${h.node.workspaceId}`, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, sandbox: true, contextIsolation: true, webSecurity: true, devTools: false })
  expect(attached.preferences.preload).toBeUndefined()
  expect(attached.preferences.additionalArguments).toBeUndefined()
  expect(attached.params.allowpopups).toBeUndefined()
  expect(attached.params.src).toBe('about:blank')
  expect(h.sessionForPartition).toHaveBeenCalledWith(`persist:ws-${h.node.workspaceId}`)
  expect(attached.guest.setBackgroundThrottling).toHaveBeenCalledWith(false)
  expect(h.embedder.focus).not.toHaveBeenCalled()
  expect(h.views.lifecycle.snapshot(h.node).attached).toBe(true)
  expect(h.attach(attached.ticket).event.preventDefault).toHaveBeenCalledOnce()
  expect(attached.guest.destroyed).toBe(false)
  h.views.close()
})
it('initial URL waits for blank attachment and background focus is returned to the renderer', async () => {
  const h = setup()
  const ticket = h.views.create(h.node, 'http://localhost:3000/')
  const { guest } = h.attach(ticket)
  expect(guest.loadURL).not.toHaveBeenCalled()
  guest.emit('dom-ready')
  await new Promise(resolve => setImmediate(resolve))
  expect(guest.loadURL).toHaveBeenCalledWith('http://localhost:3000/')
  expect(h.embedder.focus).not.toHaveBeenCalled()
  guest.emit('focus')
  expect(h.embedder.focus).toHaveBeenCalledOnce()
  guest.emit('did-navigate', {}, 'http://localhost:3000/')
  guest.emit('did-start-navigation', {}, 'about:blank', false, true)
  expect(h.binding().generation).toBeGreaterThan(ticket.binding.generation + 1)
  h.views.close()
})
it('refuses stale binding after asynchronous authorization and enforces subresource policy', async () => {
  const h = setup()
  const { guest } = h.attach()
  const pending = h.views.navigate({ ...h.node, url: 'https://example.org/' })
  h.views.targetChanged(h.binding())
  await expect(pending).rejects.toThrow('portal_generation_changed')
  expect(guest.loadURL).not.toHaveBeenCalled()
  const request = h.session.webRequest.onBeforeRequest.mock.calls[0][0]
  const allowed = vi.fn()
  request({ webContentsId: guest.id, url: 'http://localhost:3000/script.js' }, allowed)
  await new Promise(resolve => setImmediate(resolve))
  expect(allowed).toHaveBeenCalledWith({ cancel: false })
  const unknown = vi.fn()
  request({ webContentsId: 999, url: 'http://localhost:3000/script.js' }, unknown)
  expect(unknown).toHaveBeenCalledWith({ cancel: true })
  h.views.history({ ...h.node, action: 'back' })
  h.views.history({ ...h.node, action: 'stop' })
  expect(guest.navigationHistory.goBack).toHaveBeenCalledOnce()
  expect(guest.stop).toHaveBeenCalledOnce()
  h.views.close()
})
it('rejects missing/expired tokens, concurrent unpaired attach and unexpected guests', () => {
  const h = setup()
  const ticket = h.views.create(h.node)
  h.advance()
  expect(h.attach(ticket).event.preventDefault).toHaveBeenCalledOnce()
  const pending = h.views.create(h.node)
  const event = { preventDefault: vi.fn() }
  h.embedder.emit('will-attach-webview', event, {}, { src: pending.src })
  const other = h.views.create({ ...h.node, portalId: randomUUID() })
  expect(h.attach(other).event.preventDefault).toHaveBeenCalledOnce()
  const guest = new Guest(h.session as unknown as Session)
  h.embedder.emit('did-attach-webview', {}, guest)
  const unexpected = new Guest(h.session as unknown as Session)
  h.embedder.emit('did-attach-webview', {}, unexpected)
  expect(unexpected.destroyed).toBe(true)
  expect(guest.destroyed).toBe(false)
  h.views.close()
})
it('invalidates before cross-origin load, persists sanitized URL, and guards generation and redirects', async () => {
  const h = setup()
  const { guest } = h.attach()
  const first = h.binding()
  const invalidated: PortalBinding[] = []
  h.views.lifecycle.onInvalidate(binding => invalidated.push(binding))
  await h.views.navigate({ ...h.node, url: 'https://example.org/page?token=secret#secret' })
  expect(invalidated).toEqual([first])
  expect(() => h.views.guest(first)).toThrow('portal_generation_changed')
  guest.emit('did-navigate', {}, 'https://example.org/page?token=secret#secret', 200)
  expect(h.persistUrl).toHaveBeenLastCalledWith(h.binding(), 'https://example.org/page?token=secret#secret')
  const current = h.binding()
  await h.views.navigate({ ...h.node, url: 'https://example.org/other' })
  expect(h.binding()).toEqual(current)
  await expect(h.views.navigate({ ...h.node, url: 'http://10.0.0.1/' })).rejects.toThrow('portal_navigation_denied')
  expect(h.binding()).toEqual(current)
  const event = { preventDefault: vi.fn() }
  guest.emit('will-redirect', event, 'https://other.example/', false, false)
  expect(event.preventDefault).not.toHaveBeenCalled()
  guest.emit('will-redirect', event, 'http://192.168.0.1/', false, true)
  expect(event.preventDefault).not.toHaveBeenCalled()
  await new Promise(resolve => setImmediate(resolve))
  expect(guest.loadURL).toHaveBeenCalledTimes(2)
  h.views.close()
})
it('replaces an unused token immediately and never replays POST/307/308 through loadURL', async () => {
  const h = setup()
  const old = h.views.create(h.node)
  const next = h.views.create(h.node)
  expect(next.binding.instance).not.toBe(old.binding.instance)
  expect(h.attach(old).event.preventDefault).toHaveBeenCalledOnce()
  const { guest } = h.attach(next)
  const event = { preventDefault: vi.fn() }
  guest.emit('will-navigate', event, 'https://example.org/login')
  guest.emit('will-redirect', event, 'https://other.example/login', false, true, 1, 1)
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(guest.loadURL).not.toHaveBeenCalled()
  const before = h.binding()
  guest.emit('did-start-navigation', {}, 'https://other.example/login', false, true)
  expect(h.binding().generation).toBeGreaterThan(before.generation)
  const request = h.session.webRequest.onBeforeRequest.mock.calls[0][0]
  const denied = vi.fn()
  request({ webContentsId: guest.id, resourceType: 'mainFrame', method: 'POST', url: 'http://10.0.0.1/' }, denied)
  await new Promise(resolve => setImmediate(resolve))
  expect(denied).toHaveBeenCalledWith({ cancel: true })
  h.views.close()
})
it('permission checks stay silent and aborted loads do not publish transport errors', async () => {
  const h = setup()
  const { guest } = h.attach()
  h.session.setPermissionCheckHandler.mock.calls[0][0](guest)
  expect(h.views.lifecycle.snapshot(h.node).error).toBeNull()
  guest.loadURL.mockRejectedValueOnce(Object.assign(new Error('aborted'), { errno: -3 }))
  await expect(h.views.navigate({ ...h.node, url: 'http://localhost/' })).resolves.toBeUndefined()
  expect(h.views.lifecycle.snapshot(h.node).error).toBeNull()
  guest.loadURL.mockRejectedValueOnce(Object.assign(new Error('aborted'), { code: 'ERR_ABORTED' }))
  await expect(h.views.navigate({ ...h.node, url: 'http://localhost/' }, { domReady: true })).rejects.toThrow('portal_cancelled')
  expect(guest.listenerCount('dom-ready')).toBe(0)
  expect(h.views.lifecycle.snapshot(h.node).error).toBeNull()
  h.views.close()
})
it('denies popups, downloads, permissions and unsafe requests, detaches listeners on close', async () => {
  const h = setup()
  const { guest } = h.attach()
  expect(guest.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
  const download = { preventDefault: vi.fn() }
  h.session.emit('will-download', download)
  expect(download.preventDefault).toHaveBeenCalledOnce()
  expect(h.session.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false)
  const permission = vi.fn()
  h.session.setPermissionRequestHandler.mock.calls[0][0](guest, 'camera', permission)
  expect(permission).toHaveBeenCalledWith(false)
  const request = h.session.webRequest.onBeforeRequest.mock.calls[0][0]
  const callback = vi.fn()
  request({ webContentsId: guest.id, url: 'http://169.254.169.254/' }, callback)
  await new Promise(resolve => setImmediate(resolve))
  expect(callback).toHaveBeenCalledWith({ cancel: true })
  guest.emit('devtools-opened')
  expect(guest.closeDevTools).toHaveBeenCalledOnce()
  h.views.close()
  h.views.close()
  expect(guest.destroyed).toBe(true)
  expect(h.embedder.listenerCount('will-attach-webview')).toBe(0)
  const deniedAfterClose = vi.fn()
  h.session.webRequest.onBeforeRequest.mock.calls.at(-1)![0]({}, deniedAfterClose)
  expect(deniedAfterClose).toHaveBeenCalledWith({ cancel: true })
})
it('saves a Portal download to its card folder without a dialog, under a plain new name, and lists it (D51c)', () => {
  const root = mkdtempSync(join(tmpdir(), 'portal-downloads-'))
  try {
    const h = setup(root)
    const { guest } = h.attach()
    const item = (filename: string, total = 7) => Object.assign(new EventEmitter(), {
      getFilename: () => filename, getTotalBytes: () => total, getReceivedBytes: vi.fn(() => 0), setSavePath: vi.fn(), cancel: vi.fn()
    })
    const first = item('relatório 1.csv'), second = item('relatório 1.csv'), hostile = item('..\\..\\metas:"x"?.csv'), big = item('big.bin', 512 * 1024 * 1024), stranger = item('a.csv')
    const events = [first, second, hostile, big].map(download => ({ download, event: { preventDefault: vi.fn() } }))
    for (const { download, event } of events) h.session.emit('will-download', event, download, guest)
    const folder = join(root, h.node.portalId)
    expect(first.setSavePath).toHaveBeenCalledWith(join(folder, 'relatório 1.csv'))
    expect(second.setSavePath).toHaveBeenCalledWith(join(folder, 'relatório 1 (1).csv'))
    expect(hostile.setSavePath).toHaveBeenCalledWith(join(folder, 'metas__x__.csv'))
    expect(events.map(({ event }) => event.preventDefault.mock.calls.length)).toEqual([0, 0, 0, 1])
    expect(big.setSavePath).not.toHaveBeenCalled()
    const foreign = { preventDefault: vi.fn() }
    h.session.emit('will-download', foreign, stranger, Object.assign(new Guest(h.session as unknown as Session), { id: 43 }))
    expect(foreign.preventDefault).toHaveBeenCalledOnce()
    expect(readdirSync(folder).sort()).toEqual(['metas__x__.csv', 'relatório 1 (1).csv', 'relatório 1.csv'])
    first.getReceivedBytes.mockReturnValue(7)
    first.emit('done', {}, 'completed')
    second.emit('done', {}, 'cancelled')
    expect(h.views.downloads(h.node)).toEqual([
      { name: 'relatório 1.csv', path: join(folder, 'relatório 1.csv'), bytes: 7, state: 'completed' },
      { name: 'relatório 1 (1).csv', path: join(folder, 'relatório 1 (1).csv'), bytes: 0, state: 'cancelled' },
      { name: 'metas__x__.csv', path: join(folder, 'metas__x__.csv'), bytes: 0, state: 'progressing' }
    ])
    expect(['CON.txt', '...', '', 'a\u0007b. '].map(downloadName)).toEqual(['_CON.txt', 'download', 'download', 'a_b'])
    h.views.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
it('gives a site no client certificate and keeps WebRTC off direct UDP', () => {
  const h = setup(), { guest } = h.attach(), event = { preventDefault: vi.fn() }, callback = vi.fn()
  guest.emit('select-client-certificate', event, 'https://example.org/', [{ subjectName: 'Pessoa' }], callback)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(callback).toHaveBeenCalledExactlyOnceWith()
  expect(guest.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
  h.views.close()
})
it('caps a Portal downloads at once and in total, ends them with the Portal, and removes the folder with the card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'portal-downloads-')), MB = 1024 * 1024
  try {
    const h = setup(root), folder = join(root, h.node.portalId)
    let { guest } = h.attach()
    const start = (total: number) => {
      const item = Object.assign(new EventEmitter(), { getFilename: () => 'a.bin', getTotalBytes: () => total, getReceivedBytes: vi.fn(() => 0), setSavePath: vi.fn(), cancel: vi.fn(() => { item.emit('done', {}, 'cancelled') }) })
      const event = { preventDefault: vi.fn() }
      h.session.emit('will-download', event, item, guest)
      return { item, denied: event.preventDefault.mock.calls.length > 0 }
    }
    const [first, second, third] = [start(1), start(1), start(0)]
    expect(start(1).denied).toBe(true)
    first.item.emit('done', {}, 'completed')
    // An interrupted one is not resumed by anybody: it gives its place up.
    second.item.emit('updated', {}, 'interrupted')
    expect(second.item.cancel).toHaveBeenCalledOnce()
    // The folder already holds 900 MiB (sparse), from before a restart.
    const old = openSync(join(folder, 'old.bin'), 'w')
    ftruncateSync(old, 900 * MB)
    closeSync(old)
    expect(start(200 * MB).denied).toBe(true)
    const fits = start(100 * MB)
    expect(fits.denied).toBe(false)
    // One that announced no size is stopped as it passes what is left.
    fits.item.getReceivedBytes.mockReturnValue(100 * MB)
    fits.item.emit('updated', {}, 'progressing')
    expect(fits.item.cancel).not.toHaveBeenCalled()
    third.item.getReceivedBytes.mockReturnValue(30 * MB)
    third.item.emit('updated', {}, 'progressing')
    expect(third.item.cancel).toHaveBeenCalledOnce()
    h.views.destroy(h.binding())
    expect(fits.item.cancel).toHaveBeenCalledOnce()
    expect(existsSync(folder)).toBe(true)
    guest = h.attach().guest
    const last = start(1)
    expect(last.denied).toBe(false)
    await h.views.removeDownloads(h.node)
    expect(last.item.cancel).toHaveBeenCalledOnce()
    expect(existsSync(folder)).toBe(false)
    expect(h.views.downloads(h.node)).toEqual([])
    h.views.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
it('last bounds revision wins, deactivation returns focus, and Escape belongs to activation', () => {
  const h = setup()
  const { guest } = h.attach()
  const bounds = { binding: h.binding(), revision: 1, rect: { x: 1, y: 2, width: 300, height: 200 }, clip: { x: 0, y: 0, width: 500, height: 500 }, visible: true, active: true }
  expect(h.views.updateBounds(bounds)).toBe(true)
  expect(h.views.updateBounds({ ...bounds, revision: 0, active: false })).toBe(false)
  expect(h.embedder.focus).not.toHaveBeenCalled()
  const event = { preventDefault: vi.fn() }
  guest.emit('before-input-event', event, { key: 'Escape', type: 'keyDown' })
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(h.embedder.focus).toHaveBeenCalledOnce()
  expect(h.deactivate).toHaveBeenCalledWith(h.binding())
  const old = h.binding()
  h.views.targetChanged(old)
  expect(() => h.views.updateBounds(bounds)).toThrow('portal_generation_changed')
  guest.emit('render-process-gone')
  expect(h.views.lifecycle.snapshot(h.node).destroyed).toBe(true)
  h.views.close()
})
it('cleans a wrong-session guest, cancels superseded navigation and preserves other workspace ownership', async () => {
  const h = setup()
  const ticket = h.views.create(h.node)
  h.embedder.emit('will-attach-webview', { preventDefault() {} }, {}, { src: ticket.src })
  const wrong = new Guest({} as Session)
  h.embedder.emit('did-attach-webview', {}, wrong)
  expect(wrong.destroyed).toBe(true)
  expect(h.views.lifecycle.snapshot(h.node).destroyed).toBe(true)
  const { guest } = h.attach()
  const old = h.views.navigate({ ...h.node, url: 'https://example.org/old' })
  const next = h.views.navigate({ ...h.node, url: 'http://localhost:3000/new' })
  await expect(old).rejects.toThrow('portal_cancelled')
  await next
  expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith('http://localhost:3000/new')
  const anotherWorkspace = h.views.create({ workspaceId: randomUUID(), portalId: randomUUID() })
  // Misconfigured dependency returning the same Session for different partitions fails closed.
  expect(h.attach(anotherWorkspace).event.preventDefault).toHaveBeenCalledOnce()
  expect(guest.destroyed).toBe(false)
  h.views.close()
})
it('broker navigation finishes at DOM readiness and preserves a cancellation code', async () => {
  const h = setup()
  const { guest } = h.attach()
  const owner = {}
  let contextOwner: object | undefined
  h.views.lifecycle.onInvalidate((_binding, context) => { contextOwner = context.owner })
  let finished = false
  const pending = h.views.navigate({ ...h.node, url: 'http://localhost:3000/' }, { owner, domReady: true }).then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  expect(finished).toBe(false)
  expect(contextOwner).toBe(owner)
  guest.emit('dom-ready')
  await pending
  expect(finished).toBe(true)
  const controller = new AbortController()
  const cancelled = h.views.navigate({ ...h.node, url: 'http://localhost:3000/other' }, { domReady: true, signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await expect(cancelled).rejects.toThrow('portal_cancelled')
  expect(guest.stop).toHaveBeenCalledOnce()
  h.views.close()
})
it('a navigation that changes only the hash finishes in the same document, with no dom-ready (D48)', async () => {
  const h = setup()
  const { guest } = h.attach()
  let finished = false
  const pending = h.views.navigate({ ...h.node, url: 'http://localhost:3000/#/orcamentos' }, { domReady: true }).then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  guest.emit('did-navigate-in-page', {}, 'http://localhost:3000/#/x', false)
  await new Promise(resolve => setImmediate(resolve))
  expect(finished).toBe(false)
  guest.emit('did-navigate-in-page', {}, 'http://localhost:3000/#/orcamentos', true)
  await pending
  expect(guest.listenerCount('dom-ready')).toBe(0)
  h.views.close()
})
it('knows whether the person typed in the page since its document loaded', () => {
  const h = setup(), { guest } = h.attach()
  const key = (key: string) => guest.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key, control: false, shift: false })
  key('a')
  expect(h.views.typed(h.node)).toBe(false)
  h.views.updateBounds({ binding: h.binding(), revision: 1, rect: { x: 0, y: 0, width: 10, height: 10 }, clip: { x: 0, y: 0, width: 10, height: 10 }, visible: true, active: true })
  key('Tab')
  expect(h.views.typed(h.node)).toBe(false)
  key('a')
  expect(h.views.typed(h.node)).toBe(true)
  guest.emit('did-navigate', {}, 'http://localhost:3000/')
  expect(h.views.typed(h.node)).toBe(false)
  h.views.close()
})
