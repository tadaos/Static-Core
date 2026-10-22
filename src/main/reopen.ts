// "Reabrir" (resume=false) and "Continuar conversa" (resume=true) for a card whose session ended or belongs to an
// earlier run (Plano §16, L1.3; L4.4 F3). The node keeps its id and edges; the capabilities the user last chose on those
// edges (data.capabilities) are granted again, through the same authorize path, wherever the other end is live.
// The card reopens as a Terminal (pwsh) and gets a line to pre-type, never run: Reabrir the card's last agent command
// (data.agentCommand, without prompts or resume), Continuar the same with the conversation its SessionStart confirmed
// (data.agent). A legacy agent card (program claude/codex) becomes a Terminal this way, by the user's choice, one card
// at a time, with its saved conversation; its requests and grants are not carried over.
import type { Capability, Layout, ReopenResult } from '../../packages/protocol'
import { agentCommandLine, type AgentCommand } from './agent-invocation'

const PROGRAMS: readonly string[] = ['pwsh', 'claude', 'codex']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export type ReopenDeps = {
  layout(workspaceId: string): Layout
  save(workspaceId: string, layout: Layout): void
  sessions(workspaceId: string): { id: string; provider: string; active: boolean }[]
  launch(workspaceId: string, program: 'pwsh', roleName: null): Promise<ReopenResult['session']>
  stop(sessionId: string): void
  authorize(workspaceId: string, edgeId: string, capabilities: Capability[]): Capability[]
}

// The line to pre-type for this card, or undefined; throws when Continuar has no conversation to continue.
function prefillFor(data: Record<string, unknown>, program: string, resume: boolean): string | undefined {
  if (program !== 'pwsh') {
    const provider = program as AgentCommand['provider']
    if (!resume) return agentCommandLine({ provider, argv: [] })
    if (typeof data.providerId !== 'string' || !UUID.test(data.providerId)) throw new Error('Este card não tem conversa registrada para continuar')
    return agentCommandLine({ provider, argv: [] }, data.providerId)
  }
  const agent = data.agent as { provider?: unknown; providerId?: unknown } | undefined
  const remembered = data.agentCommand as AgentCommand | undefined
  // The card's startup (§6.1, set in Opções or by the migration) comes first; A1c types it through launchStartup.
  if (!resume) return typeof data.startup === 'string' && data.startup ? data.startup + ' ' : remembered ? agentCommandLine(remembered) : undefined
  if ((agent?.provider !== 'claude' && agent?.provider !== 'codex') || typeof agent.providerId !== 'string' || !UUID.test(agent.providerId)) throw new Error('Este card não tem conversa registrada para continuar')
  return agentCommandLine(remembered?.provider === agent.provider ? remembered : { provider: agent.provider, argv: [] }, agent.providerId)
}

export function cardReopener(deps: ReopenDeps) {
  // One reopen per card at a time: a second click while the first launch is pending would start a second session.
  const inFlight = new Set<string>()
  async function reopen(workspaceId: string, nodeId: string, resume: boolean): Promise<ReopenResult> {
    const node = deps.layout(workspaceId).nodes.find(node => node.id === nodeId)
    if (node?.type !== 'terminal') throw new Error('Card de terminal inexistente')
    const before = node.data.sessionId
    const previous = deps.sessions(workspaceId).find(session => session.id === before)
    if (previous?.active) throw new Error('O terminal deste card ainda está ativo')
    const program = String(previous?.provider ?? node.data.program ?? node.data.title)
    if (!PROGRAMS.includes(program)) throw new Error('Programa do card desconhecido')
    const prefill = prefillFor(node.data, program, resume)
    const session = await deps.launch(workspaceId, 'pwsh', null)
    // The card may have changed while the launch was pending; then the new session belongs to nobody.
    let layout: Layout
    try {
      layout = deps.layout(workspaceId)
      const saved = layout.nodes.find(node => node.id === nodeId)
      if (!saved) throw new Error('O card foi removido durante a reabertura')
      if (saved.data.sessionId !== before) throw new Error('O card mudou durante a reabertura')
      // A Terminal has no role of its own: an agent typed in it gets the project's.
      const { role: _, ...data } = saved.data
      saved.data = { ...data, program: 'pwsh', sessionId: session.id }
      // Edges are authorized against the saved layout, so the new session id goes there first.
      deps.save(workspaceId, layout)
    } catch (error) { deps.stop(session.id); throw error }
    const granted: ReopenResult['granted'] = {}
    for (const edge of layout.edges) {
      const remembered = edge.data?.capabilities ?? []
      if (!remembered.length || (edge.source !== nodeId && edge.target !== nodeId)) continue
      // The other end may be closed; its own reopen grants the edge later. A remembered ask toward this card waits for
      // its agent (granted again at its SessionStart). The label shows what is in effect.
      try { granted[edge.id] = deps.authorize(workspaceId, edge.id, remembered) } catch {}
    }
    return { session, program: 'pwsh', granted, ...(prefill ? { prefill } : {}) }
  }
  return async (workspaceId: string, nodeId: string, resume: boolean) => {
    const key = `${workspaceId}/${nodeId}`
    if (inFlight.has(key)) throw new Error('Este card já está sendo reaberto')
    inFlight.add(key)
    try { return await reopen(workspaceId, nodeId, resume) } finally { inFlight.delete(key) }
  }
}
