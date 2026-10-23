import { randomBytes, randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentHandshake, ComponentEscape } from '../../../packages/protocol/components'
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
export type ComponentInstance = {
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
}
export class ComponentBridge {
  private instances = new Map<string, ComponentInstance>()
  private generations = new Map<string, number>()
  constructor(private deps: {
    now?: () => number
    channel: () => { port1: ComponentPort, port2: ComponentPort }
    transfer: (embedder: number, message: { kind: 'component:port', binding: ComponentBinding, frame: ComponentFrame }, port: ComponentPort) => void
    escape: (binding: ComponentBinding) => void
    destroyed?: (binding: ComponentBinding) => void
    router?: ComponentRouter
  }) {}
  reserve(workspaceId: string, nodeId: string, pkg: ComponentPackage, embedder: number) {
    for (const value of this.instances.values()) {
      if (value.binding.workspaceId === workspaceId && value.binding.nodeId === nodeId) this.destroy(value.binding.instance)
    }
    const key = `${workspaceId}:${nodeId}`
    const generation = (this.generations.get(key) ?? 0) + 1
    this.generations.set(key, generation)
    const binding = ComponentBinding.parse({ workspaceId, nodeId, componentId: pkg.manifest.id, manifestHash: pkg.manifestHash, instance: randomUUID(), generation })
    const token = randomBytes(32).toString('hex')
    const value: ComponentInstance = { binding, pkg, token, nonce: randomBytes(32).toString('hex'), expires: this.now() + 5000, embedder, loaded: false, connected: false, bytes: 0 }
    this.instances.set(binding.instance, value)
    return { binding, src: `stcore-component://${binding.instance}/index.html?token=${token}` }
  }
  get(instance: string) {
    return this.instances.get(instance)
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
    const destroyed = () => {
      for (const value of this.instances.values()) {
        if (value.embedder === contents.id) this.destroy(value.binding.instance)
      }
    }
    contents.on('will-frame-navigate', navigate)
    contents.on('destroyed', destroyed)
    return () => {
      contents.removeListener('will-frame-navigate', navigate)
      contents.removeListener('destroyed', destroyed)
      destroyed()
    }
  }
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  // Called synchronously from the window's will-frame-navigate listener.
  navigate(embedder: number, frame: ComponentFrame, url: string) {
    for (const value of this.instances.values()) {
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
    return { version: 1 as const, kind: 'hello' as const, instance, nonce: value.nonce }
  }
  echo(embedder: number, frame: ComponentFrame, input: unknown) {
    const message = ComponentHandshake.parse(input)
    const value = this.get(message.instance)
    if (!value || value.embedder !== embedder || !value.loaded || value.connected || this.now() > value.expires || message.nonce !== value.nonce) throw new Error('component_handshake_failed')
    if (!value.frame || Object.keys(frame).some(key => frame[key as keyof ComponentFrame] !== value.frame![key as keyof ComponentFrame])) throw new Error('component_document_changed')
    const { port1, port2 } = this.deps.channel()
    value.connected = true
    value.nonce = ''
    value.port = port1
    this.deps.router?.attach(value.binding, value.pkg.manifest, message => port1.postMessage(message), () => this.get(value.binding.instance) === value && value.connected)
    port1.on('message', event => {
      if (this.get(message.instance) !== value) return
      if (event.ports?.length) {
        for (const port of event.ports) port.close()
        this.destroy(message.instance)
        return
      }
      if (ComponentEscape.safeParse(event.data).success) this.deps.escape(value.binding)
      else if (this.deps.router) {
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
  destroy(instance: string) {
    const value = this.get(instance)
    if (!value) return
    this.instances.delete(instance)
    this.deps.router?.detach(instance)
    value.port?.close()
    this.deps.destroyed?.(value.binding)
  }
  close() {
    for (const instance of this.instances.keys()) this.destroy(instance)
  }
}
