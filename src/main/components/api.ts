import { ComponentUsageState, componentSettingsStatus, type ComponentBinding, type ComponentManifest, type ComponentRequest } from '../../../packages/protocol/components'
import type { ComponentAgents } from './agents'
import { ComponentGit } from './git'
import type { ComponentStorage, ComponentStorageLike } from './storage'
import type { ComponentHttp } from './http'
import type { ComponentSettings } from './settings'
import type { ComponentSecrets } from './secrets'

export type ComponentUsageSource = { get(): unknown, refresh(): Promise<unknown> }
export type ComponentDecision =Pick<ComponentBinding, 'componentId' | 'manifestHash' | 'workspaceId'> & { capability: string }
export type ComponentWorkspace = { id: string, name: string, cwd: string, closed?: boolean }
export class ComponentReadApi {
  readonly git = new ComponentGit()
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
    // §6.4 §12: a studio preview's binding is judged by its session (grants and storage in memory), never by the
    // persisted decisions or namespace, also once the session is gone (then nothing is allowed).
    preview?: {
      is: (binding: ComponentBinding) => boolean
      permits: (binding: ComponentBinding, capability: string) => boolean
      storage: (binding: ComponentBinding) => ComponentStorageLike | undefined
    }
  }) {}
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
      case 'agents.list':
        return this.deps.agents.list(workspace.id)
      case 'agents.status':
        return this.deps.agents.status(workspace.id, request.params.id)
      case 'agents.context':
        this.deps.agents.status(workspace.id, request.params.id)
        return { state: 'unknown' as const }
      case 'git.log':
        return this.git.log(workspace.cwd, binding.instance, request.params, signal)
      case 'storage.get':
      case 'storage.set':
      case 'storage.remove': {
        const storage = this.storage(binding)
        if (request.method === 'storage.get') return storage.get(binding, request.params.key)
        if (request.method === 'storage.remove') return storage.remove(binding, request.params.key)
        return storage.set(binding, request.params.key, request.params.value)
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
  async snapshot(binding: ComponentBinding, event: 'theme' | 'agents' | 'workspace' | 'settings' | 'usage', manifest?: ComponentManifest) {
    this.workspace(binding)
    if (event === 'theme') return this.deps.theme()
    if (event === 'usage') return this.usage()
    if (event === 'settings') return this.settings(binding, manifest)
    if (event === 'agents') return this.deps.agents.list(binding.workspaceId)
    return this.invoke(binding, { version: 1, kind: 'request', requestId: binding.instance, method: 'workspace.info', params: {} })
  }
}
