import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { Session, WebContents } from 'electron'
import type { ShowcaseItem, ShowcaseItemRef, ShowcaseRef, ShowcaseViewBinding, ShowcaseViewNotification, ShowcaseViewReservation } from '../../../packages/protocol/showcase'
import type { WebviewAttach } from '../webview-attach'
import { MAX_BYTES, contentType, openFile, resolveAsset } from './paths'
import { showcaseKey } from './service'

export const showcaseScheme = { scheme: 'stcore-show', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
// The host's own page around an image or a media file: nothing runs in it and nothing else loads. An SVG stays an <img>.
const csp = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const page = (body: string) => `<!doctype html><meta charset="utf-8"><style>html,body{height:100%;margin:0;background:#16181d}body{display:flex;align-items:center;justify-content:center}img,video{max-width:100%;max-height:100%}</style>${body}`
type Entry = {
  binding: ShowcaseViewBinding
  item: ShowcaseItem
  base: string
  // The first page, and what every page in the view's main frame must start with (an html item may have several).
  url: string
  scope: string
  abort: AbortController
  cancel?: () => void
  session?: Session
  guest?: WebContents
  timer?: NodeJS.Timeout
  ready: boolean
}
type Dependencies = {
  attach: WebviewAttach
  session(partition: string): Session
  item(ref: ShowcaseItemRef): ShowcaseItem | undefined
  emit(notification: ShowcaseViewNotification): void
}
const forbid = () => new Response(null, { status: 403 })

// The page of a Vitrine card's item (contrato 6.11), on the model of FileViews: a guest and an in-memory session per
// view, one view per card. An html item is the agent's own page: it runs its scripts and uses the internet, with none of
// the person's logins and nothing of the app.
export class ShowcaseViews {
  private entries = new Map<string, Entry>()
  private generation = 0
  constructor(private deps: Dependencies) {}

  async reserve({ workspaceId, nodeId, itemId }: ShowcaseItemRef): Promise<ShowcaseViewReservation> {
    const ref = { workspaceId, nodeId, itemId }, item = this.deps.item(ref)
    if (!item || item.kind === 'markdown' || item.kind === 'text') throw new Error('showcase_not_found')
    const generation = ++this.generation
    await (await openFile(item.path, MAX_BYTES[item.kind])).handle.close()
    const last = this.entries.get(showcaseKey(ref))
    // While its file was looked at, another item was asked for or this one left.
    if ((last && last.binding.generation > generation) || !this.deps.item(ref)) throw new Error('showcase_stale_view')
    if (last) this.destroy(last)
    const binding = { ...ref, viewId: randomUUID(), generation }
    const base = showcaseScheme.scheme + '://v-' + binding.viewId + '/g' + generation + '/', partition = 'stcore-showcase-' + binding.viewId
    const scope = item.kind === 'html' ? base + 'i/' + itemId + '/' : base + 'page'
    const entry: Entry = { binding, item, base, scope, url: item.kind === 'html' ? scope + encodeURIComponent(item.path.split(/[\\/]/).at(-1)!) : scope, abort: new AbortController(), ready: false }
    this.entries.set(showcaseKey(ref), entry)
    try {
      const { src, cancel } = this.deps.attach.reserve('showcase', {
        partition,
        current: () => this.current(entry),
        prepare: () => this.configure(entry, partition),
        attached: guest => this.attached(entry, guest),
        rejected: () => this.fail(entry, 'load_failed')
      })
      entry.cancel = cancel
      return { binding, partition, src }
    } catch (error) { this.destroy(entry); throw error }
  }
  release(binding: ShowcaseViewBinding): void { const entry = this.get(binding); if (entry) this.destroy(entry) }
  // The same view with the file as it is now; it keeps its place on the page.
  reload(binding: ShowcaseViewBinding): void {
    const entry = this.get(binding)
    if (!entry?.guest || !entry.ready || !this.current(entry)) throw new Error('showcase_stale_view')
    entry.guest.reloadIgnoringCache()
  }
  prune(ref: ShowcaseRef, keep: string[]): void {
    const entry = this.entries.get(showcaseKey(ref))
    if (entry && !keep.includes(entry.binding.itemId)) this.destroy(entry)
  }
  guest(ref: ShowcaseRef): WebContents | undefined { return this.entries.get(showcaseKey(ref))?.guest }
  close(): void { for (const entry of [...this.entries.values()]) this.destroy(entry) }

  private get(binding: ShowcaseViewBinding): Entry | undefined {
    const entry = this.entries.get(showcaseKey(binding))
    if (entry && entry.binding.viewId === binding.viewId && entry.binding.generation === binding.generation && entry.binding.itemId === binding.itemId) return entry
  }
  private current(entry: Entry): boolean {
    // An item or card that goes takes its view along (prune), so this needs no look at the database for each request.
    return this.entries.get(showcaseKey(entry.binding)) === entry && !entry.abort.signal.aborted
  }
  // The main frame never leaves the item; html may use the web for all else, frames included.
  private allows(entry: Entry, url: string, main: boolean): boolean {
    const html = entry.item.kind === 'html'
    if (main) return html ? url.startsWith(entry.scope) : url === entry.url
    return html ? url.startsWith(entry.scope) || /^(?:https?|wss?|data|blob):/.test(url) || /^about:(?:blank|srcdoc)(?:[?#]|$)/.test(url) : url === entry.base + 'raw'
  }

  private configure(entry: Entry, partition: string): Session {
    const session = this.deps.session(partition)
    entry.session = session
    session.setPermissionCheckHandler(() => false)
    session.setPermissionRequestHandler((_guest, _permission, callback) => callback(false))
    session.setDevicePermissionHandler(() => false)
    session.setDisplayMediaRequestHandler((_request, callback) => callback(null))
    session.on('will-download', event => event.preventDefault())
    session.webRequest.onBeforeRequest((details, callback) => {
      const owned = !details.webContentsId || details.webContentsId === entry.guest?.id, main = details.resourceType === 'mainFrame'
      callback({ cancel: !this.current(entry) || !owned || !(this.allows(entry, details.url, main) || (main && details.url === 'about:blank')) })
    })
    session.protocol.handle(showcaseScheme.scheme, request => this.respond(entry, request))
    return session
  }
  private attached(entry: Entry, guest: WebContents): void {
    entry.guest = guest
    guest.setWindowOpenHandler(() => ({ action: 'deny' }))
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    guest.on('will-frame-navigate', event => { if (!this.allows(entry, event.url, event.isMainFrame)) event.preventDefault() })
    guest.on('will-redirect', event => { if (!this.allows(entry, event.url, event.isMainFrame)) event.preventDefault() })
    // A page may not hold on to the view with beforeunload.
    guest.on('will-prevent-unload', event => event.preventDefault())
    // A site must not learn who the person is from a certificate of theirs: none is given.
    guest.on('select-client-certificate', (event, _url, _list, callback) => { event.preventDefault(); (callback as () => void)() })
    guest.on('devtools-opened', () => guest.closeDevTools())
    guest.on('render-process-gone', () => this.fail(entry, 'renderer_gone'))
    guest.on('unresponsive', () => this.fail(entry, 'renderer_gone', true))
    guest.on('destroyed', () => this.destroy(entry))
    entry.timer = setTimeout(() => this.fail(entry, 'load_failed', true), 30000)
    // Ready as soon as the page is there: what it takes from the internet may come late or never.
    guest.on('did-navigate', (_event, url, status) => {
      if (entry.ready || !this.current(entry) || !this.allows(entry, url, true)) return
      if (status >= 400) return this.fail(entry, 'load_failed')
      entry.ready = true
      clearTimeout(entry.timer)
      this.deps.emit({ binding: entry.binding, event: { type: 'ready' } })
    })
    guest.once('dom-ready', () => {
      // A page that navigates by itself at once ends this load, already ready.
      if (this.current(entry)) void guest.loadURL(entry.url).catch(() => { if (!entry.ready) this.fail(entry, 'load_failed') })
    })
  }

  private fail(entry: Entry, code: 'load_failed' | 'renderer_gone', crash = false): void {
    if (this.current(entry)) this.deps.emit({ binding: entry.binding, event: { type: 'error', code } })
    this.destroy(entry, crash)
  }
  private destroy(entry: Entry, crash = false): void {
    if (this.entries.get(showcaseKey(entry.binding)) !== entry) return
    this.entries.delete(showcaseKey(entry.binding))
    entry.abort.abort()
    entry.cancel?.()
    clearTimeout(entry.timer)
    if (entry.session) {
      const session = entry.session
      session.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }))
      if (session.protocol.isProtocolHandled(showcaseScheme.scheme)) session.protocol.unhandle(showcaseScheme.scheme)
      void session.closeAllConnections().catch(() => {})
    }
    if (entry.guest && !entry.guest.isDestroyed()) {
      if (crash) entry.guest.forcefullyCrashRenderer()
      entry.guest.close()
    }
  }

  private async respond(entry: Entry, request: Request): Promise<Response> {
    if (!this.current(entry) || request.method !== 'GET') return forbid()
    const { item } = entry, url = request.url.replace(/[?#].*$/s, '')
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off'
    }
    let file: { path: string; type: string } | undefined
    if (item.kind === 'html') file = url.startsWith(entry.scope) ? await resolveAsset(item.path, url.slice(entry.scope.length)) : undefined
    else {
      headers['Content-Security-Policy'] = csp
      const type = contentType(item.path)!
      if (url === entry.url) {
        const body = item.kind === 'image' ? '<img src="raw" alt="">' : type.startsWith('video/') ? '<video src="raw" controls></video>' : '<audio src="raw" controls></audio>'
        return new Response(page(body), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
      }
      if (url === entry.base + 'raw') file = { path: item.path, type }
    }
    // A page's missing file and one it may not have look the same to it.
    if (!file) return new Response(null, { status: item.kind === 'html' && url.startsWith(entry.scope) ? 404 : 403 })
    try {
      const { handle, size } = await openFile(file.path, MAX_BYTES[/^(?:video|audio)\//.test(file.type) ? 'media' : 'html'])
      if (!this.current(entry)) { await handle.close(); return forbid() }
      headers['Content-Type'] = file.type
      headers['Accept-Ranges'] = 'bytes'
      const range = byteRange(request.headers.get('range'), size)
      if (range === 'invalid' || !size) {
        await handle.close()
        return range === 'invalid' ? new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } }) : new Response(null, { headers: { ...headers, 'Content-Length': '0' } })
      }
      const { start, end } = range ?? { start: 0, end: size - 1 }
      headers['Content-Length'] = String(end - start + 1)
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
      const stream = handle.createReadStream({ start, end, signal: entry.abort.signal })
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers })
    } catch { return new Response(null, { status: 404 }) }
  }
}

// One range of bytes, as a player asks for; none, or several (answered whole): undefined.
export function byteRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!match || (!match[1] && !match[2])) return undefined
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start > end || start >= size ? 'invalid' : { start, end }
}
