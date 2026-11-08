import { createHash } from 'node:crypto'
import path from 'node:path'
import { COMPONENT_PREVIEW_SENDER, ComponentHandshake, ComponentManifest, STUDIO_FILE_BYTES, STUDIO_FILES, STUDIO_PACKAGE_BYTES, StudioPreviewDraft, StudioPreviewDraftClear, StudioPreviewGrant, StudioPreviewHello, StudioPreviewMessage, StudioPreviewReserve, type ComponentBinding, type ComponentChanged, type ComponentLogLevel, type StudioFileInfo, type StudioPreviewDraftIssue, type StudioPreviewDraftResult } from '../../../packages/protocol/components'
import type { ComponentInbox } from './messages'
import type { StudioPreviewStatus } from '../../../packages/protocol'
import type { z } from 'zod'
import type { ComponentBridge, ComponentInstance } from './bridge'
import { types, type ComponentPackage } from './packages'
import { quota, studioFileKind, studioFileName } from './studio'
import { ComponentMemoryStorage } from './storage'
import { asked, grants, sameInstance } from '../wiring/component-grants'

const MANIFEST = 'component.json'
// B1 (decision 6): at most one draft replacement every 500 ms (2/s), whatever the renderer's debounce.
const DRAFT_INTERVAL = 500
const fail = (code: string): never => { throw new Error(code) }

// A preview session grant, with the terms it was given under: for secret:<key>, the manifest's whole declaration of
// that key (origins, header, format); for any other capability its name says everything. A draft or saved manifest
// that changes a secret's declaration does not inherit its grant: the studio asks again.
type Grant = { allowed: boolean, terms: string }
const terms = (manifest: ComponentManifest, capability: string) =>
  capability.startsWith('secret:') ? JSON.stringify((manifest.secrets ?? []).find(secret => secret.key === capability.slice(7)) ?? null) : ''
// B1: the studio's unsaved text buffers (flat name → UTF-8 bytes) and, when component.json is one of them, the draft
// manifest that governs the instance (hash, capabilities, session grants). Immutable once built.
type Draft = { files: ReadonlyMap<string, Buffer>, manifest?: { value: ComponentManifest, hash: string } }

// One preview session per window (§6.4 §12): from the studio's first reservation for a (project, component) until the
// studio ends it (destroy), the project closes, the window closes, the component is replaced or deleted, or a
// reservation for another project or component begins another. Its grants, storage and draft live here, in memory
// only; reserving again for the same pair (the studio saved a file: the hash may change) keeps them, so saving never
// loops the permission dialog and the other unsaved buffers stay in the preview. Never written to SQLite.
// blocked (B1, decision 6): the last draft's component.json was invalid. Nothing runs (the instance ended with its
// bridge, port and calls) and no reservation brings anything back until a valid draft, a clear or an explicit resume;
// draft still holds the last valid snapshot for that resume.
type Session = { workspaceId: string; componentId: string; instance?: string; grants: Map<string, Grant>; storage: ComponentMemoryStorage; draft?: Draft; blocked?: boolean }
type Watch = (root: string, node: z.infer<typeof ComponentChanged>['node'], changed: (event: z.infer<typeof ComponentChanged>) => void, invalidate: () => void) => () => void
// draft: a new snapshot; clear: none (the disk); resume: the last valid snapshot again (Ver última prévia válida).
type Change = { kind: 'draft', files: ReadonlyMap<string, Buffer> } | { kind: 'clear' } | { kind: 'resume' }
type Waiting = { epoch: number, change: Change, resolve: (result: StudioPreviewDraftResult) => void, reject: (error: unknown) => void }

const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
// B1 (decision 7): the draft's own names and bytes, before anything is read. Flat text names the studio may write
// (studioFileName: no folder, traversal, __sdk, device name, case variant of component.json), no binary, no two names
// differing only in case, well-formed UTF-16 (so the UTF-8 bytes are exactly the text), per-file and package bytes.
export function draftFiles(files: Record<string, string>): Map<string, Buffer> {
  const entries = Object.entries(files)
  if (entries.length > STUDIO_FILES) fail('component_limit_exceeded')
  const result = new Map<string, Buffer>(), names = new Set<string>()
  let total = 0
  for (const [name, text] of entries) {
    const valid = studioFileName(name)
    if (studioFileKind(valid) === 'binary') fail('component_forbidden')
    if (names.has(valid.toLowerCase())) fail('component_exists')
    names.add(valid.toLowerCase())
    if (typeof text !== 'string' || lone.test(text)) fail('component_protocol_invalid')
    if (text.length > STUDIO_FILE_BYTES) fail('component_limit_exceeded')
    const data = Buffer.from(text, 'utf8')
    if (data.length > STUDIO_FILE_BYTES || (total += data.length) > STUDIO_PACKAGE_BYTES) fail('component_limit_exceeded')
    result.set(valid, data)
  }
  return result
}
// The draft's component.json, judged on its own: JSON, then the manifest schema, then the session's id. Its issues
// (zod's paths and messages, 20 at most) are the answer; nothing falls back to the disk's manifest.
function draftManifest(data: Buffer, componentId: string): { value: ComponentManifest, hash: string } | { issues: StudioPreviewDraftIssue[] } {
  let raw: unknown
  try { raw = JSON.parse(data.toString('utf8')) } catch (error) {
    return { issues: [{ path: [], message: `JSON inválido: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500) }] }
  }
  const parsed = ComponentManifest.safeParse(raw)
  if (!parsed.success) return { issues: parsed.error.issues.slice(0, 20).map(issue => ({ path: issue.path.map(each => typeof each === 'number' ? each : String(each)), message: issue.message.slice(0, 500) })) }
  if (parsed.data.id !== componentId) return { issues: [{ path: ['id'], message: `o id precisa continuar ${componentId}` }] }
  return { value: parsed.data, hash: createHash('sha256').update(data).digest('hex') }
}

export class ComponentPreviews {
  private session?: Session
  // Every preview instance this window ever had: such a binding is never judged by the persisted decisions, even once
  // its instance is gone (then nothing is allowed).
  private issued = new Set<string>()
  private watcher?: { instance: string; stop(): void }
  // The session's epoch: a reservation, destroy or abandon begins a new one (a draft does not).
  private epoch = 0
  // Every mount (a reservation or a draft replacement) takes the next number; only the newest one publishes.
  private mounts = 0
  // B1: one draft replacement at a time; the newest waiting one replaces the one before (coalesced).
  private waiting?: Waiting
  private drafting = false
  private published = Number.NEGATIVE_INFINITY
  // Instances ended by the studio's own flow (a new reservation, destroy, the package's files): no revoked event.
  private expected = new Set<string>()
  constructor(private deps: {
    bridge: ComponentBridge
    embedder: () => number
    // An open project (component_not_found otherwise), checked before and after the package is read.
    workspace: (workspaceId: string) => void
    // A valid user or factory package now (loadInstalledPackage, the factory wins an id).
    load: (componentId: string) => Promise<ComponentPackage>
    // B1: the package's valid flat files on disk (studio.ts packageFiles), for the draft's effective quotas.
    files?: (root: string) => Promise<Pick<StudioFileInfo, 'name' | 'bytes'>[]>
    gate: { ticket(componentId: string): number; valid(componentId: string, ticket: number): boolean }
    watch: Watch
    send: (channel: string, value: unknown) => void
    router?: { grantChanged(instance: string, capability: string): void }
    // v1.3: the router's inbox; the test route sends only to this window's live preview (kind 'preview').
    messages?: Pick<ComponentInbox, 'send'>
    http?: { cancelSecret(target: { componentId: string; workspaceId: string; manifestHash?: string; instance?: string }, key: string, reason: 'component_permission_denied'): void }
    closed: () => boolean
    now?: () => number
    // Tests: the wait between two draft replacements.
    delay?: (ms: number) => Promise<void>
  }) {}
  is(binding: Pick<ComponentBinding, 'instance'>) {
    return this.issued.has(binding.instance)
  }
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  // The live preview instance with exactly this identity, and its session.
  private live(binding: ComponentBinding) {
    const value = this.deps.bridge.preview(binding.instance)
    if (!value || !sameInstance(value.binding, binding) || !this.session || this.session.instance !== binding.instance) return undefined
    return { value, session: this.session }
  }
  private allowed(session: Session, manifest: ComponentManifest, capability: string) {
    const grant = session.grants.get(capability)
    return grant && grant.terms === terms(manifest, capability) ? grant.allowed : undefined
  }
  permits(binding: ComponentBinding, capability: string) {
    const live = this.live(binding)
    return !!live && asked(live.value.pkg.manifest).includes(capability) && this.allowed(live.session, live.value.pkg.manifest, capability) === true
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
    this.deps.send('studio:preview-log', { instance: binding.instance, level, text, at: this.now() })
  }
  escape(binding: ComponentBinding) {
    if (this.live(binding)) this.deps.send('studio:preview-escape', { instance: binding.instance })
  }
  // The package an instance will run: the disk's, read now, under the draft when there is one (decisions 6 and 7).
  // The draft's manifest replaces the disk's (hash, capabilities); its text files are served over the disk's; the
  // quotas hold on the effective view (the disk's files, those the draft names replaced, plus the draft's new ones).
  // Refused if the session or a newer mount began meanwhile.
  private async prepare(workspaceId: string, componentId: string, draft: Draft | undefined, epoch: number) {
    const mount = ++this.mounts
    this.deps.workspace(workspaceId)
    const ticket = this.deps.gate.ticket(componentId)
    const disk = await this.deps.load(componentId).catch(() => { throw new Error('component_manifest_invalid') })
    const listed = draft ? await (this.deps.files ?? fail('component_not_found'))(disk.root).catch(error => { throw new Error(error instanceof Error && /^component_[a-z_]+$/.test(error.message) ? error.message : 'component_not_found') }) : []
    if (this.deps.closed() || this.epoch !== epoch || this.mounts !== mount || !this.deps.gate.valid(componentId, ticket)) throw new Error('component_document_changed')
    this.deps.workspace(workspaceId)
    if (disk.manifest.id !== componentId) throw new Error('component_manifest_invalid')
    if (!draft) return { pkg: disk }
    const named = new Map([...draft.files.keys()].map(name => [name.toLowerCase(), name]))
    // The disk has this name in another case: Windows would merge them.
    if (listed.some(file => named.has(file.name.toLowerCase()) && named.get(file.name.toLowerCase()) !== file.name)) fail('component_exists')
    quota([...listed.filter(file => !named.has(file.name.toLowerCase())), ...[...draft.files].map(([name, data]) => ({ name, bytes: data.length }))])
    const served = new Map<string, { data: Uint8Array, mime: string }>()
    for (const [name, data] of draft.files) if (name !== MANIFEST) served.set(name.toLowerCase(), { data: new Uint8Array(data), mime: types[path.extname(name)] })
    const pkg: ComponentPackage = draft.manifest ? { root: disk.root, manifest: draft.manifest.value, manifestHash: draft.manifest.hash } : disk
    return { pkg, served }
  }
  // The new instance takes the preview's place (the previous one ended as the studio's own flow) and its watcher on
  // the package's folder: a disk change ends it and tells studio:preview-changed (the studio reserves again).
  private publish(workspaceId: string, prepared: { pkg: ComponentPackage, served?: ComponentInstance['draft'] }) {
    this.stopWatcher()
    const previous = this.deps.bridge.previewOf(this.deps.embedder())
    if (previous) this.end(previous.binding.instance)
    const reservation = this.deps.bridge.reservePreview(workspaceId, prepared.pkg, this.deps.embedder(), prepared.served)
    const instance = reservation.binding.instance
    this.issued.add(instance)
    this.session!.instance = instance
    this.watcher = {
      instance,
      stop: this.deps.watch(prepared.pkg.root, { workspaceId, nodeId: reservation.binding.nodeId }, change => this.deps.send('studio:preview-changed', { instance, reason: change.reason }), () => this.end(instance))
    }
    return { instance, src: reservation.src }
  }
  async reserve(input: unknown) {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const parsed = StudioPreviewReserve.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    const { workspaceId, componentId } = parsed.data
    const mine = ++this.epoch
    // The same pair keeps its draft (a saved file reserves again); another pair starts without one.
    const same = this.session?.workspaceId === workspaceId && this.session.componentId === componentId
    // A blocked draft is never revived by a reservation (the watcher's after a save included).
    if (same && this.session!.blocked) throw new Error('component_manifest_invalid')
    const prepared = await this.prepare(workspaceId, componentId, same ? this.session!.draft : undefined, mine)
    if (!same) {
      // reservePreview would end the previous instance itself; ended here first, as the studio's own flow.
      this.stopWatcher()
      const previous = this.deps.bridge.previewOf(this.deps.embedder())
      if (previous) this.end(previous.binding.instance)
      this.session?.storage.clear()
      this.session = { workspaceId, componentId, grants: new Map(), storage: new ComponentMemoryStorage() }
    }
    return this.publish(workspaceId, prepared)
  }
  // B1 (decision 6): studio:preview-draft. Only the window's own session, named by the instance the studio holds now
  // (a card's, another window's or an older session's is refused); checked, then queued: one replacement at a time, the
  // newest waiting one wins (the one it replaces is refused with component_draft_superseded), at most 2/s. Each
  // replacement publishes an immutable snapshot and reloads the preview with a new instance and token (the old
  // instance's bridge, pending calls and late answers end with it).
  async draft(input: unknown) {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const parsed = StudioPreviewDraft.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    // Every raw key, so a name zod's record would drop (__proto__) is judged too.
    const raw = (input as { files: object }).files
    if (Object.keys(raw).length !== Object.keys(parsed.data.files).length) throw new Error('component_forbidden')
    const files = draftFiles(parsed.data.files)
    return this.replace(parsed.data.instance, files.size ? { kind: 'draft', files } : { kind: 'clear' })
  }
  // Descartar rascunho: the draft goes, the preview reloads from the disk (same queue, so it supersedes a waiting draft).
  async clearDraft(input: unknown) {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const parsed = StudioPreviewDraftClear.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    return this.replace(parsed.data.instance, { kind: 'clear' })
  }
  // Ver última prévia válida: the explicit way out of a blocked draft, back to the last valid snapshot (or the disk
  // when there was none). Same queue and rate.
  async resumeDraft(input: unknown) {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const parsed = StudioPreviewDraftClear.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    return this.replace(parsed.data.instance, { kind: 'resume' })
  }
  private replace(instance: string, change: Change) {
    if (!this.session || this.session.instance !== instance) throw new Error('component_document_changed')
    const epoch = this.epoch
    return new Promise<StudioPreviewDraftResult>((resolve, reject) => {
      this.waiting?.reject(new Error('component_draft_superseded'))
      this.waiting = { epoch, change, resolve, reject }
      if (!this.drafting) void this.pump()
    })
  }
  private async pump() {
    this.drafting = true
    try {
      while (this.waiting) {
        const wait = this.published + DRAFT_INTERVAL - this.now()
        if (wait > 0) await (this.deps.delay ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))))(wait)
        const next = this.waiting
        if (!next) break
        this.waiting = undefined
        try { next.resolve(await this.apply(next)) } catch (error) { next.reject(error) }
      }
    } finally { this.drafting = false }
  }
  private async apply(next: Waiting): Promise<StudioPreviewDraftResult> {
    if (this.deps.closed()) throw new Error('component_shutdown')
    const session = this.session
    if (!session || this.epoch !== next.epoch) throw new Error('component_document_changed')
    let draft: Draft | undefined
    if (next.change.kind === 'resume') draft = session.draft
    if (next.change.kind === 'draft') {
      const files = next.change.files, json = files.get(MANIFEST)
      const manifest = json ? draftManifest(json, session.componentId) : undefined
      if (manifest && 'issues' in manifest) {
        // Invalid (decision 6): execution blocked. The running instance ends now (its bridge, port, calls in flight
        // and late answers with it), a mount in flight is outdated, and the session stays blocked; the last valid
        // snapshot is kept only for an explicit resume.
        this.mounts++
        this.stopWatcher()
        const value = this.deps.bridge.previewOf(this.deps.embedder())
        if (value) this.end(value.binding.instance)
        session.blocked = true
        this.published = this.now()
        return { ok: false, code: 'component_manifest_invalid', issues: manifest.issues }
      }
      draft = { files, ...(manifest ? { manifest } : {}) }
    }
    const prepared = await this.prepare(session.workspaceId, session.componentId, draft, next.epoch)
    if (this.session !== session) throw new Error('component_document_changed')
    session.draft = draft
    session.blocked = false
    const published = this.publish(session.workspaceId, prepared)
    // The interval counts from the effective publication, after the package was read.
    this.published = this.now()
    return { ok: true, ...published, draft: !!draft }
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
  // Ends the instance and the whole session (grants, storage, draft); a waiting draft is refused when its turn comes.
  private finish() {
    this.epoch++
    this.stopWatcher()
    const value = this.deps.bridge.previewOf(this.deps.embedder())
    if (value) this.end(value.binding.instance)
    this.session?.storage.clear()
    this.session = undefined
  }
  // The studio closes its preview: the instance and the whole session (grants, storage, draft) end.
  destroy() {
    this.finish()
  }
  // Ended outside the studio's flow (project closed or removed, component replaced or deleted): the studio is told.
  private abandon(event: 'studio:preview-revoked' | 'studio:preview-changed') {
    const instance = this.session?.instance
    this.finish()
    if (instance) this.deps.send(event, event === 'studio:preview-changed' ? { instance, reason: 'manifest' } : { instance })
  }
  workspaceClosed(workspaceId: string) {
    if (this.session?.workspaceId === workspaceId) this.abandon('studio:preview-revoked')
  }
  componentInvalidated(componentId: string) {
    if (this.session?.componentId === componentId) this.abandon('studio:preview-changed')
  }
  status(): StudioPreviewStatus {
    const value = this.current(), manifest = value.pkg.manifest, session = this.session!
    const saved = asked(manifest).flatMap(capability => {
      const allowed = this.allowed(session, manifest, capability)
      return allowed === undefined ? [] : [{ capability, allowed }]
    })
    return { instance: value.binding.instance, workspaceId: value.binding.workspaceId, componentId: value.binding.componentId, name: manifest.name, grants: grants(manifest, saved) }
  }
  // A session grant (memory only): only a capability the live instance's manifest asks for, under that manifest's
  // terms. Revoking one cuts that instance's calls of its class; revoking secret:<key> also ends its calls carrying it.
  grant(input: unknown) {
    const parsed = StudioPreviewGrant.safeParse(input)
    if (!parsed.success) throw new Error('component_protocol_invalid')
    const value = this.current(), { capability, allowed } = parsed.data
    if (!asked(value.pkg.manifest).includes(capability)) throw new Error('component_permission_denied')
    this.session!.grants.set(capability, { allowed, terms: terms(value.pkg.manifest, capability) })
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
    'studio:preview-message': guard((input: unknown) => previews.message(input)),
    'studio:preview-draft': guard((input: unknown) => previews.draft(input)),
    'studio:preview-draft-clear': guard((input: unknown) => previews.clearDraft(input)),
    'studio:preview-draft-resume': guard((input: unknown) => previews.resumeDraft(input))
  }
}
