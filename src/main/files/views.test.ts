import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session, WebContents, WebPreferences } from 'electron'
import { expect, it, vi } from 'vitest'
import { FILE_VIEW_EVENT_PREFIX } from '../../../packages/protocol/file'
import { WebviewAttach } from '../webview-attach'
import { FileViews } from './views'

function profile() {
  return Object.assign(new EventEmitter(), {
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), closeAllConnections: vi.fn(async () => {}),
    protocol: { handle: vi.fn<(name: string, handler: (request: Request) => Promise<Response>) => void>(), isProtocolHandled: vi.fn(() => true), unhandle: vi.fn() },
    webRequest: { onBeforeRequest: vi.fn() }
  })
}
class Guest extends EventEmitter {
  id = Math.random()
  destroyed = false
  mainFrame = { url: 'about:blank', executeJavaScript: vi.fn(async (_js: string) => {}) }
  loadURL = vi.fn(async (url: string) => { this.mainFrame.url = url })
  setWindowOpenHandler = vi.fn()
  setWebRTCIPHandlingPolicy = vi.fn()
  isDestroyed() { return this.destroyed }
  close() { this.destroyed = true; this.emit('destroyed') }
  constructor(readonly session: ReturnType<typeof profile>) { super() }
}

it('routes one Portal and two Arquivo tickets and binds requests and viewer messages to a live generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stcore-file-views-'))
  const host = new EventEmitter()
  const gate = new WebviewAttach(host as unknown as WebContents)
  const profiles = new Map<string, ReturnType<typeof profile>>()
  const workspaceId = randomUUID(), a = { workspaceId, nodeId: randomUUID() }, b = { workspaceId, nodeId: randomUUID() }
  const revA = 'a'.repeat(64), revB = 'b'.repeat(64), proposalId = randomUUID()
  const aPath = join(root, 'a.txt'), bPath = join(root, 'b.pdf')
  const bytes = { [revA]: aPath, [revB]: bPath }
  const notify = vi.fn()
  let colors = { accent: '#3ddc84', accent2: '#8affc1', bg: '#060b08' }, themeChanged = () => {}
  const views = new FileViews({
    attach: gate, assetRoot: root,
    session: partition => {
      const session = profile()
      profiles.set(partition, session)
      return session as unknown as Session
    },
    snapshot: (ref, hash, id) => ref.nodeId === a.nodeId && id === proposalId && hash === revB ? { bytes: 3, format: 'txt' } :
      ref.nodeId === a.nodeId && hash === revA ? { bytes: 3, format: 'txt' } :
      ref.nodeId === b.nodeId && hash === revB ? { bytes: 3, format: 'pdf' } : undefined,
    open: (_ref, hash) => open(bytes[hash], 'r'),
    emit: notify,
    theme: { colors: () => colors, onChange: listener => { themeChanged = listener; return () => {} } }
  })
  const will = (src: string) => {
    const event = { preventDefault: vi.fn() }
    const prefs: WebPreferences = { preload: 'bad', additionalArguments: ['bad'], nodeIntegration: true, sandbox: false, webgl: true }
    const params = { src, preload: 'bad', partition: 'persist:bad', allowpopups: 'true' }
    host.emit('will-attach-webview', event, prefs, params)
    return { event, prefs, params }
  }
  const attach = (src: string, partition: string) => {
    const permitted = will(src)
    expect(permitted.event.preventDefault).not.toHaveBeenCalled()
    expect(permitted.params).toMatchObject({ src: 'about:blank', partition })
    expect(permitted.params).not.toHaveProperty('preload')
    expect(permitted.prefs).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true })
    const guest = new Guest(profiles.get(partition)!)
    host.emit('did-attach-webview', {}, guest)
    guest.emit('dom-ready')
    return guest
  }
  try {
    await Promise.all([writeFile(aPath, 'one'), writeFile(bPath, 'two'), writeFile(join(root, 'index.html'), '<!doctype html>')])
    const portal = vi.fn(), portalPartition = 'persist:portal'
    const portalSession = profile()
    profiles.set(portalPartition, portalSession)
    const portalTicket = gate.reserve('portal', { partition: portalPartition, current: () => true, prepare: () => portalSession as unknown as Session, attached: portal, rejected: vi.fn() })
    const ticketA = views.reserve({ ...a, revision: revA }), ticketB = views.reserve({ ...b, revision: revB })
    expect(ticketA.partition.startsWith('persist:')).toBe(false)
    expect(will(ticketA.src.replace('stcore-file-', 'stcore-portal-')).event.preventDefault).toHaveBeenCalledOnce()
    const guestA = attach(ticketA.src, ticketA.partition)
    const guestPortal = attach(portalTicket.src, portalPartition)
    const guestB = attach(ticketB.src, ticketB.partition)
    expect(portal).toHaveBeenCalledWith(guestPortal)
    expect(guestA.session).not.toBe(guestB.session)
    expect(will(ticketA.src).event.preventDefault).toHaveBeenCalledOnce()
    await expect(views.command({ binding: ticketA.binding, command: { type: 'zoom', scale: 2 } })).rejects.toThrow('file_not_ready')
    const urlA = new URL('../revision', guestA.mainFrame.url).href, urlB = new URL('../revision', guestB.mainFrame.url).href
    const routeA = guestA.session.protocol.handle.mock.calls[0][1], routeB = guestB.session.protocol.handle.mock.calls[0][1]
    const index = await routeA(new Request(guestA.mainFrame.url))
    expect(index.headers.get('content-security-policy')).toContain("connect-src 'self'")
    const responseA = await routeA(new Request(urlA))
    expect(responseA.headers.get('content-type')).toBe('application/octet-stream')
    expect(await responseA.text()).toBe('one')
    expect(await (await routeB(new Request(urlB))).text()).toBe('two')
    expect((await routeA(new Request(urlB))).status).toBe(403)
    expect((await routeA(new Request(urlA.replace(/\/g\d+\//, '/g999/')))).status).toBe(403)
    expect((await routeA(new Request(urlA, { method: 'POST' }))).status).toBe(403)
    const request = guestA.session.webRequest.onBeforeRequest.mock.calls[0][0]
    const policy = vi.fn()
    request({ url: 'https://example.com/leak', webContentsId: guestA.id }, policy)
    expect(policy).toHaveBeenLastCalledWith({ cancel: true })
    request({ url: urlA, webContentsId: guestB.id }, policy)
    expect(policy).toHaveBeenLastCalledWith({ cancel: true })
    request({ url: urlA, webContentsId: 0 }, policy)
    expect(policy).toHaveBeenLastCalledWith({ cancel: false })
    const ready = FILE_VIEW_EVENT_PREFIX + JSON.stringify({ type: 'ready' })
    guestA.emit('console-message', { frame: { ...guestA.mainFrame }, message: ready })
    guestA.emit('console-message', { frame: guestA.mainFrame, message: FILE_VIEW_EVENT_PREFIX + '{"type":"unknown"}' })
    expect(notify).not.toHaveBeenCalled()
    guestA.emit('console-message', { frame: guestA.mainFrame, message: ready })
    expect(notify).toHaveBeenCalledWith({ binding: ticketA.binding, event: { type: 'ready' } })
    await views.command({ binding: ticketA.binding, command: { type: 'search', query: 'a"\\\n' } })
    expect(guestA.mainFrame.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify({ type: 'search', query: 'a"\\\n' })))
    // F1b: the theme is in the page's query from the start, and a change reaches only the ready previews.
    expect(new URL(guestA.mainFrame.url).searchParams.get('accent')).toBe('#3ddc84')
    expect(new URL(guestB.mainFrame.url).searchParams.get('bg')).toBe('#060b08')
    colors = { accent: '#ff3e9d', accent2: '#38e1ff', bg: '#0b0914' }
    themeChanged()
    await Promise.resolve()
    expect(guestA.mainFrame.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining(JSON.stringify({ type: 'theme', ...colors })))
    expect(guestB.mainFrame.executeJavaScript).not.toHaveBeenCalled()
    // B loaded with the old colors in its URL: on ready it gets the current theme.
    guestB.emit('console-message', { frame: guestB.mainFrame, message: ready })
    await Promise.resolve()
    expect(guestB.mainFrame.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify({ type: 'theme', ...colors })))
    colors = { accent: 'red;x', accent2: '#38e1ff', bg: '#0b0914' }
    const calls = guestA.mainFrame.executeJavaScript.mock.calls.length
    themeChanged()
    expect(guestA.mainFrame.executeJavaScript.mock.calls.length).toBe(calls)
    views.release(ticketA.binding)
    expect(guestA.destroyed).toBe(true)
    expect(guestB.destroyed).toBe(false)
    expect(guestPortal.destroyed).toBe(false)
    expect((await routeA(new Request(urlA))).status).toBe(403)
    await expect(views.command({ binding: ticketA.binding, command: { type: 'zoom', scale: 2 } })).rejects.toThrow('file_stale_view')
    expect(await (await routeB(new Request(urlB))).text()).toBe('two')
    const ticketProposal = views.reserve({ ...a, revision: revB, proposalId })
    const proposalGuest = attach(ticketProposal.src, ticketProposal.partition)
    const proposalUrl = new URL('../revision', proposalGuest.mainFrame.url)
    const routeProposal = proposalGuest.session.protocol.handle.mock.calls[0][1]
    expect(ticketProposal.binding.proposalId).toBe(proposalId)
    expect(await (await routeProposal(new Request(proposalUrl))).text()).toBe('two')
    views.revoke(a, null)
    expect(proposalGuest.destroyed).toBe(false)
    views.revoke(a, proposalId)
    expect((await routeProposal(new Request(proposalUrl))).status).toBe(403)
    // A preview that went down comes back without the automatic read of the rest of a large workbook.
    expect(new URL(guestB.mainFrame.url).searchParams.get('rest')).toBeNull()
    guestB.emit('render-process-gone')
    const again = views.reserve({ ...b, revision: revB })
    expect(new URL(attach(again.src, again.partition).mainFrame.url).searchParams.get('rest')).toBe('0')
  } finally {
    views.close()
    gate.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
