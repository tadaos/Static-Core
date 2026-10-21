// "Reabrir" (resume=false) and "Continuar conversa" (resume=true) for a card whose session ended or belongs to an
// earlier run (Plano §16, L1.3). The node keeps its id and edges; the capabilities the user last chose on those edges
// (data.capabilities) are granted again, through the same authorize path, wherever the other end is live.
import type { Capability, Layout, ReopenResult } from '../../packages/protocol'

type Program = ReopenResult['program']
const PROGRAMS: readonly string[] = ['pwsh', 'claude', 'codex']
export type ReopenDeps = {
  layout(workspaceId: string): Layout
  save(workspaceId: string, layout: Layout): void
  sessions(workspaceId: string): { id: string; provider: string; active: boolean }[]
  launch(workspaceId: string, program: Program, roleName: string | null, resume?: string): Promise<ReopenResult['session']>
  stop(sessionId: string): void
  authorize(workspaceId: string, edgeId: string, capabilities: Capability[]): Capability[]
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
    if (resume && typeof node.data.providerId !== 'string') throw new Error('Este card não tem conversa registrada para continuar')
    const role = node.data.role as { name?: string } | undefined
    const session = await deps.launch(workspaceId, program as Program, role?.name ?? null, resume ? String(node.data.providerId) : undefined)
    // The card may have changed while the launch was pending; then the new session belongs to nobody.
    let layout: Layout
    try {
      layout = deps.layout(workspaceId)
      const saved = layout.nodes.find(node => node.id === nodeId)
      if (!saved) throw new Error('O card foi removido durante a reabertura')
      if (saved.data.sessionId !== before) throw new Error('O card mudou durante a reabertura')
      const { role: _, ...data } = saved.data
      saved.data = { ...data, program, sessionId: session.id, ...(session.role ? { role: session.role } : {}) }
      // Edges are authorized against the saved layout, so the new session id goes there first.
      deps.save(workspaceId, layout)
    } catch (error) { deps.stop(session.id); throw error }
    const granted: ReopenResult['granted'] = {}
    for (const edge of layout.edges) {
      const remembered = edge.data?.capabilities ?? []
      if (!remembered.length || (edge.source !== nodeId && edge.target !== nodeId)) continue
      // The other end may be closed; its own reopen grants the edge later. The label shows what is in effect.
      try { granted[edge.id] = deps.authorize(workspaceId, edge.id, remembered) } catch {}
    }
    return { session, program: program as Program, granted }
  }
  return async (workspaceId: string, nodeId: string, resume: boolean) => {
    const key = `${workspaceId}/${nodeId}`
    if (inFlight.has(key)) throw new Error('Este card já está sendo reaberto')
    inFlight.add(key)
    try { return await reopen(workspaceId, nodeId, resume) } finally { inFlight.delete(key) }
  }
}
