// Card data that belongs to main (L1.3, L4.4): whatever the renderer sends for these fields is ignored.
// - data.providerId: a legacy agent card's conversation, confirmed by its SessionStart ("Continuar conversa").
// - data.agent: a Terminal's last agent and the conversation its SessionStart confirmed ({ provider, providerId }).
// - data.agentCommand: a Terminal's last agent command, the user's options only ({ provider, argv }, "Reabrir").
// Each comes from this run when known, else from the saved node. A legacy card turned into a Terminal by Reabrir or
// Continuar (the user's choice, one card at a time) carries its conversation over as data.agent.
import type { Layout } from '../../packages/protocol'
import type { AgentCommand } from './agent-invocation'

export type CardAgent = { provider: 'claude' | 'codex'; providerId: string }
export type LiveCardData = {
  // Keyed by the node's data.sessionId (the PTY's id).
  providerId(sessionId: string): string | undefined
  agent(sessionId: string): CardAgent | undefined
  command(sessionId: string): AgentCommand | undefined
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const programOf = (data: Record<string, unknown>) => String(data.program ?? data.title)
const isAgent = (value: unknown): value is CardAgent => {
  const agent = value as Partial<CardAgent> | undefined
  return !!agent && (agent.provider === 'claude' || agent.provider === 'codex') && typeof agent.providerId === 'string' && UUID.test(agent.providerId)
}
const isCommand = (value: unknown): value is AgentCommand => {
  const command = value as Partial<AgentCommand> | undefined
  return !!command && (command.provider === 'claude' || command.provider === 'codex') && Array.isArray(command.argv) && command.argv.every(arg => typeof arg === 'string')
}

export function withMainData(layout: Layout, saved: Layout, live: LiveCardData): Layout {
  const before = new Map(saved.nodes.map(node => [node.id, node.data as Record<string, unknown>]))
  for (const node of layout.nodes) {
    const previous = before.get(node.id), sessionId = node.data.sessionId
    delete node.data.providerId; delete node.data.agent; delete node.data.agentCommand
    if (node.type !== 'terminal') continue
    if (programOf(node.data) !== 'pwsh') {
      const providerId = (sessionId ? live.providerId(sessionId) : undefined) ?? previous?.providerId
      if (typeof providerId === 'string') node.data.providerId = providerId
      continue
    }
    const legacy = previous && (programOf(previous) === 'claude' || programOf(previous) === 'codex') && typeof previous.providerId === 'string' ? { provider: programOf(previous), providerId: previous.providerId } : undefined
    const agent = (sessionId ? live.agent(sessionId) : undefined) ?? previous?.agent ?? legacy
    const command = (sessionId ? live.command(sessionId) : undefined) ?? previous?.agentCommand
    if (isAgent(agent)) node.data.agent = { provider: agent.provider, providerId: agent.providerId }
    if (isCommand(command)) node.data.agentCommand = { provider: command.provider, argv: [...command.argv] }
  }
  return layout
}
