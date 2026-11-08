import { COMPONENT_PREVIEW_SENDER, ComponentHandshake, StudioPreviewGrant, StudioPreviewHello, StudioPreviewMessage, StudioPreviewReserve, type ComponentBinding, type ComponentChanged, type ComponentLogLevel } from '../../../packages/protocol/components'
import type { ComponentInbox } from './messages'
import type { StudioPreviewStatus } from '../../../packages/protocol'
import type { z } from 'zod'
import type { ComponentBridge, ComponentInstance } from './bridge'
import type { ComponentPackage } from './packages'
import { ComponentMemoryStorage } from './storage'
import { asked, grants, sameInstance } from '../wiring/component-grants'

// One preview session per window (§6.4 §12): from the studio's first reservation for a (project, component) until the
// studio ends it (destroy), the project closes, the window closes, the component is replaced or deleted, or a
// reservation for another project or component begins another. Its grants and storage live here, in memory only;
// reserving again for the same pair (the studio saved a file: the hash may change) keeps them, so saving never loops
// the permission dialog. Never written to SQLite.
type Session = { workspaceId: string; componentId: string; instance?: string; grants: Map<string, boolean>; storage: ComponentMemoryStorage }
type Watch = (root: string, node: z.infer<typeof ComponentChanged>['node'], changed: (event: z.infer<typeof ComponentChanged>) => void, invalidate: () => void) => () => void

export class ComponentPreviews {
  private session?: Session
  // Every preview instance this window ever had: such a binding is never judged by the persisted decisions, even once
  // its instance is gone (then nothing is allowed).
  private issued = new Set<string>()
  private watcher?: { instance: string; stop(): void }
  private epoch = 0
  // Instances ended by the studio's own flow (a new reservation, destroy, the package's files): no revoked event.
  private expected = new Set<string>()
  constructor(private deps: {
    bridge: ComponentBridge
    embedder: () => number
    // An open project (component_not_found otherwise), checked before and after the package is read.
    workspace: (workspaceId: string) => void
    // A valid user or factory package now (loadInstalledPackage, the factory wins an id).
    load: (componentId: string) => Promise<ComponentPackage>
    gate: { ticket(componentId: string): number; valid(componentId: string, ticket: number): boolean }
    watch: Watch
    send: (channel: string, value: unknown) => void
    router?: { grantChanged(instance: string, capability: string): void }
    // v1.3: the router's inbox; the test route sends only to this window's live preview (kind 'preview').
    messages?: Pick<ComponentInbox, 'send'>
    http?: { cancelSecret(target: { componentId: string; workspaceId: string; manifestHash?: string; instance?: string }, key: string, reason: 'component_permission_denied'): void }
    closed: () => boolean
    now?: () => number
  }) {}
  is(binding: Pick<ComponentBinding, 'instance'>) {
    return this.issued.has(binding.instance)
  }
  // The live preview instance with exactly this identity, and its session.
  private live(binding: ComponentBinding) {
    const value = this.deps.bridge.preview(binding.instance)
    if (!value || !sameInstance(value.binding, binding) || !this.session || this.session.instance !== binding.instance) return undefined
    return { value, session: this.session }
  }
  permits(binding: ComponentBinding, capability: string) {
    const live = this.live(binding)
    return !!live && asked(live.value.pkg.manifest).includes(capability) && live.session.grants.get(capability) === true
  }
  storage(binding: ComponentBinding) {
    return this.live(binding)?.session.storage
  }
  private current() {
    const value = this.deps.bridge.previewOf(this.deps.embedder())
    if (!value || !this.session || this.session.instance !== value.binding.instance) throw new Error('component_not_found')
    return value
  }
  private end(instance: string) {
    this.expected.add(instance)
    try { this.deps.bridge.destroy(instance) } finally { this.expected.delete(instance) }
  }
  private stopWatcher() {
    this.watcher?.stop()
    this.watcher = undefined
  }
  // The bridge ended a preview instance: unless the studio's own flow did, the studio is told (Desconectado).
  destroyed(binding: ComponentBinding) {
    if (!this.expected.has(binding.instance)) this.deps.send('studio:preview-revoked', { instance: binding.instance })
  }
  log(binding: ComponentBinding, level: ComponentLogLevel, text: string) {
    if (!this.live(binding)) return
    this.deps.send('studio:preview-log', { instance: binding.instance, level, text, at: (this.deps.now ?? Date.now)() })
  }
  escape(binding: ComponentBinding) {
    if (this.live(binding)) this.deps.send('studio:preview-escape', { instance: binding.instance })
  }
  async reserve(input: unknown) {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const parsed = StudioPreviewReserve.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    const { workspaceId, componentId } = parsed.data
    const mine = ++this.epoch
    this.deps.workspace(workspaceId)
    const ticket = this.deps.gate.ticket(componentId)
    const pkg = await this.deps.load(componentId).catch(() => { throw new Error('component_manifest_invalid') })
    if (this.deps.closed() || this.epoch !== mine || !this.deps.gate.valid(componentId, ticket)) throw new Error('component_document_changed')
    this.deps.workspace(workspaceId)
    if (pkg.manifest.id !== componentId) throw new Error('component_manifest_invalid')
    // reservePreview would end the previous instance itself; ended here first, as the studio's own flow.
    this.stopWatcher()
    const previous = this.deps.bridge.previewOf(this.deps.embedder())
    if (previous) this.end(previous.binding.instance)
    if (!this.session || this.session.workspaceId !== workspaceId || this.session.componentId !== componentId) {
      this.session?.storage.clear()
      this.session = { workspaceId, componentId, grants: new Map(), storage: new ComponentMemoryStorage() }
    }
    const reservation = this.deps.bridge.reservePreview(workspaceId, pkg, this.deps.embedder())
    const instance = reservation.binding.instance
    this.issued.add(instance)
    this.session.instance = instance
    this.watcher = {
      instance,
      stop: this.deps.watch(pkg.root, { workspaceId, nodeId: reservation.binding.nodeId }, change => this.deps.send('studio:preview-changed', { instance, reason: change.reason }), () => this.end(instance))
    }
    return { instance, src: reservation.src }
  }
  private owned(instance: unknown): ComponentInstance {
    const value = typeof instance === 'string' ? this.deps.bridge.preview(instance) : undefined
    if (!value || value.embedder !== this.deps.embedder() || this.session?.instance !== value.binding.instance) throw new Error('component_handshake_failed')
    return value
  }
  hello(input: unknown) {
    const parsed = StudioPreviewHello.safeParse(input)
    if (!parsed.success) throw new Error('component_handshake_failed')
    this.owned(parsed.data.instance)
    return this.deps.bridge.hello(this.deps.embedder(), parsed.data.instance)
  }
  echo(input: unknown) {
    const message = ComponentHandshake.safeParse(input)
    if (!message.success) throw new Error('component_handshake_failed')
    const value = this.owned(message.data.instance)
    // The frame main bound at the authorized navigation, never one the renderer names.
    this.deps.bridge.echo(this.deps.embedder(), value.frame!, message.data)
  }
  // The studio closes its preview: the instance and the whole session (grants, storage) end.
  destroy() {
    this.epoch++
    this.stopWatcher()
    const value = this.deps.bridge.previewOf(this.deps.embedder())
    if (value) this.end(value.binding.instance)
    this.session?.storage.clear()
    this.session = undefined
  }
  // Ended outside the studio's flow (project closed or removed, component replaced or deleted): the studio is told.
  private abandon(event: 'studio:preview-revoked' | 'studio:preview-changed') {
    const instance = this.session?.instance
    this.epoch++
    this.stopWatcher()
    const value = this.deps.bridge.previewOf(this.deps.embedder())
    if (value) this.end(value.binding.instance)
    this.session?.storage.clear()
    this.session = undefined
    if (instance) this.deps.send(event, event === 'studio:preview-changed' ? { instance, reason: 'manifest' } : { instance })
  }
  workspaceClosed(workspaceId: string) {
    if (this.session?.workspaceId === workspaceId) this.abandon('studio:preview-revoked')
  }
  componentInvalidated(componentId: string) {
    if (this.session?.componentId === componentId) this.abandon('studio:preview-changed')
  }
  status(): StudioPreviewStatus {
    const value = this.current(), manifest = value.pkg.manifest
    const saved = [...this.session!.grants].map(([capability, allowed]) => ({ capability, allowed }))
    return { instance: value.binding.instance, workspaceId: value.binding.workspaceId, componentId: value.binding.componentId, name: manifest.name, grants: grants(manifest, saved) }
  }
  // A session grant (memory only): only a capability the live instance's manifest asks for. Revoking one cuts that
  // instance's calls of its class; revoking secret:<key> also ends its calls carrying that key.
  grant(input: unknown) {
    const parsed = StudioPreviewGrant.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    const value = this.current(), { capability, allowed } = parsed.data
    if (!asked(value.pkg.manifest).includes(capability)) throw new Error('component_permission_denied')
    this.session!.grants.set(capability, allowed)
    this.deps.router?.grantChanged(value.binding.instance, capability)
    if (!allowed && capability.startsWith('secret:')) this.deps.http?.cancelSecret(value.binding, capability.slice(7), 'component_permission_denied')
    return this.status()
  }
  // v1.3 (plan decision 7): Enviar mensagem de teste. Only this window's live preview, named by the studio and checked
  // against the session; the inbox then requires a preview connection with that exact binding, so this route never
  // reaches a card. The sender is the reserved test one, never a real agent's. Same rules as an agent's message.
  message(input: unknown) {
    const parsed = StudioPreviewMessage.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    const value = this.current()
    if (value.binding.instance !== parsed.data.instance) throw new Error('component_document_changed')
    if (!this.deps.messages) throw new Error('component_not_found')
    return this.deps.messages.send(value.binding, 'preview', COMPONENT_PREVIEW_SENDER, { kind: parsed.data.kind, data: parsed.data.data })
  }
  // The window or the app closes: the same end as destroy, without telling the studio.
  close() {
    this.destroy()
  }
}
// The studio:preview-* IPC (main frame only, no proof): every error a closed code.
export function previewHandlers(previews: ComponentPreviews) {
  const guard = <A extends unknown[], R>(run: (...args: A) => R | Promise<R>) => async (...args: A) => {
    try { return await run(...args) } catch (error) {
      throw new Error(error instanceof Error && /^component_[a-z_]+$/.test(error.message) ? error.message : 'component_protocol_invalid')
    }
  }
  return {
    'studio:preview-reserve': guard((input: unknown) => previews.reserve(input)),
    'studio:preview-hello': guard((input: unknown) => previews.hello(input)),
    'studio:preview-echo': guard((input: unknown) => { previews.echo(input) }),
    'studio:preview-destroy': guard(() => { previews.destroy() }),
    'studio:preview-grant': guard((input: unknown) => previews.grant(input)),
    'studio:preview-status': guard(() => previews.status()),
    'studio:preview-message': guard((input: unknown) => previews.message(input))
  }
}
