import { ComponentAgent, ComponentAgentState } from '../../../packages/protocol/components'
import type { ManagedSession, SessionRegistry } from '../session-registry'

export type ComponentRegistry = Pick<SessionRegistry, 'list' | 'agentForCard'>
export class ComponentAgents {
  constructor(private deps: {
    registry: ComponentRegistry
    cards: (workspaceId: string) => { sessionId: string, name: string, preset?: string }[]
    // A hook/dispatcher activity source, not delivery readiness (ready does not prove idle).
    activity?: (agentId: string) => 'idle' | 'busy' | 'unknown'
  }) {}
  list(workspaceId: string): ComponentAgent[] {
    const cards = this.deps.cards(workspaceId)
    return this.deps.registry.list(workspaceId)
      .filter(card => card.workspaceId === workspaceId && !card.shellId)
      .slice(0, 200)
      .map(card => this.project(workspaceId, card, cards.find(node => node.sessionId === card.id)))
  }
  status(workspaceId: string, id: string) {
    const card = this.deps.registry.list(workspaceId).find(value => value.id === id && value.workspaceId === workspaceId && !value.shellId)
    if (!card) throw new Error('component_not_found')
    const node = this.deps.cards(workspaceId).find(value => value.sessionId === id)
    return this.project(workspaceId, card, node)
  }
  private project(workspaceId: string, card: Omit<ManagedSession, 'token'>, node?: { name: string, preset?: string }) {
    const current = this.deps.registry.agentForCard(card.id)
    const agent = current?.workspaceId === workspaceId && current.active && (current.provider !== 'pwsh' || current.rawPreset) ? current : undefined
    let state: 'idle' | 'busy' | 'unknown' | 'stopped' = card.active ? 'unknown' : 'stopped'
    if (agent) state = this.deps.activity?.(agent.id) ?? 'unknown'
    const preset = agent?.rawPreset ?? (agent ? agent.provider : node?.preset ?? (card.provider === 'pwsh' ? 'shell' : card.provider))
    return ComponentAgent.parse({
      id: card.id,
      name: (node?.name ?? card.id).slice(0, 128),
      preset: ['shell', 'claude', 'codex', 'opencode', 'antigravity'].includes(preset) ? preset : 'shell',
      state: ComponentAgentState.parse(state),
      agent: agent ? { id: agent.id, generation: agent.generation } : null
    })
  }
}
