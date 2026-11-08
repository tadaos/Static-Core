import { randomBytes, randomUUID } from 'node:crypto'
import { COMPONENT_LOG_BYTES, COMPONENT_LOG_RATE, ComponentBinding, ComponentHandshake, ComponentEscape, ComponentLog, type ComponentLogLevel } from '../../../packages/protocol/components'
import type { ComponentPackage } from './packages'
import type { WebContents } from 'electron'
import type { ComponentRouter } from './router'

export interface ComponentPort {
  on(event: 'message', listener: (event: { data: unknown, ports?: ComponentPort[] }) => void): unknown
  postMessage(message: unknown): void
  start(): void
  close(): void
}
export type ComponentFrame = { frameTreeNodeId: number, processId: number, routingId: number }
// card: a canvas card's instance; preview: the studio's (§6.4 §12), one per window, its nodeId a random UUID that is no
// card's node. Both are served, bound and handshaken the same way; every caller that resolves an instance says which.
export type ComponentInstanceKind = 'card' | 'preview'
export type ComponentInstance = {
  kind: ComponentInstanceKind
  binding: ComponentBinding
  pkg: ComponentPackage
  token: string
  nonce: string
  expires: number
  frame?: ComponentFrame
  embedder: number
  loaded: boolean
  connected: boolean
  port?: ComponentPort
  bytes: number
  // preview only: the console lines accepted in the current second.
  logs: { window: number, count: number }
  // preview only (B1): the studio's draft text files this instance was created with, an immutable snapshot keyed by
  // the lower-case flat name (never component.json); the protocol serves them over the disk's, nothing else.
  draft?: ReadonlyMap<string, { data: Uint8Array, mime: string }>
}
// UTF-8 safe truncation to a byte budget.
export function truncateBytes(text: string, max: number) {
  if (Buffer.byteLength(text) <= max) return text
  let out = text.slice(0, max)
  while (Buffer.byteLength(out) > max) out = out.slice(0, -1)
  // Never end on half a surrogate pair.
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1)
  return out
}
export class ComponentBridge {
  private instances = new Map<string, ComponentInstance>()
  private previews = new Map<string, ComponentInstance>()
  private generations = new Map<string, number>()
  constructor(private deps: {
    now?: () => number
    channel: () => { port1: ComponentPort, port2: ComponentPort }
    transfer: (embedder: number, message: { kind: 'component:port', binding: ComponentBinding, frame: ComponentFrame }, port: ComponentPort) => void
    escape: (binding: ComponentBinding, kind: ComponentInstanceKind) => void
    destroyed?: (binding: ComponentBinding, kind: ComponentInstanceKind) => void
    // A preview's console line, already truncated and rate limited.
    log?: (binding: ComponentBinding, level: ComponentLogLevel, text: string) => void
    router?: ComponentRouter
  }) {}
  private create(kind: ComponentInstanceKind, workspaceId: string, nodeId: string, generationKey: string, pkg: ComponentPackage, embedder: number) {
    const generation = (this.generations.get(generationKey) ?? 0) + 1
    this.generations.set(generationKey, generation)
    const binding = ComponentBinding.parse({ workspaceId, nodeId, componentId: pkg.manifest.id, manifestHash: pkg.manifestHash, instance: randomUUID(), generation })
    const token = randomBytes(32).toString('hex')
    const value: ComponentInstance = { kind, binding, pkg, token, nonce: randomBytes(32).toString('hex'), expires: this.now() + 5000, embedder, loaded: false, connected: false, bytes: 0, logs: { window: this.now(), count: 0 } }
    ;(kind === 'card' ? this.instances : this.previews).set(binding.instance, value)
    return { binding, src: `stcore-component://${binding.instance}/index.html?token=${token}` }
  }
  reserve(workspaceId: string, nodeId: string, pkg: ComponentPackage, embedder: number) {
    for (const value of this.instances.values()) {
      if (value.binding.workspaceId === workspaceId && value.binding.nodeId === nodeId) this.destroy(value.binding.instance)
    }
    return this.create('card', workspaceId, nodeId, `${workspaceId}:${nodeId}`, pkg, embedder)
  }
  // At most one preview per window: a new reservation ends the window's previous one first.
  reservePreview(workspaceId: string, pkg: ComponentPackage, embedder: number, draft?: ComponentInstance['draft']) {
    for (const value of this.previews.values()) if (value.embedder === embedder) this.destroy(value.binding.instance)
    const reservation = this.create('preview', workspaceId, randomUUID(), `preview:${embedder}`, pkg, embedder)
    if (draft?.size) this.previews.get(reservation.binding.instance)!.draft = draft
    return reservation
  }
  // Any live instance, card or preview (the protocol serves both the same way; the router answers both).
  get(instance: string) {
    return this.instances.get(instance) ?? this.previews.get(instance)
  }
  card(instance: string) {
    return this.instances.get(instance)
  }
  // The live card instances (never a preview): what the agents' component reads start from.
  cards() {
    return [...this.instances.values()]
  }
  preview(instance: string) {
    return this.previews.get(instance)
  }
  previewOf(embedder: number) {
    for (const value of this.previews.values()) if (value.embedder === embedder) return value
  }
  private all() {
    return [...this.instances.values(), ...this.previews.values()]
  }
  bindWindow(contents: WebContents) {
    const navigate = (event: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>) => {
      const frame = event.frame
      if (!frame) {
        event.preventDefault()
        return
      }
      const identity = { frameTreeNodeId: frame.frameTreeNodeId, processId: frame.processId, routingId: frame.routingId }
      if (!this.navigate(contents.id, identity, event.url)) event.preventDefault()
    }
    // will-frame-navigate does not fire for about:blank (Electron 44, the T8 gate): did-start-navigation does, for every
    // cross-document navigation. It cannot be prevented, so a bound frame starting one revokes its instance (the
    // document is gone, the protocol stops serving it); the navigations will-frame-navigate sees are still blocked.
    const started = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      const frame = event.frame
      if (!frame || event.isSameDocument || event.isMainFrame) return
      this.started(contents.id, { frameTreeNodeId: frame.frameTreeNodeId, processId: frame.processId, routingId: frame.routingId })
    }
    const destroyed = () => {
      for (const value of this.all()) {
        if (value.embedder === contents.id) this.destroy(value.binding.instance)
      }
    }
    contents.on('will-frame-navigate', navigate)
    contents.on('did-start-navigation', started)
    contents.on('destroyed', destroyed)
    return () => {
      contents.removeListener('will-frame-navigate', navigate)
      contents.removeListener('did-start-navigation', started)
      contents.removeListener('destroyed', destroyed)
      destroyed()
    }
  }
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  // A cross-document navigation started in a frame: the instance already bound to it ends. The first, authorized
  // navigation starts before its frame is bound (will-frame-navigate binds it), so it never matches.
  started(embedder: number, frame: ComponentFrame) {
    for (const value of this.all()) {
      if (value.embedder === embedder && value.frame?.frameTreeNodeId === frame.frameTreeNodeId) this.destroy(value.binding.instance)
    }
  }
  // Called synchronously from the window's will-frame-navigate listener.
  navigate(embedder: number, frame: ComponentFrame, url: string) {
    for (const value of this.all()) {
      if (value.embedder === embedder && value.frame?.frameTreeNodeId === frame.frameTreeNodeId) {
        this.destroy(value.binding.instance)
        return false
      }
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }
    const value = this.get(parsed.hostname)
    if (!value || value.embedder !== embedder || value.frame || this.now() > value.expires) return false
    if (parsed.protocol !== 'stcore-component:' || parsed.pathname !== '/index.html' || parsed.search !== `?token=${value.token}` || parsed.hash) return false
    value.frame = { ...frame }
    return true
  }
  hello(embedder: number, instance: string) {
    const value = this.get(instance)
    if (!value || value.embedder !== embedder || !value.frame || !value.loaded || value.connected || this.now() > value.expires) throw new Error('component_handshake_failed')
    return { version: 1 as const, kind: 'hello' as const, instance, nonce: value.nonce, ...(value.kind === 'preview' ? { preview: true as const } : {}) }
  }
  echo(embedder: number, frame: ComponentFrame, input: unknown) {
    const message = ComponentHandshake.parse(input)
    const value = this.get(message.instance)
    if (!value || value.embedder !== embedder || !value.loaded || value.connected || this.now() > value.expires || message.nonce !== value.nonce) throw new Error('component_handshake_failed')
    // The SDK echoes the hello as it came: preview exactly for a preview instance.
    if ((message.preview === true) !== (value.kind === 'preview')) throw new Error('component_handshake_failed')
    if (!value.frame || Object.keys(frame).some(key => frame[key as keyof ComponentFrame] !== value.frame![key as keyof ComponentFrame])) throw new Error('component_document_changed')
    const { port1, port2 } = this.deps.channel()
    value.connected = true
    value.nonce = ''
    value.port = port1
    this.deps.router?.attach(value.binding, value.pkg.manifest, message => port1.postMessage(message), () => this.get(value.binding.instance) === value && value.connected, value.kind)
    port1.on('message', event => {
      if (this.get(message.instance) !== value) return
      if (event.ports?.length) {
        for (const port of event.ports) port.close()
        this.destroy(message.instance)
        return
      }
      if (ComponentEscape.safeParse(event.data).success) this.deps.escape(value.binding, value.kind)
      else if ((event.data as { kind?: unknown } | null)?.kind === 'log' && ComponentLog.safeParse(event.data).success) {
        // Only a preview's console reaches the studio; a card's log line is ignored (its SDK never sends one).
        if (value.kind === 'preview') this.log(value, event.data as { level: ComponentLogLevel, text: string })
      } else if (this.deps.router) {
        void this.deps.router.receive(message.instance, event.data).then(accepted => {
          if (accepted === false) this.destroy(message.instance)
        }).catch(() => this.destroy(message.instance))
      } else this.destroy(message.instance)
    })
    port1.start()
    try {
      this.deps.transfer(embedder, { kind: 'component:port', binding: value.binding, frame: value.frame }, port2)
    } catch {
      port2.close()
      this.destroy(message.instance)
      throw new Error('component_transport_failed')
    }
  }
  // At most COMPONENT_LOG_RATE lines per second, each at most COMPONENT_LOG_BYTES; the rest is dropped silently.
  private log(value: ComponentInstance, line: { level: ComponentLogLevel, text: string }) {
    if (this.now() - value.logs.window >= 1000) value.logs = { window: this.now(), count: 0 }
    if (++value.logs.count > COMPONENT_LOG_RATE) return
    this.deps.log?.(value.binding, line.level, truncateBytes(line.text, COMPONENT_LOG_BYTES))
  }
  destroy(instance: string) {
    const value = this.get(instance)
    if (!value) return
    this.instances.delete(instance)
    this.previews.delete(instance)
    this.deps.router?.detach(instance)
    value.port?.close()
    this.deps.destroyed?.(value.binding, value.kind)
  }
  close() {
    for (const instance of [...this.instances.keys(), ...this.previews.keys()]) this.destroy(instance)
  }
}
