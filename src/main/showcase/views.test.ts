import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session, WebContents, WebPreferences } from 'electron'
import type { ShowcaseItem, ShowcaseKind } from '../../../packages/protocol/showcase'
import { WebviewAttach } from '../webview-attach'
import { ShowcaseViews, byteRange } from './views'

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
  url = ''
  loadURL = vi.fn(async (url: string) => { this.url = url; this.emit('did-navigate', {}, url, 200) })
  reloadIgnoringCache = vi.fn()
  setWindowOpenHandler = vi.fn()
  setWebRTCIPHandlingPolicy = vi.fn()
  isDestroyed() { return this.destroyed }
  close() { this.destroyed = true; this.emit('destroyed') }
  constructor(readonly session: ReturnType<typeof profile>) { super() }
}
let folder: string, host: EventEmitter, gate: WebviewAttach, views: ShowcaseViews
const card = { workspaceId: randomUUID(), nodeId: randomUUID() }, emit = vi.fn()
const items = new Map<string, ShowcaseItem>(), profiles = new Map<string, ReturnType<typeof profile>>()
const add = (name: string, kind: ShowcaseKind, content = name) => { const item = { id: randomUUID(), title: name, kind, path: join(folder, name) }; writeFileSync(item.path, content); items.set(item.id, item); return { ...card, itemId: item.id } }
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'stcore-showcase-views-')))
  host = new EventEmitter(); gate = new WebviewAttach(host as unknown as WebContents)
  items.clear(); profiles.clear(); emit.mockClear()
  views = new ShowcaseViews({ attach: gate, emit, item: ref => items.get(ref.itemId), session: partition => { const session = profile(); profiles.set(partition, session); return session as unknown as Session } })
})
afterEach(() => { views.close(); gate.close(); rmSync(folder, { recursive: true, force: true, maxRetries: 3 }) })

async function open(ref: { workspaceId: string; nodeId: string; itemId: string }) {
  const reservation = await views.reserve(ref), prefs: WebPreferences = { preload: 'bad', nodeIntegration: true, webgl: true, enableBlinkFeatures: 'x' }, params: Record<string, string> = { src: reservation.src, partition: 'persist:bad', allowpopups: 'true' }
  const event = { preventDefault: vi.fn() }
  host.emit('will-attach-webview', event, prefs, params)
  expect(event.preventDefault).not.toHaveBeenCalled()
  const session = profiles.get(reservation.partition)!, guest = new Guest(session)
  host.emit('did-attach-webview', {}, guest)
  guest.emit('dom-ready')
  const route = session.protocol.handle.mock.calls[0][1], filter = session.webRequest.onBeforeRequest.mock.calls[0][0]
  const allowed = (url: string, resourceType = 'script', webContentsId = guest.id) => { const answer = vi.fn(); filter({ url, resourceType, webContentsId }, answer); return !answer.mock.calls[0][0].cancel }
  return { ...reservation, prefs, params, guest, allowed, get: (url: string, init?: RequestInit) => route(new Request(url, init)) }
}

it('opens an html item isolated: its folder and the web, never away from itself', async () => {
  mkdirSync(join(folder, '.git')); writeFileSync(join(folder, '.git', 'x.json'), '{}')
  const view = await open(add('minha página.html', 'html', '<p>oi'))
  writeFileSync(join(folder, 'estilo.css'), 'p{}'); writeFileSync(join(folder, 'chave.pem'), 'x')
  expect(view.src).toMatch(/^about:blank#stcore-showcase-[a-f0-9]{64}$/)
  expect(view.partition).toBe('stcore-showcase-' + view.binding.viewId)
  expect(view.params).toEqual({ src: 'about:blank', partition: view.partition })
  expect(view.prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webgl: true, plugins: false, devTools: false, disableDialogs: true })
  expect(view.prefs).not.toHaveProperty('preload'); expect(view.prefs).not.toHaveProperty('enableBlinkFeatures')
  expect(emit).toHaveBeenCalledExactlyOnceWith({ binding: view.binding, event: { type: 'ready' } })
  const { url } = view.guest, sibling = (name: string) => new URL(name, url).href
  expect(url).toMatch(new RegExp(`^stcore-show://v-${view.binding.viewId}/g${view.binding.generation}/i/${view.binding.itemId}/`))
  const page = await view.get(url + '?a=1#b')
  expect(await page.text()).toBe('<p>oi'); expect(page.headers.get('content-type')).toContain('text/html'); expect(page.headers.get('content-security-policy')).toBeNull()
  expect(await (await view.get(sibling('estilo.css'))).text()).toBe('p{}')
  for (const name of ['chave.pem', '.git/x.json', 'nada.css', '..%2F..%2Fx.css']) expect((await view.get(sibling(name))).status, name).toBe(404)
  expect((await view.get(url, { method: 'POST' })).status).toBe(403)
  for (const other of [url.replace(/\/g\d+\//, '/g999/'), url.replace(view.binding.itemId, randomUUID())]) expect((await view.get(other)).status).toBe(403)
  // Requests: the web for what the page loads and frames; the main frame only its own pages.
  for (const web of ['https://cdn.example/a.js', 'http://localhost:3000/', 'wss://x.example/']) { expect(view.allowed(web)).toBe(true); expect(view.allowed(web, 'mainFrame')).toBe(false) }
  expect(view.allowed('https://video.example/', 'subFrame')).toBe(true)
  expect(view.allowed(sibling('outra.html'), 'mainFrame')).toBe(true); expect(view.allowed('about:blank', 'mainFrame')).toBe(true)
  for (const bad of ['file:///C:/x.json', 'stcore-file://v/x', 'stcore-show://v-outra/g1/i/x', 'about:settings', 'mailto:a@b.c']) for (const type of ['script', 'subFrame', 'mainFrame']) expect(view.allowed(bad, type), bad).toBe(false)
  expect(view.allowed(url, 'script', 12345)).toBe(false)
  const navigate = (to: string, isMainFrame: boolean) => { const event = { url: to, isMainFrame, preventDefault: vi.fn() }; view.guest.emit('will-frame-navigate', event); return !event.preventDefault.mock.calls.length }
  expect([navigate('https://a.example/', true), navigate('https://a.example/', false), navigate(sibling('b.html'), true), navigate('ms-settings:', false)]).toEqual([false, true, true, false])
  expect(view.guest.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
})

it('wraps an image or a media file in a closed page of the host', async () => {
  const image = await open(add('a.svg', 'image', '<svg/>')), raw = new URL('raw', image.guest.url).href
  const page = await image.get(image.guest.url)
  expect(await page.text()).toContain('<img src="raw"')
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")
  const file = await image.get(raw)
  expect([file.headers.get('content-type'), await file.text()]).toEqual(['image/svg+xml', '<svg/>'])
  expect(image.allowed(raw, 'image')).toBe(true)
  // Never the svg as a page, nor anything from the network.
  expect(image.allowed(raw, 'mainFrame')).toBe(false); expect(image.allowed('https://a.example/x.png', 'image')).toBe(false)
  expect((await image.get(new URL('i/x', image.guest.url).href)).status).toBe(403)
  const audio = await open(add('a.mp3', 'media'))
  expect(await (await audio.get(audio.guest.url)).text()).toContain('<audio')
  // One view per card: the last one ended, and nothing of it answers.
  expect(image.guest.destroyed).toBe(true); expect((await image.get(raw)).status).toBe(403); expect(image.allowed(raw, 'image')).toBe(false)
})

it('answers ranges of a media file', async () => {
  const view = await open(add('a.mp4', 'media', '0123456789')), raw = new URL('raw', view.guest.url).href
  const get = async (range?: string) => { const response = await view.get(raw, range ? { headers: { Range: range } } : {}); return [response.status, response.headers.get('content-range'), response.headers.get('content-length'), await response.text()] }
  expect(await get()).toEqual([200, null, '10', '0123456789'])
  expect(await get('bytes=2-4')).toEqual([206, 'bytes 2-4/10', '3', '234'])
  expect(await get('bytes=7-')).toEqual([206, 'bytes 7-9/10', '3', '789'])
  expect(await get('bytes=-2')).toEqual([206, 'bytes 8-9/10', '2', '89'])
  expect(await get('bytes=5-99')).toEqual([206, 'bytes 5-9/10', '5', '56789'])
  expect((await get('bytes=10-'))).toEqual([416, 'bytes */10', null, ''])
  expect((await get('bytes=0-1,3-4'))[0]).toBe(200)
  expect([byteRange('bytes=4-2', 10), byteRange('bytes=-0', 10), byteRange('bytes=0-', 0), byteRange('bytes=-', 10), byteRange('x', 10)]).toEqual(['invalid', 'invalid', 'invalid', undefined, undefined])
})

it('reloads and ends a view by its binding, and says when its page fails', async () => {
  const ref = add('a.html', 'html'), view = await open(ref)
  views.reload(view.binding)
  expect(view.guest.reloadIgnoringCache).toHaveBeenCalledOnce()
  expect(() => views.reload({ ...view.binding, generation: 99 })).toThrow('showcase_stale_view')
  views.prune(card, [ref.itemId]); expect(view.guest.destroyed).toBe(false)
  views.prune(card, []); expect(view.guest.destroyed).toBe(true)
  expect(() => views.reload(view.binding)).toThrow('showcase_stale_view')
  const again = await open(ref)
  emit.mockClear()
  again.guest.emit('render-process-gone')
  expect(emit).toHaveBeenCalledWith({ binding: again.binding, event: { type: 'error', code: 'renderer_gone' } })
  rmSync(join(folder, 'a.html'))
  await expect(views.reserve(ref)).rejects.toThrow('showcase_file_missing')
  await expect(views.reserve(add('a.md', 'markdown'))).rejects.toThrow('showcase_not_found')
  // Two asked for at once: the last one stays.
  const [one, two] = [add('1.html', 'html'), add('2.html', 'html')]
  const results = await Promise.allSettled([views.reserve(one), views.reserve(two)])
  expect(results[1]).toMatchObject({ status: 'fulfilled', value: { binding: { itemId: two.itemId } } })
})
