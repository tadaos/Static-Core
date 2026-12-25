import { closeSync, lstatSync, mkdirSync, openSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { DownloadItem, Session, WebContents } from 'electron'
import { PortalAttachResult, PortalBounds, PortalErrorCode, PortalHistoryInput, PortalNavigateInput, PortalNode, type PortalBinding, type PortalDownload } from '../../../packages/protocol/portal'
import { PortalLifecycle, type PortalInvalidation } from './lifecycle'
import { PortalNavigation, persistedPortalUrl, publicPortalUrl } from './navigation'
import { WebviewAttach } from '../webview-attach'

type Entry = {
  binding: PortalBinding
  initialUrl?: string
  origin?: string
  guest?: WebContents
  visible: boolean
  active: boolean
  // The person typed in the page since its document loaded: unloading it could lose the text.
  typed: boolean
  revision: number
  navigationRevision: number
  dispose: Array<() => void>
}
export type PortalViewsDependencies = {
  embedder: Pick<WebContents, 'id' | 'on' | 'removeListener' | 'focus'>
  ownsNode(node: PortalNode): boolean
  sessionForPartition(partition: string): Session
  navigation: PortalNavigation
  lifecycle?: PortalLifecycle
  now?: () => number
  attach?: WebviewAttach
  deactivate(node: PortalNode): void
  persistUrl(node: PortalNode, url: string): void
  // D51c: the folder a Portal's downloads are saved to, without a save dialog. Absent, downloads are denied.
  downloadDir?(node: PortalNode): string
}
const nodeKey = (node: PortalNode) => `${node.workspaceId}:${node.portalId}`
const partitionFor = (node: PortalNode) => `persist:ws-${node.workspaceId}`
// One file; all the files of one Portal's folder, by size and by number; and how many it downloads at once.
const DOWNLOAD_LIMIT = 256 * 1024 * 1024
const DOWNLOAD_TOTAL = 1024 * 1024 * 1024
const DOWNLOAD_FILES = 1000
const DOWNLOAD_ACTIVE = 3
// A Portal's downloads in flight, and the bytes its folder holds besides them.
type Active = { stored: number; items: Map<DownloadItem, { record: PortalDownload; total: number }> }
// Read from the disk as each download starts: a file somebody deleted gives its space back, and one from before a
// restart still counts.
function stored(dir: string, { items }: Active): number {
  const writing = new Set([...items.values()].map(({ record }) => record.name)), names = readdirSync(dir)
  if (names.length >= DOWNLOAD_FILES) throw new Error('portal_limit_exceeded')
  return names.reduce((sum, name) => {
    if (writing.has(name)) return sum
    try { return sum + lstatSync(join(dir, name)).size } catch { return sum }
  }, 0)
}
// The page's suggested name as one plain Windows file name: no folders, reserved characters or device names.
export function downloadName(suggested: string): string {
  let name = (suggested.split(/[\\/]/).at(-1) ?? '').replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '_').replace(/[. ]+$/, '').trim()
  if (name.length > 120) name = name.slice(0, 120 - extname(name).slice(0, 20).length) + extname(name).slice(0, 20)
  if (!name || /^\.+$/.test(name)) name = 'download'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? '_' + name : name
}
// A new file in dir, created now so a second download of the same name never takes it: "name (1).ext" and so on.
function reserve(dir: string, name: string): string {
  const extension = extname(name), stem = name.slice(0, name.length - extension.length)
  for (let index = 0; index < 1000; index++) {
    const path = join(dir, index ? `${stem} (${index})${extension}` : name)
    try {
      closeSync(openSync(path, 'wx'))
      return path
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
  throw new Error('portal_limit_exceeded')
}

// Instantiated only by main for its trusted desktop WebContents; remote guests never call these methods.
export class PortalViews {
  readonly lifecycle: PortalLifecycle
  private entries = new Map<string, Entry>()
  private sessions = new Map<Session, { workspaceId: string; dispose: () => void }>()
  // The last downloads of each Portal card, across its instances (D51c).
  private saved = new Map<string, PortalDownload[]>()
  private active = new Map<string, Active>()
  private closing = false
  private attach: WebviewAttach
  constructor(private deps: PortalViewsDependencies) {
    this.lifecycle = deps.lifecycle ?? new PortalLifecycle()
    this.attach = deps.attach ?? new WebviewAttach(deps.embedder, deps.now)
    deps.embedder.on('destroyed', this.close)
  }
  create(input: PortalNode, initialUrl?: string) {
    const node = PortalNode.parse(input)
    if (this.closing) throw new Error('portal_shutdown')
    if (!this.deps.ownsNode(node)) throw new Error('portal_forbidden')
    if (initialUrl !== undefined) PortalNavigateInput.parse({ ...node, url: initialUrl })
    const previous = this.entries.get(nodeKey(node))
    if (previous) this.destroy(previous.binding)
    const binding = this.lifecycle.create(node)
    const entry: Entry = { binding, initialUrl, visible: false, active: false, typed: false, revision: -1, navigationRevision: 0, dispose: [] }
    this.entries.set(nodeKey(node), entry)
    const partition = partitionFor(node)
    try {
      const { token, src, cancel } = this.attach.reserve('portal', {
        partition,
        current: () => this.current(entry),
        prepare: () => {
          const session = this.deps.sessionForPartition(partition)
          this.configureSession(session, node.workspaceId)
          return session
        },
        attached: guest => this.didAttach(entry, guest),
        rejected: () => this.destroy(entry.binding)
      })
      entry.dispose.push(cancel)
      return PortalAttachResult.parse({ binding, token, src, partition })
    } catch (error) {
      this.destroy(entry.binding)
      throw error
    }
  }
  private current(entry: Entry): boolean {
    return !this.closing && this.entries.get(nodeKey(entry.binding)) === entry && this.deps.ownsNode(entry.binding)
  }
  private didAttach(entry: Entry, guest: WebContents): void {
    entry.guest = guest
    guest.setBackgroundThrottling(false)
    // WebRTC does not pass the session's webRequest: without this its UDP reaches the private network the policy denies.
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    this.guardGuest(entry, guest)
    this.lifecycle.update(entry.binding, { attached: true })
    // Wait until Chromium finishes attaching/loading the harmless initial blank, never focus here.
    if (entry.initialUrl) {
      const initial = entry.initialUrl
      const load = () => { void this.navigate({ workspaceId: entry.binding.workspaceId, portalId: entry.binding.portalId, url: initial }).catch(() => {}) }
      guest.once('dom-ready', load)
      entry.dispose.push(() => guest.removeListener('dom-ready', load))
    }
  }
  private error(entry: Entry, code: 'portal_navigation_denied' | 'portal_permission_denied' | 'portal_transport_failed'): void {
    if (this.current(entry)) this.lifecycle.error(entry.binding, code)
  }
  private configureSession(session: Session, workspaceId: string): void {
    if (this.sessions.has(session)) {
      if (this.sessions.get(session)!.workspaceId !== workspaceId) throw new Error('portal_forbidden')
      return
    }
    const permissionDenied = (guest?: WebContents | null) => {
      if (!guest) return
      const owner = [...this.entries.values()].find(entry => entry.guest?.id === guest.id)
      if (owner) this.error(owner, 'portal_permission_denied')
    }
    session.setPermissionCheckHandler(() => false)
    session.setPermissionRequestHandler((guest, _permission, callback) => {
      permissionDenied(guest)
      callback(false)
    })
    // D51c (live test 6): a Portal's download goes, with no save dialog, to its card's folder; the agent lists it.
    const download = (event: { preventDefault(): void }, item: DownloadItem, guest?: WebContents) => {
      const owner = guest ? [...this.entries.values()].find(entry => entry.guest?.id === guest.id) : undefined
      try {
        if (!owner || !this.current(owner) || !this.deps.downloadDir) throw new Error('portal_permission_denied')
        this.save(owner.binding, item, this.deps.downloadDir(owner.binding))
      } catch {
        event.preventDefault()
        permissionDenied(guest)
      }
    }
    session.on('will-download', download)
    session.webRequest.onBeforeRequest((details, callback) => {
      const owner = [...this.entries.values()].find(entry => entry.guest?.id === details.webContentsId)
      if (!owner || !this.current(owner)) {
        callback({ cancel: true })
        return
      }
      if (details.url === 'about:blank' && details.resourceType === 'mainFrame') {
        callback({ cancel: false })
        return
      }
      void this.deps.navigation.authorize(workspaceId, details.url, true).then(() => {
        callback({ cancel: !this.current(owner) })
      }, () => {
        this.error(owner, 'portal_navigation_denied')
        callback({ cancel: true })
      })
    })
    this.sessions.set(session, { workspaceId, dispose: () => {
      session.removeListener('will-download', download)
      // Persistent partitions may still own workers. Shutdown must leave them denied.
      session.setPermissionCheckHandler(() => false)
      session.setPermissionRequestHandler((_guest, _permission, callback) => callback(false))
      session.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }))
    } })
  }
  private save(node: PortalNode, item: DownloadItem, dir: string): void {
    const key = nodeKey(node), active: Active = this.active.get(key) ?? { stored: 0, items: new Map() }, total = item.getTotalBytes()
    if (total > DOWNLOAD_LIMIT || active.items.size >= DOWNLOAD_ACTIVE) throw new Error('portal_limit_exceeded')
    mkdirSync(dir, { recursive: true })
    active.stored = stored(dir, active)
    // The announced sizes of those in flight count now; a page may announce none, so what arrives is checked as it does.
    const used = [...active.items.values()].reduce((sum, each) => sum + Math.max(each.total, each.record.bytes), active.stored)
    if (used >= DOWNLOAD_TOTAL || used + total > DOWNLOAD_TOTAL) throw new Error('portal_limit_exceeded')
    const path = reserve(dir, downloadName(item.getFilename()))
    item.setSavePath(path)
    const record: PortalDownload = { name: basename(path), path, bytes: 0, state: 'progressing' }
    const list = this.saved.get(key) ?? []
    list.push(record)
    this.saved.set(key, list.slice(-20))
    active.items.set(item, { record, total })
    this.active.set(key, active)
    item.on('updated', (_event, state) => {
      record.bytes = item.getReceivedBytes()
      const all = [...active.items.values()].reduce((sum, each) => sum + each.record.bytes, active.stored)
      // Nothing resumes an interrupted one: left so, it would hold its place for good.
      if (state === 'interrupted' || record.bytes > DOWNLOAD_LIMIT || all > DOWNLOAD_TOTAL) item.cancel()
    })
    item.once('done', (_event, state) => {
      record.bytes = item.getReceivedBytes()
      record.state = state
      active.items.delete(item)
      if (state === 'completed') active.stored += record.bytes
      if (!active.items.size) this.active.delete(key)
    })
  }
  private cancelDownloads(node: PortalNode): void {
    for (const item of [...this.active.get(nodeKey(node))?.items.keys() ?? []]) { try { item.cancel() } catch { /* Its session is gone. */ } }
  }
  // The card left its project for good: its downloads end and their folder goes. An unloaded or recreated Portal keeps it.
  async removeDownloads(node: PortalNode): Promise<void> {
    this.cancelDownloads(node)
    this.saved.delete(nodeKey(node))
    // Windows may hold a cancelled file for a moment.
    if (this.deps.downloadDir) await rm(this.deps.downloadDir(node), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  downloads(node: PortalNode): PortalDownload[] {
    return (this.saved.get(nodeKey(node)) ?? []).map(download => ({ ...download }))
  }
  private guardGuest(entry: Entry, guest: WebContents): void {
    const on = (name: string, listener: (...args: any[]) => void) => {
      guest.on(name as 'destroyed', listener)
      entry.dispose.push(() => guest.removeListener(name as 'destroyed', listener))
    }
    guest.setWindowOpenHandler(() => {
      this.error(entry, 'portal_navigation_denied')
      return { action: 'deny' }
    })
    // Do not replace will-navigate/redirect with loadURL: POST and 307/308
    // must preserve Chromium's method/body. Session webRequest gates each hop.
    on('did-start-navigation', (_event, url: string, _inPlace: boolean, mainFrame: boolean) => {
      if (mainFrame) this.origin(entry, url)
    })
    const committed = (_event: unknown, url: string, mainFrame = true) => {
      if (!mainFrame || !this.current(entry)) return
      this.origin(entry, url)
      const safe = publicPortalUrl(url)
      this.lifecycle.update(entry.binding, { url: safe, canGoBack: guest.navigationHistory.canGoBack(), canGoForward: guest.navigationHistory.canGoForward() })
      try { this.deps.persistUrl(entry.binding, persistedPortalUrl(url)) } catch { this.error(entry, 'portal_transport_failed') }
    }
    on('did-navigate', () => { entry.typed = false })
    on('did-navigate', committed)
    on('did-navigate-in-page', committed)
    on('did-start-loading', () => {
      if (this.current(entry)) this.lifecycle.update(entry.binding, { loading: true })
    })
    on('did-stop-loading', () => {
      if (this.current(entry)) this.lifecycle.update(entry.binding, { loading: false })
    })
    on('did-fail-load', (_event, code: number, _description, _url, mainFrame: boolean) => {
      if (mainFrame && code !== -3) this.error(entry, 'portal_transport_failed')
    })
    on('page-title-updated', (_event, title: string) => {
      if (this.current(entry)) this.lifecycle.update(entry.binding, { title: title.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 512) })
    })
    on('before-input-event', (event: { preventDefault(): void }, input: { key: string; type: string; control: boolean; shift: boolean }) => {
      if (!entry.active || !entry.visible) event.preventDefault()
      else if (input.type === 'keyDown' && input.key.length === 1) entry.typed = true
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        entry.active = false
        this.deps.embedder.focus()
        this.deps.deactivate(entry.binding)
      }
      if (input.key === 'F12' || input.control && input.shift && ['i', 'j', 'c'].includes(input.key.toLowerCase())) event.preventDefault()
    })
    // A site must not learn who the person is from a certificate of theirs: none is given (Electron's default is the first).
    on('select-client-certificate', (event: { preventDefault(): void }, _url, _list, callback: () => void) => { event.preventDefault(); callback() })
    on('devtools-opened', () => guest.closeDevTools())
    on('focus', () => {
      if (!entry.active || !entry.visible) this.deps.embedder.focus()
    })
    on('render-process-gone', () => this.destroy(entry.binding))
    on('destroyed', () => this.destroy(entry.binding))
  }
  private origin(entry: Entry, input: string, context?: PortalInvalidation): void {
    if (!this.current(entry)) return
    let origin: string
    try { origin = new URL(input).origin } catch { return }
    if (entry.origin !== origin) {
      entry.binding = this.lifecycle.changeGeneration(entry.binding, context)
      entry.origin = origin
    }
  }
  private entry(node: PortalNode): Entry {
    const entry = this.entries.get(nodeKey(PortalNode.parse({ workspaceId: node.workspaceId, portalId: node.portalId })))
    if (this.closing) throw new Error('portal_shutdown')
    if (!entry || !this.current(entry)) throw new Error('portal_not_found')
    if (!entry.guest || entry.guest.isDestroyed()) throw new Error('portal_not_ready')
    return entry
  }
  async navigate(input: unknown, options?: { owner?: object; signal?: AbortSignal; domReady?: boolean; beforeLoad?(): void }): Promise<void> {
    const parsed = PortalNavigateInput.parse(input)
    const entry = this.entry(parsed)
    const before = { ...entry.binding }
    const revision = ++entry.navigationRevision
    try {
      const url = await this.deps.navigation.authorize(parsed.workspaceId, parsed.url)
      if (options?.signal?.aborted) throw new Error('portal_cancelled')
      if (revision !== entry.navigationRevision) throw new Error('portal_cancelled')
      this.lifecycle.require(before)
      if (!this.current(entry)) throw new Error('portal_generation_changed')
      options?.beforeLoad?.()
      this.origin(entry, url, { cause: 'navigation', owner: options?.owner })
      this.lifecycle.update(entry.binding, { error: null })
      if (options?.domReady) {
        await new Promise<void>((resolve, reject) => {
          const guest = entry.guest!
          const cleanup = () => {
            guest.removeListener('dom-ready', ready)
            guest.removeListener('did-navigate-in-page', inPage)
            options.signal?.removeEventListener('abort', abort)
          }
          const ready = () => {
            cleanup()
            resolve()
          }
          // A URL that changes only after # stays in the same document: no dom-ready comes, and the command hung until
          // its timeout (D48, live test 2026-10-28: a SPA's hash routes).
          const inPage = (_event: unknown, _url: string, mainFrame: boolean) => { if (mainFrame) ready() }
          const abort = () => {
            cleanup()
            guest.stop()
            reject(new Error('portal_cancelled'))
          }
          guest.once('dom-ready', ready)
          guest.on('did-navigate-in-page', inPage)
          options.signal?.addEventListener('abort', abort, { once: true })
          if (options.signal?.aborted) {
            abort()
            return
          }
          void guest.loadURL(url).catch(error => {
            if (isAbortedLoad(error)) {
              cleanup()
              reject(new Error('portal_cancelled'))
              return
            }
            cleanup()
            reject(new Error('portal_transport_failed'))
          })
        })
      } else await entry.guest!.loadURL(url)
    } catch (error) {
      if (revision !== entry.navigationRevision) throw new Error('portal_cancelled')
      if (isAbortedLoad(error)) return
      const code = PortalErrorCode.safeParse(error instanceof Error ? error.message : '')
      if (code.success && code.data === 'portal_navigation_denied') this.error(entry, 'portal_navigation_denied')
      else if (!code.success || code.data === 'portal_transport_failed') this.error(entry, 'portal_transport_failed')
      throw new Error(code.success ? code.data : 'portal_transport_failed')
    }
  }
  history(input: unknown): void {
    const parsed = PortalHistoryInput.parse(input)
    const entry = this.entry(parsed)
    entry.navigationRevision++
    const guest = entry.guest!
    // Session request policy and navigation events also guard history/reload targets.
    if (parsed.action === 'stop') guest.stop()
    if (parsed.action === 'reload') guest.reload()
    if (parsed.action === 'back' && guest.navigationHistory.canGoBack()) guest.navigationHistory.goBack()
    if (parsed.action === 'forward' && guest.navigationHistory.canGoForward()) guest.navigationHistory.goForward()
  }
  updateBounds(input: unknown): boolean {
    const bounds = PortalBounds.parse(input)
    const entry = this.entry(bounds.binding)
    this.lifecycle.require(bounds.binding)
    if (bounds.revision <= entry.revision) return false
    const wasActive = entry.active
    entry.revision = bounds.revision
    entry.visible = bounds.visible
    entry.active = bounds.active && bounds.visible
    if (wasActive && !entry.active) this.deps.embedder.focus()
    // DOM owns webview positioning/clip; no native setBounds or focus-on-load.
    return true
  }
  typed(node: PortalNode): boolean { return this.entries.get(nodeKey(node))?.typed ?? false }
  guest(binding: PortalBinding): WebContents {
    this.lifecycle.require(binding)
    return this.entry(binding).guest!
  }
  targetChanged(binding: PortalBinding): PortalBinding {
    const entry = this.entry(binding)
    this.lifecycle.require(binding)
    entry.binding = this.lifecycle.changeGeneration(binding)
    return { ...entry.binding }
  }
  destroy(binding: PortalBinding): void {
    const entry = this.entries.get(nodeKey(binding))
    if (!entry || entry.binding.instance !== binding.instance || entry.binding.generation !== binding.generation) return
    this.entries.delete(nodeKey(binding))
    for (const dispose of entry.dispose.splice(0)) dispose()
    this.cancelDownloads(entry.binding)
    this.lifecycle.destroy(entry.binding)
    if (entry.guest && !entry.guest.isDestroyed()) entry.guest.close()
  }
  close = (): void => {
    if (this.closing) return
    this.closing = true
    for (const entry of [...this.entries.values()]) this.destroy(entry.binding)
    if (!this.deps.attach) this.attach.close()
    this.deps.embedder.removeListener('destroyed', this.close)
    for (const { dispose } of this.sessions.values()) dispose()
    this.sessions.clear()
  }
}

function isAbortedLoad(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    ('errno' in error && error.errno === -3 || 'code' in error && error.code === 'ERR_ABORTED')
}
