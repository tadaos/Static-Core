import type { ComponentBinding, ComponentReadCapability, ComponentRequest } from '../../../packages/protocol/components'
import type { ComponentAgents } from './agents'
import { ComponentGit } from './git'

export type ComponentDecision = Pick<ComponentBinding, 'componentId' | 'manifestHash' | 'workspaceId'> & { capability: ComponentReadCapability }
export type ComponentWorkspace = { id: string, name: string, cwd: string, closed?: boolean }
export class ComponentReadApi {
  readonly git = new ComponentGit()
  constructor(private deps: {
    workspace: (workspaceId: string) => ComponentWorkspace
    // Must read the persisted decision for this exact tuple; no instance-only or id-only fallback.
    decision: (key: ComponentDecision) => boolean
    agents: ComponentAgents
    theme: () => Record<string, string>
  }) {}
  permits(binding: ComponentBinding, capability: ComponentReadCapability) {
    return this.deps.decision({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability }) === true
  }
  workspace(binding: ComponentBinding) {
    const value = this.deps.workspace(binding.workspaceId)
    if (!value || value.closed || value.id !== binding.workspaceId) throw new Error('component_not_found')
    return value
  }
  async invoke(binding: ComponentBinding, request: ComponentRequest, signal?: AbortSignal): Promise<unknown> {
    const workspace = this.workspace(binding)
    switch (request.method) {
      case 'workspace.info':
        return { id: workspace.id, name: workspace.name.slice(0, 128), ...(this.permits(binding, 'git') ? { cwd: workspace.cwd } : {}) }
      case 'agents.list':
        return this.deps.agents.list(workspace.id)
      case 'agents.status':
        return this.deps.agents.status(workspace.id, request.params.id)
      case 'agents.context':
        this.deps.agents.status(workspace.id, request.params.id)
        return { state: 'unknown' as const }
      case 'git.log':
        return this.git.log(workspace.cwd, binding.instance, request.params, signal)
      default:
        throw new Error('component_protocol_invalid')
    }
  }
  async snapshot(binding: ComponentBinding, event: 'theme' | 'agents' | 'workspace') {
    this.workspace(binding)
    if (event === 'theme') return this.deps.theme()
    if (event === 'agents') return this.deps.agents.list(binding.workspaceId)
    return this.invoke(binding, { version: 1, kind: 'request', requestId: binding.instance, method: 'workspace.info', params: {} })
  }
}
