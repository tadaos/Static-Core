// Grants bind the concrete identities at both ends (L4.4 F3): an agent's invocation, not its Terminal card. When the
// agent holding a card changes (a new one confirmed by its SessionStart, or the current one ended, leaving the shell as
// the end again), main grants again the selection the user last chose on that card's edges (edge.data.capabilities),
// through the same authorize path as the UI. Without a remembered selection nothing is invented; an edge whose other
// end is not live, or a destination with no agent for a remembered ask, stays remembered.
import type { Capability, Layout } from '../../packages/protocol'

export function regrantCard(layout: Layout, cardId: string, authorize: (edgeId: string, selection: Capability[]) => Capability[]): Record<string, Capability[]> {
  const node = layout.nodes.find(node => node.type === 'terminal' && node.data.sessionId === cardId)
  const granted: Record<string, Capability[]> = {}
  if (!node) return granted
  for (const edge of layout.edges) {
    const remembered = edge.data?.capabilities ?? []
    if (!remembered.length || (edge.source !== node.id && edge.target !== node.id)) continue
    try { granted[edge.id] = authorize(edge.id, remembered) } catch {}
  }
  return granted
}
