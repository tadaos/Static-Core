import { COMPONENT_EXPOSE_MESSAGE_BYTES, COMPONENT_MESSAGE_ENVELOPE_BYTES, ComponentReadError, ComponentRequest, type ComponentBinding, type ComponentReadCapability, type ComponentDecisionKey } from '../../../packages/protocol/components'
import type { ComponentManifest } from '../../../packages/protocol/components'
import type { ComponentReadApi } from './api'
import type { ComponentInstanceKind } from './bridge'
import { ComponentExposed } from './exposed'
import { ComponentInbox } from './messages'

// 'message' is only a subscription (the connection listens); it never has a snapshot to emit.
type Topic = 'theme' | 'agents' | 'workspace' | 'settings' | 'usage' | 'readers' | 'actions' | 'git'
type Subscription = Topic | 'message'
type Connection = {
  binding: ComponentBinding
  manifest: ComponentManifest
  kind: ComponentInstanceKind
  send: (message: unknown) => void
  alive: () => boolean
  inflight: Map<string, { controller: AbortController, capability?: ComponentReadCapability | 'http:*' }>
  seen: Map<string, number>
  subscriptions: Set<Subscription>
  timers: Map<Topic, ReturnType<typeof setTimeout>>
  count: number
  window: number
  seq: number
  abort: AbortController
  // v1.5 (U3): on screen as the host's renderer says (never the iframe), and the usage service's retain it holds.
  visible: boolean
  usageRelease?: () => void
  // v2 V1: the readers count last sent (a layout save that keeps it sends nothing); reset by a new on('readers').
  readers?: number
  // GT2: whether this connection holds a git watch (card, visible, on('git'), grant) and the last 'git' value sent.
  gitWanted?: boolean
  gitSent?: string
}
export type ComponentUsageInterest = { retain(): () => void }
export class ComponentRouter {
  private connections = new Map<string, Connection>()
  // v1.2: what each connection published (staticcore.expose); its lifetime is exactly the connection's.
  readonly exposed: ComponentExposed
  // v1.3: messages to a live connection (component.send, the studio's test route); counters cleared at detach.
  readonly messages: ComponentInbox
  // listeningChanged (v1.3, Agentes): a connection's on('message') started or stopped (only on the transition), so the
  // user's open view of that card can say whether it is receiving; detach is told by exposed's close.
  constructor(private api: ComponentReadApi, private now = Date.now, exposed?: ComponentExposed, private listeningChanged?: (binding: ComponentBinding, kind: ComponentInstanceKind) => void) {
    this.exposed = exposed ?? new ComponentExposed({ now })
    this.messages = new ComponentInbox({ now, target: instance => this.target(instance) })
    this.api.gitListener = instance => this.notifyInstance(instance, 'git')
    this.api.gitRouter = {
      abort: (instance, except) => {
        const connection = this.connections.get(instance)
        if (!connection) return
        for (const [id, other] of connection.inflight) if (id !== except && other.capability === 'git') other.controller.abort('component_document_changed')
      },
      live: binding => {
        const connection = this.connections.get(binding.instance)
        return !!connection && this.active(connection) && connection.binding.generation === binding.generation && this.allowed(connection, 'git')
      }
    }
  }
  // The live connection of an instance as the inbox sees it: listening is this connection's own on('message').
  private target(instance: string) {
    const connection = this.connections.get(instance)
    if (!connection || !this.active(connection)) return
    return {
      binding: connection.binding, kind: connection.kind, manifest: connection.manifest,
      listening: () => this.active(connection) && connection.subscriptions.has('message'),
      post: (value: unknown) => {
        if (!this.active(connection)) throw new Error('component_document_changed')
        this.send(connection, { version: 1, kind: 'event', event: 'message', seq: connection.seq + 1, value }, COMPONENT_MESSAGE_ENVELOPE_BYTES)
        connection.seq++
      }
    }
  }
  attach(binding: ComponentBinding, manifest: ComponentManifest, send: (message: unknown) => void, alive: () => boolean, kind: ComponentInstanceKind = 'card') {
    this.detach(binding.instance)
    const connection: Connection = { binding, manifest, kind, send, alive, inflight: new Map(), seen: new Map(), subscriptions: new Set(), timers: new Map(), count: 0, window: this.now(), seq: 0, abort: new AbortController(), visible: false }
    this.connections.set(binding.instance, connection)
    this.exposed.open(binding, kind)
  }
  detach(instance: string) {
    const connection = this.connections.get(instance)
    if (!connection) return
    this.connections.delete(instance)
    connection.usageRelease?.()
    connection.usageRelease = undefined
    if (connection.gitWanted) { connection.gitWanted = false; this.api.gitInterest(connection.binding, false) }
    this.exposed.close(instance)
    this.messages.forget(instance)
    connection.abort.abort('component_document_changed')
    for (const timer of connection.timers.values()) clearTimeout(timer)
    this.api.git.forget(instance)
  }
  private active(connection: Connection) {
    return this.connections.get(connection.binding.instance) === connection && connection.alive()
  }
  private capability(request: ComponentRequest): ComponentReadCapability | undefined {
    if (request.method === 'agents.context') return 'context'
    if (request.method.startsWith('agents.')) return 'agents'
    if (request.method.startsWith('git.')) return 'git'
    if (request.method.startsWith('storage.')) return 'storage'
    if (request.method.startsWith('usage.')) return 'usage'
    if (request.method.startsWith('dispatch.')) return 'dispatch'
    if (request.method.startsWith('notes.')) return 'notes'
    if (request.method === 'on' && request.params.event === 'agents') return 'agents'
    if (request.method === 'on' && request.params.event === 'usage') return 'usage'
    if (request.method === 'on' && request.params.event === 'git') return 'git'
  }
  private allowed(connection: Connection, capability?: ComponentReadCapability) {
    if (!capability) return true
    return connection.manifest.requests[capability] === true && this.api.permits(connection.binding, capability)
  }
  private send(connection: Connection, message: unknown, max = 65536) {
    if (!this.active(connection)) return
    if (Buffer.byteLength(JSON.stringify(message)) > max) throw new Error('component_limit_exceeded')
    connection.send(message)
  }
  async receive(instance: string, input: unknown) {
    const connection = this.connections.get(instance)
    if (!connection || !this.active(connection)) return
    // Validate only plain structured-clone data. No renderer-supplied binding is accepted.
    let request: ComponentRequest
    try {
      const bytes = Buffer.byteLength(JSON.stringify(input))
      if (bytes > 2097152) throw new Error()
      request = ComponentRequest.parse(input)
      if (request.method === 'expose' ? bytes > COMPONENT_EXPOSE_MESSAGE_BYTES : !request.method.startsWith('storage.') && request.method !== 'http.request' && bytes > 65536) throw new Error()
      if (request.method.startsWith('storage.') && bytes > 270336) throw new Error()
    } catch {
      this.detach(instance)
      return false
    }
    const respond = (result: unknown, max?: number) => this.send(connection, { version: 1, kind: 'response', requestId: request.requestId, result }, max)
    for (const [id, expires] of connection.seen) {
      if (expires < this.now() && !connection.inflight.has(id)) connection.seen.delete(id)
    }
    if (this.now() - connection.window >= 1000) {
      connection.window = this.now()
      connection.count = 0
    }
    if (connection.seen.has(request.requestId)) {
      this.detach(instance)
      return false
    }
    // expose/unexpose have their own rate in the exposed state (excess dropped, no error), outside the common 30/s.
    const exposing = request.method === 'expose' || request.method === 'unexpose'
    if ((!exposing && ++connection.count > 30) || connection.inflight.size >= 16 || connection.seen.size >= 4096) {
      respond({ ok: false, code: 'component_busy' })
      return true
    }
    connection.seen.set(request.requestId, this.now() + 60000)
    const capability = this.capability(request)
    const mutable = ['storage.set', 'storage.remove', 'http.request', 'jira.search', 'actions.propose'].includes(request.method)
    const network = request.method === 'http.request' || request.method === 'jira.search'
    const controller = new AbortController()
    connection.inflight.set(request.requestId, { controller, capability: network ? 'http:*' : capability })
    let invoked = false
    let completed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new AbortController()
    const signal = AbortSignal.any([connection.abort.signal, controller.signal, deadline.signal])
    let onAbort: (() => void) | undefined
    try {
      if (!this.allowed(connection, capability)) throw new Error('component_permission_denied')
      let value: unknown
      if (request.method === 'on' || request.method === 'off') {
        const listened = connection.subscriptions.has('message')
        if (request.method === 'off') connection.subscriptions.delete(request.params.event)
        else connection.subscriptions.add(request.params.event)
        if (request.params.event === 'readers') connection.readers = undefined
        if (request.params.event === 'git') { connection.gitSent = undefined; this.interest(connection) }
        if (listened !== connection.subscriptions.has('message')) this.listeningChanged?.(connection.binding, connection.kind)
        value = null
      } else if (request.method === 'expose') {
        value = this.exposed.expose(connection.binding, request.params.key, request.params.value)
      } else if (request.method === 'unexpose') {
        value = this.exposed.unexpose(connection.binding, request.params.key)
      } else if (request.method === 'expose.list') {
        value = this.exposed.list(connection.binding)
      } else {
        invoked = true
        value = await Promise.race([
          this.api.invoke(connection.binding, request, signal, connection.manifest),
          new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(new Error(signal.reason === 'component_permission_denied' ? 'component_permission_denied' : 'component_document_changed'))
            if (signal.aborted) onAbort()
            else signal.addEventListener('abort', onAbort, { once: true })
          }),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(new Error('component_timeout'))
              deadline.abort('component_timeout')
            }, network || request.method === 'actions.propose' ? 16000 : 10000)
          })
        ])
      }
      completed = true
      if (!this.active(connection)) return true
      if (controller.signal.aborted) throw new Error('component_permission_denied')
      if (!this.allowed(connection, capability)) throw new Error('component_permission_denied')
      // workspace.info can lose git permission during an await; rebuild instead of leaking cwd.
      if (request.method === 'workspace.info' && !this.allowed(connection, 'git')) {
        const workspace = this.api.workspace(connection.binding)
        value = { id: workspace.id, name: workspace.name.slice(0, 128) }
      }
      respond({ ok: true, value, ...(mutable ? { mayHaveActed: true } : {}) }, request.method === 'http.request' ? 7 * 1024 * 1024 : request.method.startsWith('git.') ? 1024 * 1024 : request.method === 'storage.get' ? 270336 : request.method === 'actions.propose' ? 69632 : 65536)
      if (request.method === 'on' && request.params.event !== 'message') this.notify(connection.binding.workspaceId, request.params.event, request.params.event === 'settings' ? connection.binding.componentId : undefined)
    } catch (error) {
      const code = ComponentReadError.safeParse((error as Error)?.message)
      try {
        const effect = (error as { mayHaveActed?: unknown })?.mayHaveActed
        respond({ ok: false, code: code.success ? code.data : 'component_transport_failed', ...(mutable ? { mayHaveActed: typeof effect === 'boolean' ? effect : completed || (network || request.method === 'actions.propose' && signal.aborted) && invoked } : {}) })
      } catch {
        this.detach(instance)
      }
    } finally {
      clearTimeout(timer)
      if (onAbort) signal.removeEventListener('abort', onAbort)
      connection.inflight.delete(request.requestId)
    }
    return true
  }
  // componentId narrows to one component's instances (settings are per component and workspace).
  notify(workspaceId: string, topic: Topic, componentId?: string) {
    for (const connection of this.connections.values()) {
      if (connection.binding.workspaceId !== workspaceId || !connection.subscriptions.has(topic)) continue
      if (componentId !== undefined && connection.binding.componentId !== componentId) continue
      clearTimeout(connection.timers.get(topic))
      connection.timers.set(topic, setTimeout(() => { void this.emit(connection, topic) }, 100))
    }
  }
  // v2 V1 (§20): the workspace's layout was saved (an edge or a terminal card added or removed): its subscribed
  // instances get the readers count again, sent only when it changed.
  readersChanged(workspaceId: string) {
    this.notify(workspaceId, 'readers')
    // GT2: a bound terminal unlinked or moved ends that card's binding (its 'git' event carries the new target).
    this.api.gitRecheck(workspaceId)
  }
  // GT2: the workspace's folder (or state) changed: cards on the default binding move to the new folder through the
  // same rebind (generation, aborts, watch).
  workspaceChanged(workspaceId: string) {
    this.api.gitRecheck(workspaceId)
  }
  // GT2: one instance's topic (the git watch hub says whose state changed). 'git' goes only to a connection that
  // holds the watch interest (live card, visible, on('git'), grant).
  notifyInstance(instance: string, topic: Topic) {
    const connection = this.connections.get(instance)
    if (!connection || !connection.subscriptions.has(topic)) return
    if (topic === 'git' && !connection.gitWanted) return
    clearTimeout(connection.timers.get(topic))
    connection.timers.set(topic, setTimeout(() => { void this.emit(connection, topic) }, 100))
  }
  // v2 V3 (§22): a receipt of this workspace changed; each subscribed instance gets its own card's receipts.
  actionsChanged(workspaceId: string) {
    this.notify(workspaceId, 'actions')
  }
  // The user saved this component's settings in this workspace (host IPC): its instances there get a fresh snapshot.
  settingsChanged(workspaceId: string, componentId: string) {
    this.notify(workspaceId, 'settings', componentId)
  }
  // v1.5 (U3): the usage service reads only while some card holds a retain: a live card instance (never the studio's
  // preview) whose manifest asks for usage, with the grant, on screen as the host's renderer reports it.
  private usageInterest?: ComponentUsageInterest
  useUsage(interest: ComponentUsageInterest) {
    this.usageInterest = interest
    for (const connection of this.connections.values()) this.interest(connection)
  }
  /** The host's renderer says whether this card instance is on screen (viewport, active workspace, window shown). */
  cardVisible(instance: string, visible: boolean) {
    const connection = this.connections.get(instance)
    if (!connection || connection.kind !== 'card') return false
    connection.visible = visible
    this.interest(connection)
    return true
  }
  private interest(connection: Connection) {
    const want = !!this.usageInterest && connection.kind === 'card' && connection.visible && this.active(connection) && this.allowed(connection, 'usage')
    if (want && !connection.usageRelease) connection.usageRelease = this.usageInterest!.retain()
    else if (!want && connection.usageRelease) { connection.usageRelease(); connection.usageRelease = undefined }
    // GT2: the git watch is held by a live card instance on screen that listens to 'git' and has the git grant.
    const git = connection.kind === 'card' && connection.visible && this.active(connection) && connection.subscriptions.has('git') && this.allowed(connection, 'git')
    if (git !== !!connection.gitWanted) {
      connection.gitWanted = git
      this.api.gitInterest(connection.binding, git)
    }
  }
  // v1.5: the usage service's state changed (one per app): every subscribed instance with the grant gets a snapshot.
  usageChanged() {
    for (const workspaceId of new Set([...this.connections.values()].map(value => value.binding.workspaceId))) this.notify(workspaceId, 'usage')
  }
  themeChanged() {
    // One process-wide theme, including live instances in hidden workspaces.
    for (const workspaceId of new Set([...this.connections.values()].map(value => value.binding.workspaceId))) this.notify(workspaceId, 'theme')
  }
  decisionChanged(key: ComponentDecisionKey) {
    for (const connection of this.connections.values()) {
      const binding = connection.binding
      if (binding.workspaceId !== key.workspaceId || binding.componentId !== key.componentId || binding.manifestHash !== key.manifestHash) continue
      this.cut(connection, key.capability)
      this.interest(connection)
    }
    this.notify(key.workspaceId, 'agents')
    this.notify(key.workspaceId, 'workspace')
  }
  // §6.4 §12: a studio preview session's grant changed (memory only): the same cut and notifications, for that instance.
  grantChanged(instance: string, capability: string) {
    const connection = this.connections.get(instance)
    if (!connection) return
    this.cut(connection, capability)
    this.interest(connection)
    this.notify(connection.binding.workspaceId, 'agents')
    this.notify(connection.binding.workspaceId, 'workspace')
  }
  // A capability no longer allowed ends this connection's calls of that class (http:<origin> → every http call).
  private cut(connection: Connection, asked: string) {
    if (this.api.permits(connection.binding, asked)) return
    const capability = asked.startsWith('http:') ? 'http:*' : asked
    for (const request of connection.inflight.values()) {
      if (request.capability === capability) request.controller.abort('component_permission_denied')
    }
  }
  private async emit(connection: Connection, topic: Topic) {
    const capability = topic === 'agents' ? 'agents' : topic === 'usage' ? 'usage' : topic === 'git' ? 'git' : undefined
    // GT2: 'git' only to a card that still holds the watch interest, checked before and after the snapshot.
    const interested = () => topic !== 'git' || (!!connection.gitWanted && connection.kind === 'card' && connection.visible)
    try {
      if (!this.active(connection) || !connection.subscriptions.has(topic) || !this.allowed(connection, capability) || !interested()) return
      let value = await this.api.snapshot(connection.binding, topic, connection.manifest)
      if (!this.active(connection) || !connection.subscriptions.has(topic) || !this.allowed(connection, capability) || !interested()) return
      if (topic === 'workspace' && !this.allowed(connection, 'git')) {
        const workspace = this.api.workspace(connection.binding)
        value = { id: workspace.id, name: workspace.name.slice(0, 128) }
      }
      if (topic === 'readers') {
        const count = (value as { count: number }).count
        if (connection.readers === count) return
        connection.readers = count
      }
      if (topic === 'git') {
        const sent = JSON.stringify(value)
        if (connection.gitSent === sent) return
        connection.gitSent = sent
      }
      this.send(connection, { version: 1, kind: 'event', event: topic, seq: ++connection.seq, value })
    } catch {
      // A revoked/closed workspace must never publish stale data or an unhandled rejection.
    }
  }
  close() {
    for (const instance of this.connections.keys()) this.detach(instance)
    this.api.gitWatch.close()
  }
}
