import { ComponentUsageState, componentOpenUrl, componentSettingsStatus, type ComponentReaders, type ComponentDispatchTarget, type ComponentBinding, type ComponentManifest, type ComponentRequest } from '../../../packages/protocol/components'
import type { ComponentAgents } from './agents'
import { ComponentGit } from './git'
import { GitWatchHub } from './git-watch'
import { createHash } from 'node:crypto'
import type { ComponentStorage, ComponentStorageLike } from './storage'
import type { ComponentHttp } from './http'
import type { ComponentSettings } from './settings'
import type { ComponentSecrets } from './secrets'
import type { ComponentActions } from './actions'

export type ComponentUsageSource = { get(): unknown, refresh(): Promise<unknown> }
export type ComponentDecision =Pick<ComponentBinding, 'componentId' | 'manifestHash' | 'workspaceId'> & { capability: string }
export type ComponentWorkspace = { id: string, name: string, cwd: string, closed?: boolean }
// GT2 (§25.12): a terminal card linked to the component's node by an edge, with the cwd its shell starts in (the
// card's main-owned data.cwd when it is an existing absolute folder, else the workspace's).
export type ComponentGitTerminal = { nodeId: string, label: string, cwd: string }
// GT2: what a card's git queries use now. target: the bound terminal node (null = the workspace's root); cwd: the
// resolved cwd; generation: bumped by every change of target or cwd (one place: GitState.change); binding: the card's
// latest live instance seen.
type GitCard = { target: string | null, cwd: string, generation: number, binding: ComponentBinding }
// GT2: the router's side of a binding change: abort the instance's git calls in flight (but `except`, the bind
// itself) and say whether the instance is still live with the git grant.
export type ComponentGitRouterHooks = { abort(instance: string, except?: string): void, live(binding: ComponentBinding): boolean }
export class ComponentReadApi {
  readonly git = new ComponentGit()
  // GT2: the router sets these; the watch hub tells which instance's 'git' state changed.
  gitListener?: (instance: string) => void
  gitRouter?: ComponentGitRouterHooks
  readonly gitWatch = new GitWatchHub({ git: this.git, notify: instance => this.gitListener?.(instance) })
  // GT2: each card's binding and generation (workspace + node), in memory; ids and cursors are owned per generation.
  private gitCards = new Map<string, GitCard>()
  private gitWanted = new Set<string>()
  constructor(private deps: {
    workspace: (workspaceId: string) => ComponentWorkspace
    // Must read the persisted decision for this exact tuple; no instance-only or id-only fallback.
    decision: (key: ComponentDecision) => boolean
    agents: ComponentAgents
    theme: () => Record<string, string>
    storage?: ComponentStorage
    http?: ComponentHttp
    settings?: ComponentSettings
    secrets?: Pick<ComponentSecrets, 'isSet'>
    // v1.5 (Uso das IAs): the app's usage service (src/main/usage). Absent: usage.* is component_permission_denied.
    usage?: ComponentUsageSource
    // v1.6: opens an https url in the system browser (shell.openExternal). Absent: open is component_permission_denied.
    openExternal?: (url: string) => Promise<void>
    // v2 V1 (§20): terminal cards linked to (workspace, node) by an edge (exposedReaders). Absent: 0.
    readers?: (workspaceId: string, nodeId: string) => number
    // v2 V3 (§22): the host's action proposals (the user's own from the SDK) and this card's receipts.
    actions?: Pick<ComponentActions, 'propose' | 'receipts' | 'grants'>
    // v2 V3: a storage.set/remove by this (component, workspace) changes what pending proposals were made against.
    storageChanged?: (binding: ComponentBinding) => void
    // v2 V5 (§23): the linked agent cards (opaque ids) and a dispatch proposal for the band.
    dispatch?: {
      targets(binding: ComponentBinding): ComponentDispatchTarget[]
      propose(binding: ComponentBinding, target: string, requestId: string, text: string): unknown
    }
    // GT2 (§25.12): the terminal cards linked to the instance's node. Absent: no targets, git.bind refused.
    gitTerminals?: (binding: ComponentBinding) => ComponentGitTerminal[]
    // v2 V6 (§24): the linked notes (opaque ids) and an append proposal for the band.
    notes?: {
      targets(binding: ComponentBinding): { id: string, label: string }[]
      propose(binding: ComponentBinding, target: string, requestId: string, text: string): unknown
    }
    now?: () => number
    // §6.4 §12: a studio preview's binding is judged by its session (grants and storage in memory), never by the
    // persisted decisions or namespace, also once the session is gone (then nothing is allowed).
    preview?: {
      is: (binding: ComponentBinding) => boolean
      permits: (binding: ComponentBinding, capability: string) => boolean
      storage: (binding: ComponentBinding) => ComponentStorageLike | undefined
    }
  }) {}
  // v1.6: when each instance last opened a link (rate of open).
  private opened = new Map<string, number>()
  permits(binding: ComponentBinding, capability: string) {
    if (this.deps.preview?.is(binding)) return this.deps.preview.permits(binding, capability) === true
    return this.deps.decision({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }) === true
  }
  private storage(binding: ComponentBinding) {
    if (this.deps.preview?.is(binding)) {
      const storage = this.deps.preview.storage(binding)
      if (!storage) throw new Error('component_document_changed')
      return storage
    }
    if (!this.deps.storage) throw new Error('component_permission_denied')
    return this.deps.storage
  }
  workspace(binding: ComponentBinding) {
    const value = this.deps.workspace(binding.workspaceId)
    if (!value || value.closed || value.id !== binding.workspaceId) throw new Error('component_not_found')
    return value
  }
  // The manifest is the live instance's (the router's connection), never one the iframe names.
  settings(binding: ComponentBinding, manifest?: ComponentManifest) {
    if (!manifest || manifest.id !== binding.componentId) throw new Error('component_protocol_invalid')
    if (!this.deps.settings) return Object.fromEntries((manifest.settings ?? []).map(setting => [setting.key, setting.default ?? null]))
    return this.deps.settings.resolved(manifest, binding.workspaceId)
  }
  async invoke(binding: ComponentBinding, request: ComponentRequest, signal?: AbortSignal, manifest?: ComponentManifest): Promise<unknown> {
    const workspace = this.workspace(binding)
    switch (request.method) {
      case 'workspace.info':
        return { id: workspace.id, name: workspace.name.slice(0, 128), ...(this.permits(binding, 'git') ? { cwd: workspace.cwd } : {}) }
      // Basic, no grant (§6.4 §9): the user's own values for this component and the host's current theme tokens.
      case 'settings.get':
        return this.settings(binding, manifest)
      // T1: each declared key, required or not, with a value or not; never the value.
      case 'settings.status':
        return componentSettingsStatus(manifest?.settings, this.settings(binding, manifest))
      case 'theme.get':
        return this.deps.theme()
      // v2 V1 (§20): basic, only the count of terminal cards linked to this node (a preview: none).
      case 'readers.get':
        return this.readers(binding)
      // v2 V3 (§22): the user's own proposal from inside the card (the SDK asks for a user gesture; the host's band
      // still approves each use), with the same grant action:<key>. A studio preview never proposes.
      case 'actions.propose': {
        if (!manifest || manifest.id !== binding.componentId || !this.deps.actions || this.deps.preview?.is(binding)) throw new Error('component_permission_denied')
        const action = (manifest.actions ?? []).find(each => each.key === request.params.key)
        if (!action) throw new Error('component_action_unknown')
        if (!this.permits(binding, `action:${action.key}`) && !this.deps.actions.grants.allowsProposal(binding, action, 'component')) throw new Error('component_permission_denied')
        return this.deps.actions.propose({ kind: 'user', workspaceId: binding.workspaceId }, binding, action, request.params.requestId, request.params.params)
      }
      case 'actions.receipts':
        return this.receipts(binding)
      // v2 V5 (§23): the router already required requests.dispatch and the dispatch grant. A preview never dispatches.
      case 'dispatch.targets':
        if (this.deps.preview?.is(binding) || !this.deps.dispatch) throw new Error('component_permission_denied')
        return this.deps.dispatch.targets(binding)
      case 'dispatch.send':
        if (this.deps.preview?.is(binding) || !this.deps.dispatch) throw new Error('component_permission_denied')
        return this.deps.dispatch.propose(binding, request.params.target, request.params.requestId, request.params.text)
      // v2 V6 (§24): the router already required requests.notes and the notes grant. A preview never appends.
      case 'notes.targets':
        if (this.deps.preview?.is(binding) || !this.deps.notes) throw new Error('component_permission_denied')
        return this.deps.notes.targets(binding)
      case 'notes.append':
        if (this.deps.preview?.is(binding) || !this.deps.notes) throw new Error('component_permission_denied')
        return this.deps.notes.propose(binding, request.params.target, request.params.requestId, request.params.text)
      // Basic (§6.4 §10): which declared keys are filled and which this hash may use; never a value.
      case 'secrets.status': {
        if (!manifest || manifest.id !== binding.componentId) throw new Error('component_protocol_invalid')
        return (manifest.secrets ?? []).map(secret => ({
          key: secret.key,
          set: this.deps.secrets?.isSet(binding.componentId, binding.workspaceId, secret.key) ?? false,
          allowed: this.permits(binding, `secret:${secret.key}`),
          required: secret.required === true
        }))
      }
      // v1.6: a declared https origin with its open:<origin> decision; at most one per second per instance. The SDK
      // calls only within a user gesture (navigator.userActivation), which the host cannot prove: the grant, the origin
      // list and the rate are what main enforces.
      case 'open': {
        if (!manifest || manifest.id !== binding.componentId || !this.deps.openExternal) throw new Error('component_permission_denied')
        const url = componentOpenUrl(request.params.url, manifest.requests.open)
        if (!url || !this.permits(binding, `open:${url.origin}`)) throw new Error('component_permission_denied')
        const now = (this.deps.now ?? Date.now)(), last = this.opened.get(binding.instance) ?? 0
        if (now - last < 1000) throw new Error('component_busy')
        this.opened.set(binding.instance, now)
        if (this.opened.size > 256) this.opened.delete(this.opened.keys().next().value!)
        await this.deps.openExternal(url.href)
        return null
      }
      case 'agents.list':
        return this.deps.agents.list(workspace.id)
      case 'agents.status':
        return this.deps.agents.status(workspace.id, request.params.id)
      case 'agents.context':
        this.deps.agents.status(workspace.id, request.params.id)
        return { state: 'unknown' as const }
      // GT1/GT2 (§25): the repository is resolved by the main from the card's binding (the workspace's cwd or the
      // bound terminal's); an answer computed under a binding that changed meanwhile is never delivered.
      case 'git.log':
      case 'git.status':
      case 'git.diff': {
        const card = this.gitCard(binding, workspace)
        const generation = card.generation
        // ids and cursors belong to this generation: a later one never resolves them, and this answer, if late,
        // registers nothing (ComponentGit.retire).
        const owner = `${binding.instance}#${generation}`
        const value = request.method === 'git.log' ? await this.git.log(card.cwd, owner, request.params, signal)
          : request.method === 'git.status' ? await this.git.status(card.cwd, owner, signal)
          : await this.git.diff(card.cwd, owner, request.params, signal)
        if (this.gitCards.get(this.gitKey(binding))?.generation !== generation) throw new Error('component_document_changed')
        return value
      }
      case 'git.targets':
        return this.gitTargets(binding)
      case 'git.bind':
        return this.gitBind(binding, request.params.target, signal, request.requestId)
      case 'storage.get':
      case 'storage.set':
      case 'storage.remove': {
        const storage = this.storage(binding)
        if (request.method === 'storage.get') return storage.get(binding, request.params.key)
        if (request.method === 'storage.remove') { const done = storage.remove(binding, request.params.key); this.deps.storageChanged?.(binding); return done }
        const done = storage.set(binding, request.params.key, request.params.value)
        this.deps.storageChanged?.(binding)
        return done
      }
      case 'http.request':
        if (!this.deps.http) throw new Error('component_permission_denied')
        return this.deps.http.request(binding, request.params, signal)
      case 'jira.search':
        if (!this.deps.http) throw new Error('component_permission_denied')
        return this.deps.http.jira(binding, request.params, signal)
      // The grant is the router's ('usage'). refresh asks the service for a reading (its cooldown applies) without
      // waiting for it: a CLI may take longer than the router's 10 s, so the call returns the current state and the
      // reading arrives as a 'usage' event.
      case 'usage.get':
        return this.usage()
      case 'usage.refresh': {
        const state = this.usage()
        void this.deps.usage!.refresh().catch(() => {})
        return state
      }
      default:
        throw new Error('component_protocol_invalid')
    }
  }
  private gitKey(binding: ComponentBinding) { return `${binding.workspaceId}\0${binding.nodeId}` }
  private gitTargetId(binding: ComponentBinding, nodeId: string) { return createHash('sha256').update(`git:${binding.instance}:${nodeId}`).digest('hex').slice(0, 24) }
  private gitLinked(binding: ComponentBinding) {
    if (this.deps.preview?.is(binding) || !this.deps.gitTerminals) return []
    return this.deps.gitTerminals(binding).slice(0, 64)
  }
  // The card's current binding, resolved now: the bound terminal while it stays linked (its cwd as it is now), else
  // the workspace's cwd (which may have changed). Any difference from what the card had goes through gitChange, the
  // one rebind point: edge lost, terminal cwd changed, workspace folder changed, bind.
  gitCard(binding: ComponentBinding, workspace = this.workspace(binding)): GitCard {
    const key = this.gitKey(binding)
    let card = this.gitCards.get(key)
    let target = card?.target ?? null
    let cwd = workspace.cwd
    if (target !== null) {
      const terminal = this.gitLinked(binding).find(each => each.nodeId === target)
      if (terminal) cwd = terminal.cwd
      else target = null
    }
    if (!card) {
      card = { target, cwd, generation: 0, binding }
      this.gitCards.set(key, card)
      return card
    }
    card.binding = binding
    if (card.target !== target || card.cwd !== cwd) this.gitChange(card, target, cwd)
    return card
  }
  // A new generation: the old one's ids and cursors are retired (a late answer registers nothing), the instance's git
  // calls in flight are aborted (except the bind that caused it), the watch follows the new cwd and the 'git' event
  // carries the new target.
  private gitChange(card: GitCard, target: string | null, cwd: string, except?: string) {
    const instance = card.binding.instance
    this.git.retire(`${instance}#${card.generation}`)
    card.target = target
    card.cwd = cwd
    card.generation++
    this.gitRouter?.abort(instance, except)
    if (this.gitWanted.has(instance)) void this.gitWatch.want(instance, cwd)
    this.gitListener?.(instance)
  }
  gitTargets(binding: ComponentBinding) {
    const card = this.gitCard(binding)
    const targets = this.gitLinked(binding).map(each => ({ id: this.gitTargetId(binding, each.nodeId), label: (each.label || 'Terminal').slice(0, 80), bound: each.nodeId === card.target }))
    return { targets, bound: targets.find(each => each.bound)?.id ?? null }
  }
  // The person's explicit choice in the card: a linked terminal (its cwd must pass the same repository binding as
  // the workspace's) or null for the workspace's root. A preview never binds. No host confirmation (§25.12): the edge
  // the person drew is the permission, and only terminals linked to this very card can be chosen.
  async gitBind(binding: ComponentBinding, target: string | null, signal?: AbortSignal, requestId?: string) {
    if (this.deps.preview?.is(binding) || !this.deps.gitTerminals) throw new Error('component_permission_denied')
    const workspace = this.workspace(binding)
    const start = this.gitCard(binding, workspace)
    const generation = start.generation
    if (target === null) {
      if (start.target !== null) this.gitChange(start, null, workspace.cwd, requestId)
      return this.gitTargets(binding)
    }
    const find = () => this.gitLinked(binding).find(each => this.gitTargetId(binding, each.nodeId) === target)
    const chosen = find()
    if (!chosen) throw new Error('component_not_found')
    await this.git.binding(chosen.cwd, signal)
    // Right before writing: the call is still wanted, the instance live with the grant, nothing rebound meanwhile and
    // the edge (and the terminal's cwd) as it was checked.
    if (signal?.aborted) throw new Error('component_document_changed')
    if (this.gitRouter && !this.gitRouter.live(binding)) throw new Error('component_document_changed')
    if (!this.permits(binding, 'git')) throw new Error('component_permission_denied')
    const now = this.gitCard(binding)
    if (now.generation !== generation) throw new Error('component_document_changed')
    const still = find()
    if (!still || still.cwd !== chosen.cwd) throw new Error('component_document_changed')
    if (now.target !== still.nodeId || now.cwd !== still.cwd) this.gitChange(now, still.nodeId, still.cwd, requestId)
    return this.gitTargets(binding)
  }
  // The router: this live instance wants (or no longer wants) the watch of its current binding.
  gitInterest(binding: ComponentBinding, want: boolean) {
    if (!want) {
      this.gitWanted.delete(binding.instance)
      void this.gitWatch.want(binding.instance, null)
      return
    }
    this.gitWanted.add(binding.instance)
    let cwd: string | null = null
    try { cwd = this.gitCard(binding).cwd } catch { /* closed workspace: no watch */ }
    void this.gitWatch.want(binding.instance, cwd)
  }
  // The workspace's layout was saved or its folder changed: every card of it is resolved again (gitCard rebinds).
  gitRecheck(workspaceId: string) {
    for (const card of [...this.gitCards.values()]) {
      if (card.binding.workspaceId !== workspaceId) continue
      try { this.gitCard(card.binding) } catch { /* closed or removed workspace: its instances end */ }
    }
  }
  // The event's value for this instance.
  gitEvent(binding: ComponentBinding) {
    const card = this.gitCards.get(this.gitKey(binding))
    return { ...this.gitWatch.state(binding.instance), target: card?.target ? this.gitTargetId(binding, card.target) : null }
  }
  // Only the schema's fields leave the main: a service value of another shape is a transport failure, never forwarded.
  private usageState(value: unknown) {
    const parsed = ComponentUsageState.safeParse(value)
    if (!parsed.success) throw new Error('component_transport_failed')
    return parsed.data
  }
  private usage() {
    if (!this.deps.usage) throw new Error('component_permission_denied')
    return this.usageState(this.deps.usage.get())
  }
  // v2 V3: this card's receipts (state, status and code; never the params). A preview has none.
  receipts(binding: ComponentBinding) {
    if (this.deps.preview?.is(binding) || !this.deps.actions) return []
    return this.deps.actions.receipts(binding.workspaceId, { nodeId: binding.nodeId }, 20)
  }
  readers(binding: ComponentBinding): ComponentReaders {
    if (this.deps.preview?.is(binding) || !this.deps.readers) return { count: 0 }
    const count = this.deps.readers(binding.workspaceId, binding.nodeId)
    return { count: Number.isInteger(count) && count > 0 ? count : 0 }
  }
  async snapshot(binding: ComponentBinding, event: 'theme' | 'agents' | 'workspace' | 'settings' | 'usage' | 'readers' | 'actions' | 'git', manifest?: ComponentManifest) {
    this.workspace(binding)
    if (event === 'git') return this.gitEvent(binding)
    if (event === 'theme') return this.deps.theme()
    if (event === 'actions') return this.receipts(binding)
    if (event === 'readers') return this.readers(binding)
    if (event === 'usage') return this.usage()
    if (event === 'settings') return this.settings(binding, manifest)
    if (event === 'agents') return this.deps.agents.list(binding.workspaceId)
    return this.invoke(binding, { version: 1, kind: 'request', requestId: binding.instance, method: 'workspace.info', params: {} })
  }
}
