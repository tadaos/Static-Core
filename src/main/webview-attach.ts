import { randomBytes } from 'node:crypto'
import type { Session, WebContents, WebPreferences } from 'electron'

type Kind = 'portal' | 'file' | 'showcase'
type Host = Pick<WebContents, 'on' | 'removeListener'>
type Grant = {
  partition: string
  current(): boolean
  prepare(): Session
  attached(guest: WebContents): void
  rejected(): void
}
type Ticket = { kind: Kind; grant: Grant; expires: number; timer: NodeJS.Timeout }

// A window has a single will/did pair: Electron's second event does not carry the ticket.
export class WebviewAttach {
  private tickets = new Map<string, Ticket>()
  private pending?: { grant: Grant; session: Session }
  private closed = false

  constructor(private host: Host, private now = Date.now) {
    host.on('will-attach-webview', this.willAttach)
    host.on('did-attach-webview', this.didAttach)
    host.on('destroyed', this.close)
  }

  reserve(kind: Kind, grant: Grant) {
    for (const [token, ticket] of this.tickets) if (ticket.expires <= this.now()) this.reject(token, ticket)
    if (this.closed || [...this.tickets.values()].filter(ticket => ticket.kind === kind).length >= 100)
      throw new Error(kind + '_limit_exceeded')
    const token = randomBytes(32).toString('hex')
    const ticket: Ticket = { kind, grant, expires: this.now() + 30000, timer: setTimeout(() => this.reject(token, ticket), 30000) }
    ticket.timer.unref()
    this.tickets.set(token, ticket)
    return { token, src: 'about:blank#stcore-' + kind + '-' + token, cancel: () => this.take(token) }
  }

  private take(token: string): Ticket | undefined {
    const ticket = this.tickets.get(token)
    if (ticket) { clearTimeout(ticket.timer); this.tickets.delete(token) }
    return ticket
  }

  private reject(token: string, ticket: Ticket): void {
    if (this.tickets.get(token) === ticket) this.take(token)?.grant.rejected()
  }

  private willAttach = (event: { preventDefault(): void }, preferences: WebPreferences, params: Record<string, string>): void => {
    const match = /^about:blank#stcore-(portal|file|showcase)-([a-f0-9]{64})$/.exec(params.src ?? '')
    const candidate = match ? this.tickets.get(match[2]) : undefined
    const ticket = match && candidate?.kind === match[1] ? this.take(match[2]) : undefined
    if (!ticket || ticket.expires <= this.now() || !ticket.grant.current() || this.pending) {
      event.preventDefault()
      ticket?.grant.rejected()
      return
    }
    const { grant, kind } = ticket
    let session: Session
    try { session = grant.prepare() }
    catch {
      event.preventDefault()
      grant.rejected()
      return
    }
    delete preferences.preload
    delete preferences.additionalArguments
    delete params.preload
    delete params.allowpopups
    params.src = 'about:blank'
    params.partition = grant.partition
    Object.assign(preferences, {
      session, partition: grant.partition, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false, devTools: false, navigateOnDragDrop: false,
      backgroundThrottling: false
    })
    if (kind !== 'portal') {
      delete preferences.enableBlinkFeatures
      delete preferences.disableBlinkFeatures
      // A showcase page is an agent's own script: its alerts must not take the app's window. It keeps WebGL, which a
      // page design may draw with.
      Object.assign(preferences, { plugins: false, experimentalFeatures: false, ...(kind === 'showcase' ? { disableDialogs: true } : { webgl: false }) })
    }
    this.pending = { grant, session }
  }

  private didAttach = (_event: unknown, guest: WebContents): void => {
    const pending = this.pending
    this.pending = undefined
    if (!pending || !pending.grant.current() || guest.session !== pending.session) {
      guest.close()
      pending?.grant.rejected()
      return
    }
    try { pending.grant.attached(guest) }
    catch {
      if (!guest.isDestroyed()) guest.close()
      pending.grant.rejected()
    }
  }

  close = (): void => {
    if (this.closed) return
    this.closed = true
    this.host.removeListener('will-attach-webview', this.willAttach)
    this.host.removeListener('did-attach-webview', this.didAttach)
    this.host.removeListener('destroyed', this.close)
    for (const [token, ticket] of this.tickets) this.reject(token, ticket)
    this.pending?.grant.rejected()
    this.pending = undefined
  }
}
