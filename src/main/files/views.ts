import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Session, WebContents } from 'electron'
import {
  FILE_VIEW_COMMAND_EVENT, FILE_VIEW_EVENT_MAX_BYTES, FILE_VIEW_EVENT_PREFIX,
  FileViewCommand, FileViewEvent, type FileRef, type FileReserveViewInput, type FileViewBinding,
  type FileViewCommandInput, type FileViewNotification, type FileViewReservation
} from '../../../packages/protocol/file'
import { componentTheme } from '../components/theme'
import type { WebviewAttach } from '../webview-attach'
import { fileKey } from './records'
import type { FileCards } from './service'
import type { FileSnapshots } from './snapshots'

export const fileScheme = { scheme: 'stcore-file', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
const csp = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "connect-src 'self'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data: blob:",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ')
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.icc': 'application/octet-stream',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.pfb': 'application/octet-stream',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp'
}
type Revision = NonNullable<ReturnType<FileCards['snapshot']>>
type Entry = {
  binding: FileViewBinding
  revision: Revision
  base: string
  url: string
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
  assetRoot: string
  snapshot(ref: FileRef, hash: string, proposalId?: string): ReturnType<FileCards['snapshot']>
  open(ref: FileRef, hash: string, bytes: number, proposalId?: string): ReturnType<FileSnapshots['open']>
  emit(notification: FileViewNotification): void
  // F1b: the user's theme for the preview (validated colors), and its changes. Defaults to the components' theme.
  theme?: { colors(): ThemeColors; onChange(listener: () => void): () => void }
}
type ThemeColors = { accent: string; accent2: string; bg: string }
const forbid = () => new Response(null, { status: 403 })
const defaultTheme = {
  colors: (): ThemeColors => { const tokens = componentTheme.tokens(); return { accent: tokens['--stcore-accent'], accent2: tokens['--stcore-accent2'], bg: tokens['--stcore-bg'] } },
  onChange: (listener: () => void) => componentTheme.onChange(listener)
}

export class FileViews {
  private entries = new Map<string, Entry>()
  private generation = 0
  // Revisions whose preview went down: the next one does not read the rest of a large workbook by itself (?rest=0).
  private gone = new Set<string>()
  private theme: NonNullable<Dependencies['theme']>

  constructor(private deps: Dependencies) {
    this.theme = deps.theme ?? defaultTheme
    // A theme change reaches the open previews as a command (the first paint already had it in the URL).
    this.theme.onChange(() => {
      const parsed = FileViewCommand.safeParse({ type: 'theme', ...this.theme.colors() })
      if (!parsed.success) return
      for (const entry of this.entries.values()) if (entry.ready) void this.dispatch(entry, parsed.data).catch(() => {})
    })
  }
  private themeQuery(): string {
    const colors = this.theme.colors()
    if (!FileViewCommand.safeParse({ type: 'theme', ...colors }).success) return ''
    return '&accent=' + encodeURIComponent(colors.accent) + '&accent2=' + encodeURIComponent(colors.accent2) + '&bg=' + encodeURIComponent(colors.bg)
  }

  reserve({ workspaceId, nodeId, revision: hash, proposalId }: FileReserveViewInput): FileViewReservation {
    const ref = { workspaceId, nodeId }
    const revision = this.deps.snapshot(ref, hash, proposalId)
    if (!revision) throw new Error('file_not_ready')
    this.revoke(ref)
    const binding = { ...ref, revision: hash, ...(proposalId ? { proposalId } : {}), viewId: randomUUID(), generation: ++this.generation }
    const partition = 'stcore-file-' + binding.viewId
    const base = fileScheme.scheme + '://v-' + binding.viewId + '/g' + binding.generation + '/'
    const entry: Entry = { binding, revision, base, url: base + 'viewer/index.html?format=' + revision.format + (this.gone.has(hash) ? '&rest=0' : '') + this.themeQuery(), abort: new AbortController(), ready: false }
    this.entries.set(fileKey(ref), entry)
    try {
      const { src, cancel } = this.deps.attach.reserve('file', {
        partition,
        current: () => this.current(entry),
        prepare: () => this.configure(entry, partition),
        attached: guest => this.attached(entry, guest),
        rejected: () => this.fail(entry, 'load_failed')
      })
      entry.cancel = cancel
      return { binding, partition, src }
    } catch (error) {
      this.destroy(entry)
      throw error
    }
  }

  release(binding: FileViewBinding): void {
    const entry = this.get(binding)
    if (entry) this.destroy(entry)
  }

  revoke(ref: FileRef, proposalId?: string | null): void {
    const entry = this.entries.get(fileKey(ref))
    if (entry && (proposalId === undefined || (entry.binding.proposalId ?? null) === proposalId)) this.destroy(entry)
  }

  guest(ref: FileRef): WebContents | undefined { return this.entries.get(fileKey(ref))?.guest }

  close(): void {
    for (const entry of this.entries.values()) this.destroy(entry)
  }

  async command({ binding, command }: FileViewCommandInput): Promise<void> {
    const entry = this.get(binding)
    if (!entry || !this.current(entry)) throw new Error('file_stale_view')
    return this.dispatch(entry, command)
  }

  private async dispatch(entry: Entry, command: FileViewCommand): Promise<void> {
    const guest = entry.guest
    if (!guest || !entry.ready || guest.isDestroyed() || guest.mainFrame.url !== entry.url) throw new Error('file_not_ready')
    const js = 'void window.dispatchEvent(new CustomEvent(' + JSON.stringify(FILE_VIEW_COMMAND_EVENT) + ', { detail: ' + JSON.stringify(command) + ' }))'
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        guest.mainFrame.executeJavaScript(js),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.fail(entry, 'renderer_gone', true)
            reject(new Error('file_stale_view'))
          }, 5000)
        })
      ])
    } catch { throw new Error(this.current(entry) ? 'file_not_ready' : 'file_stale_view') }
    finally { clearTimeout(timer) }
    if (!this.current(entry)) throw new Error('file_stale_view')
  }

  private get(binding: FileViewBinding): Entry | undefined {
    const entry = this.entries.get(fileKey(binding))
    if (entry && entry.binding.viewId === binding.viewId && entry.binding.generation === binding.generation &&
      entry.binding.revision === binding.revision && entry.binding.proposalId === binding.proposalId) return entry
  }

  private current(entry: Entry): boolean {
    return this.entries.get(fileKey(entry.binding)) === entry && !entry.abort.signal.aborted &&
      this.deps.snapshot(entry.binding, entry.binding.revision, entry.binding.proposalId)?.format === entry.revision.format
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
      const owned = !details.webContentsId || details.webContentsId === entry.guest?.id
      const allowed = details.resourceType === 'mainFrame'
        ? details.url === entry.url || details.url === 'about:blank'
        : details.resourceType !== 'subFrame' && (details.url.startsWith(entry.base) || /^(?:data|blob):/.test(details.url))
      callback({ cancel: !this.current(entry) || !owned || !allowed })
    })
    session.protocol.handle(fileScheme.scheme, request => this.respond(entry, request))
    return session
  }

  private attached(entry: Entry, guest: WebContents): void {
    entry.guest = guest
    guest.setWindowOpenHandler(() => ({ action: 'deny' }))
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    guest.on('will-frame-navigate', event => event.preventDefault())
    guest.on('will-navigate', event => event.preventDefault())
    guest.on('will-redirect', event => event.preventDefault())
    guest.on('devtools-opened', () => guest.closeDevTools())
    guest.on('render-process-gone', () => this.fail(entry, 'renderer_gone'))
    guest.on('unresponsive', () => this.fail(entry, 'renderer_gone', true))
    guest.on('destroyed', () => this.destroy(entry))
    guest.on('console-message', detail => this.consoleEvent(entry, detail.frame, detail.message))
    entry.timer = setTimeout(() => this.fail(entry, 'load_failed', true), 30000)
    guest.once('dom-ready', () => {
      if (this.current(entry)) void guest.loadURL(entry.url).catch(() => this.fail(entry, 'load_failed'))
    })
  }

  private consoleEvent(entry: Entry, frame: WebContents['mainFrame'] | null, message: string): void {
    if (!this.current(entry) || !frame || frame !== entry.guest?.mainFrame || frame.url !== entry.url ||
      !message.startsWith(FILE_VIEW_EVENT_PREFIX) || Buffer.byteLength(message) > FILE_VIEW_EVENT_MAX_BYTES - 512) return
    try {
      const parsed = FileViewEvent.safeParse(JSON.parse(message.slice(FILE_VIEW_EVENT_PREFIX.length)))
      if (!parsed.success) return
      const event = parsed.data
      if (event.type === 'ready') {
        entry.ready = true
        // A theme change while the page loaded did not reach it: it gets the current one now.
        if (!entry.url.endsWith(this.themeQuery())) {
          const theme = FileViewCommand.safeParse({ type: 'theme', ...this.theme.colors() })
          if (theme.success) void this.dispatch(entry, theme.data).catch(() => {})
        }
      }
      if (event.type === 'ready' || event.type === 'error') clearTimeout(entry.timer)
      this.deps.emit({ binding: entry.binding, event })
    } catch { /* Untrusted guest data. */ }
  }

  private fail(entry: Entry, code: 'load_failed' | 'renderer_gone', crash = false): void {
    if (code === 'renderer_gone') this.gone.add(entry.binding.revision)
    if (this.current(entry)) this.deps.emit({ binding: entry.binding, event: { type: 'error', code } })
    this.destroy(entry, crash)
  }

  private destroy(entry: Entry, crash = false): void {
    if (this.entries.get(fileKey(entry.binding)) !== entry) return
    this.entries.delete(fileKey(entry.binding))
    entry.abort.abort()
    entry.cancel?.()
    clearTimeout(entry.timer)
    if (entry.session) {
      const session = entry.session
      session.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }))
      if (session.protocol.isProtocolHandled(fileScheme.scheme)) session.protocol.unhandle(fileScheme.scheme)
      void session.closeAllConnections().catch(() => {})
    }
    if (entry.guest && !entry.guest.isDestroyed()) {
      if (crash) entry.guest.forcefullyCrashRenderer()
      entry.guest.close()
    }
  }

  private async respond(entry: Entry, request: Request): Promise<Response> {
    if (!this.current(entry) || request.method !== 'GET' || !request.url.startsWith(entry.base)) return forbid()
    const relative = request.url.slice(entry.base.length)
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': csp,
      'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off'
    }
    try {
      if (relative === 'revision') {
        const { bytes } = entry.revision
        const handle = await this.deps.open(entry.binding, entry.binding.revision, bytes, entry.binding.proposalId)
        if (!this.current(entry)) { await handle.close(); return forbid() }
        headers['Content-Type'] = 'application/octet-stream'
        headers['Content-Length'] = String(bytes)
        if (!bytes) { await handle.close(); return new Response(null, { headers }) }
        const stream = handle.createReadStream({ start: 0, end: bytes - 1, signal: entry.abort.signal })
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers })
      }
      const asset = request.url === entry.url ? 'index.html' : relative.startsWith('viewer/') ? relative.slice(7) : ''
      const type = types[extname(asset)]
      if (!type || !asset.split('/').every(part => /^[a-z0-9_@-][a-z0-9_.@-]*$/i.test(part)) ||
        (type.startsWith('text/html') && request.url !== entry.url)) return forbid()
      const path = join(this.deps.assetRoot, asset)
      const info = await stat(path)
      if (!info.isFile() || info.size > 32 * 1024 * 1024) return forbid()
      const body = await readFile(path)
      if (!this.current(entry)) return forbid()
      return new Response(new Uint8Array(body), { headers: { ...headers, 'Content-Type': type } })
    } catch { return this.current(entry) ? new Response(null, { status: 404, headers }) : forbid() }
  }
}
