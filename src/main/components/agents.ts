import { ComponentAgent, ComponentAgentState } from '../../../packages/protocol/components'
import type { ManagedSession, SessionRegistry } from '../session-registry'

export type ComponentRegistry = Pick<SessionRegistry, 'list' | 'agentForCard'>
export class ComponentAgents {
  private activity = new Map<string, { generation: number, providerId: string, turn: string | null, state: 'idle' | 'busy' }>()
  // Feed only after dispatcher accepted the authenticated root hook; never from the component port.
  hook(session: ManagedSession, event: 'UserPromptSubmit' | 'Stop', payload: Record<string, unknown>): boolean {
    if (event !== 'UserPromptSubmit' && event !== 'Stop') return false
    if (payload.agent_id || payload.agent_type || payload.parent_session_id) return false
    let agent: ManagedSession | undefined
    try { agent = this.deps.registry.agentForCard(session.shellId ?? session.id) } catch { return false }
    if (!agent || !agent.active || agent.id !== session.id || agent.generation !== session.generation || !agent.providerConfirmed || agent.providerChanged || agent.providerId !== payload.session_id || !agent.providerId) return false
    const supplied = agent.provider === 'claude' ? payload.prompt_id : payload.turn_id
    if (supplied !== undefined && (typeof supplied !== 'string' || !supplied || supplied.length > 256)) return false
    const turn = typeof supplied === 'string' ? supplied : null
    const previous = this.activity.get(agent.id)
    const same = previous?.generation === agent.generation && previous.providerId === agent.providerId
    if (event === 'Stop' && same && turn && previous.turn && previous.turn !== turn) return false
    if (event === 'UserPromptSubmit' && same && turn && previous.turn === turn) return false
    this.activity.set(agent.id, { generation: agent.generation, providerId: agent.providerId, turn, state: event === 'Stop' ? 'idle' : 'busy' })
    return true
  }
  forget(agentId: string) {
    this.activity.delete(agentId)
  }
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
    if (agent) {
      const recorded = this.activity.get(agent.id)
      state = recorded?.generation === agent.generation && recorded.providerId === agent.providerId && !agent.providerChanged ? recorded.state : this.deps.activity?.(agent.id) ?? 'unknown'
    }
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
