// The Fila by card (L4.4 F3, contract in progress/m2/terminal-primeiro.md): a card's queue is its current agent's, the
// invocation typed in its shell or a legacy agent card itself, captured once per snapshot. The actions name the agent
// the user saw and are refused (agent_changed) once another one, or none, holds the card.
import type { QueueSnapshot } from '../../packages/protocol'
import type { Request, Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
import type { Inspection, Terminals } from './terminals'
import type { DeliveryBinding, DeliveryQueueSnapshot } from '../../packages/protocol/delivery'

// Both projections require the child to have started. Raw presets have no SessionStart hook.
const queueAgentActive = (agent: ManagedSession) => (!agent.shellId || agent.invocationState === 'running') &&
  (agent.rawPreset !== undefined || agent.providerConfirmed === true)

// v5 stable-card endpoint; the v4 snapshot below remains for the current renderer until A5(b) wiring.
export function deliveryQueueState(requests: Requests, workspaceId:string,nodeId:string,
  current?:{agent:ManagedSession;binding:DeliveryBinding}): DeliveryQueueSnapshot {
  const blockedBy=requests.delivery.blockedBy(workspaceId,nodeId),agent=current?.agent
  return {workspaceId,nodeId,agent:current?{binding:current.binding,preset:current.agent.rawPreset ?? current.agent.provider,
    state:queueAgentActive(current.agent) ? 'active':'starting',version:current.agent.version}:null,
    paused:agent?.paused??false,requests:requests.delivery.list(workspaceId,nodeId).map(row=>requests.delivery.snapshot(row)),
    delivery:{enabled:!!agent && !agent.paused && blockedBy.length===0 && !agent.rawPreset,reason:blockedBy.length?'delivery_unknown':!agent?NO_AGENT:agent.paused?'paused':agent.rawPreset?'detector_unavailable':null,blockedBy}}
}

export const NO_AGENT = 'Nenhum agente ativo neste terminal.'
export type AgentQueueDeps = {
  registry: SessionRegistry
  requests: Pick<Requests, 'list' | 'get'> & Partial<Pick<Requests, 'delivery'>>
  // Why delivery to this agent is off, if it is; pipe, provider and trust gates (index.ts).
  delivery(agent: ManagedSession): QueueSnapshot['delivery']
}
export function agentQueue({ registry, requests, delivery }: AgentQueueDeps) {
  // The layout owns the stable node id across replacement PTYs. Only unresolved blockers are added to v4 history.
  const blockers = (cardId:string) => {
    const card = registry.get(cardId)
    const records = requests.delivery
    const nodeId = records?.cardNode(card.workspaceId,cardId)
    return records && nodeId ? records.blockedBy(card.workspaceId,nodeId).map(id => requests.get(id)) : []
  }
  const view = (row:Request) => ({ id: row.id, origin: row.origin, target: row.target, deliveryState: row.delivery_state, outcome: row.outcome, reason: row.reason, createdAt: row.created_at, result: row.result, lateResult: row.late_result, candidate: row.candidate, operatorResolvedAt: row.operator_resolved_at ?? null })
  return {
    snapshot(cardId: string): QueueSnapshot {
      const agent = registry.agentForCard(cardId)
      const historical = blockers(cardId)
      if (!agent || agent.provider === 'pwsh') return { agent: null, paused: false, requests: historical.map(view), delivery: { enabled: false, reason: historical.length ? 'delivery_unknown' : registry.get(cardId).active ? NO_AGENT : 'Sessão encerrada.' } }
      const provider = agent.provider
      // Identity confirmed: started (an invocation) and its SessionStart; delivery has gates of its own.
      const confirmed = queueAgentActive(agent)
      let status = delivery(agent)
      if (status.enabled && !registry.invocationEligible(agent.id)) status = { ...status, enabled: false, reason: 'Aguardando o hook SessionStart do agente.' }
      if (status.enabled && agent.paused) status = { ...status, enabled: false, reason: 'Entregas pausadas.' }
      if (historical.length) status = { ...status, enabled: false, reason: 'delivery_unknown' }
      const rows = new Map(requests.list(agent.id).filter(row => row.target === agent.id).map(row => [row.id,row]))
      for (const row of historical) rows.set(row.id,row)
      return {
        agent: { invocationId: agent.id, generation: agent.generation, provider, state: confirmed ? 'active' : 'starting', version: agent.version },
        paused: agent.paused,
        delivery: status,
        requests: [...rows.values()].map(view)
      }
    },
    agent: (cardId: string, expectedAgentId: string) => registry.requireAgent(cardId, expectedAgentId),
    // A request of the expected agent's Fila.
    row(cardId: string, expectedAgentId: string, requestId: string): Request {
      const agent = registry.requireAgent(cardId, expectedAgentId), row = requests.get(requestId)
      if (row.target !== agent.id && !blockers(cardId).some(blocker => blocker.id === row.id)) throw new Error('Pedido não pertence a esta fila')
      return row
    }
  }
}

// The screen of an agent for delivery and `stcore check`. A legacy agent card is its own PTY. An invocation is shown in
// its shell's PTY only while it is the shell's current one, with its own generation in place of the PTY's, so the
// adapters' generation guard sees an ended or replaced invocation, also across the await.
export function agentTerminal(registry: SessionRegistry, terminals: Pick<Terminals, 'inspect' | 'write'>): Pick<Terminals, 'inspect' | 'write'> {
  const current = (agent: ManagedSession) => agent.active && registry.activeInvocation(agent.shellId!) === agent
  const pty = (agentId: string) => {
    const agent = registry.get(agentId)
    if (agent.shellId && !current(agent)) throw new Error('agent_changed')
    return { agent, pty: agent.shellId ?? agentId }
  }
  return {
    async inspect(agentId: string, options?: { styled?: number[] }): Promise<Inspection> {
      const { agent, pty: shellId } = pty(agentId)
      const screen = await terminals.inspect(shellId, options)
      if (!agent.shellId) return screen
      const live = current(agent) && screen.generation === registry.get(shellId).generation
      return { ...screen, sessionId: agent.id, generation: live ? agent.generation : -1, exited: screen.exited || !live }
    },
    write(agentId: string, data: string) { terminals.write(pty(agentId).pty, data) }
  }
}
