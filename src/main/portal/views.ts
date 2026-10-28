import { randomBytes } from 'node:crypto'
import type { Session, WebContents, WebPreferences } from 'electron'
import { PortalAttachResult, PortalBounds, PortalErrorCode, PortalHistoryInput, PortalNavigateInput, PortalNode, type PortalBinding } from '../../../packages/protocol/portal'
import { PortalLifecycle, type PortalInvalidation } from './lifecycle'
import { PortalNavigation, persistedPortalUrl, publicPortalUrl } from './navigation'

type Entry = {
  binding: PortalBinding
  initialUrl?: string
  origin?: string
  guest?: WebContents
  session?: Session
  visible: boolean
  active: boolean
  revision: number
  navigationRevision: number
  dispose: Array<() => void>
}
type Ticket = { entry: Entry; expires: number }
export type PortalViewsDependencies = {
  embedder: Pick<WebContents, 'id' | 'on' | 'removeListener' | 'focus'>
  ownsNode(node: PortalNode): boolean
  sessionForPartition(partition: string): Session
  navigation: PortalNavigation
  lifecycle?: PortalLifecycle
  now?: () => number
  deactivate(node: PortalNode): void
  persistUrl(node: PortalNode, url: string): void
}
const nodeKey = (node: PortalNode) => `${node.workspaceId}:${node.portalId}`
const partitionFor = (node: PortalNode) => `persist:ws-${node.workspaceId}`

// Instantiated only by main for its trusted desktop WebContents; remote guests never call these methods.
export class PortalViews {
  readonly lifecycle: PortalLifecycle
  private entries = new Map<string, Entry>()
  private tokens = new Map<string, Ticket>()
  private sessions = new Map<Session, { workspaceId: string; dispose: () => void }>()
  private attaching?: Entry
  private closing = false
  private now: () => number
  constructor(private deps: PortalViewsDependencies) {
    this.lifecycle = deps.lifecycle ?? new PortalLifecycle()
    this.now = deps.now ?? Date.now
    deps.embedder.on('will-attach-webview', this.willAttach)
    deps.embedder.on('did-attach-webview', this.didAttach)
    deps.embedder.on('destroyed', this.close)
  }
  create(input: PortalNode, initialUrl?: string) {
    const node = PortalNode.parse(input)
    if (this.closing) throw new Error('portal_shutdown')
    if (!this.deps.ownsNode(node)) throw new Error('portal_forbidden')
    if (initialUrl !== undefined) PortalNavigateInput.parse({ ...node, url: initialUrl })
    const previous = this.entries.get(nodeKey(node))
    if (previous) this.destroy(previous.binding)
    for (const [token, ticket] of this.tokens) {
      if (ticket.expires <= this.now()) {
        this.tokens.delete(token)
        this.destroy(ticket.entry.binding)
      }
    }
    if (this.tokens.size >= 100) throw new Error('portal_limit_exceeded')
    const binding = this.lifecycle.create(node)
    const entry: Entry = { binding, initialUrl, visible: false, active: false, revision: -1, navigationRevision: 0, dispose: [] }
    this.entries.set(nodeKey(node), entry)
    const token = randomBytes(32).toString('hex')
    this.tokens.set(token, { entry, expires: this.now() + 30000 })
    return PortalAttachResult.parse({ binding, token, src: `about:blank#stcore-portal-${token}`, partition: partitionFor(node) })
  }
  private current(entry: Entry): boolean {
    return !this.closing && this.entries.get(nodeKey(entry.binding)) === entry && this.deps.ownsNode(entry.binding)
  }
  private willAttach = (event: { preventDefault(): void }, preferences: WebPreferences, params: Record<string, string>): void => {
    const match = /^about:blank#stcore-portal-([a-f0-9]{64})$/.exec(params.src ?? '')
    const ticket = match ? this.tokens.get(match[1]) : undefined
    if (match) this.tokens.delete(match[1])
    if (!ticket || ticket.expires <= this.now() || !this.current(ticket.entry) || this.attaching) {
      event.preventDefault()
      if (ticket) this.destroy(ticket.entry.binding)
      return
    }
    const entry = ticket.entry
    let session: Session
    try {
      session = this.deps.sessionForPartition(partitionFor(entry.binding))
      this.configureSession(session, entry.binding.workspaceId)
    } catch {
      event.preventDefault()
      this.destroy(entry.binding)
      return
    }
    delete preferences.preload
    delete preferences.additionalArguments
    delete params.preload
    delete params.allowpopups
    params.src = 'about:blank'
    params.partition = partitionFor(entry.binding)
    Object.assign(preferences, {
      partition: params.partition,
      session,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false
    })
    entry.session = session
    // Embedder must serialize pending webviews until attached/destroyed progress.
    // Never reuse this unpaired slot: did-attach carries no reservation token.
    this.attaching = entry
  }
  private didAttach = (_event: unknown, guest: WebContents): void => {
    const entry = this.attaching
    this.attaching = undefined
    if (!entry || !this.current(entry) || guest.session !== entry.session) {
      guest.close()
      if (entry) this.destroy(entry.binding)
      return
    }
    entry.guest = guest
    guest.setBackgroundThrottling(false)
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
    const download = (event: { preventDefault(): void }, _item: unknown, guest?: WebContents) => {
      event.preventDefault()
      permissionDenied(guest)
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
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        entry.active = false
        this.deps.embedder.focus()
        this.deps.deactivate(entry.binding)
      }
      if (input.key === 'F12' || input.control && input.shift && ['i', 'j', 'c'].includes(input.key.toLowerCase())) event.preventDefault()
    })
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
    for (const [token, ticket] of this.tokens) {
      if (ticket.entry === entry) this.tokens.delete(token)
    }
    for (const dispose of entry.dispose.splice(0)) dispose()
    this.lifecycle.destroy(entry.binding)
    if (entry.guest && !entry.guest.isDestroyed()) entry.guest.close()
  }
  close = (): void => {
    if (this.closing) return
    this.closing = true
    for (const entry of [...this.entries.values()]) this.destroy(entry.binding)
    this.tokens.clear()
    this.deps.embedder.removeListener('will-attach-webview', this.willAttach)
    this.deps.embedder.removeListener('did-attach-webview', this.didAttach)
    this.deps.embedder.removeListener('destroyed', this.close)
    for (const { dispose } of this.sessions.values()) dispose()
    this.sessions.clear()
  }
}

function isAbortedLoad(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    ('errno' in error && error.errno === -3 || 'code' in error && error.code === 'ERR_ABORTED')
}
