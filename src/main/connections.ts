// Connections are the whole permission (5.34, the user's decision after D22): two cards linked by an edge of the
// saved layout interact as they please, in both directions, whoever runs in them. No grant is recorded anywhere:
// every check reads the layout, so adding or removing an edge takes effect at once, also for an in-flight command.
import type { Store } from './store'
import type { SessionRegistry } from './session-registry'
import { LayoutSchema, type Layout } from '../../packages/protocol'

export function edgeConnections(store: Store, registry: SessionRegistry) {
  const layouts = new Map<string, { serialized: string; layout: Layout }>()
  // The persisted revision is read on every check; only the parse is cached.
  const layoutOf = (workspaceId: string): Layout | undefined => {
    const row = store.db.prepare('SELECT layout,closed FROM workspaces WHERE id=?').get(workspaceId) as { layout: string; closed: number } | undefined
    if (!row || row.closed) { layouts.delete(workspaceId); return undefined }
    const cached = layouts.get(workspaceId)
    if (cached?.serialized === row.layout) return cached.layout
    const layout = LayoutSchema.parse(JSON.parse(row.layout))
    layouts.set(workspaceId, { serialized: row.layout, layout })
    return layout
  }
  // A session (a shell, or an agent's invocation in it) belongs to its Terminal card.
  const cardOf = (id: string) => { try { const session = registry.get(id); return { workspaceId: session.workspaceId, cardId: session.shellId ?? session.id } } catch { return undefined } }
  const terminalNode = (layout: Layout, cardId: string) => layout.nodes.find(node => node.type === 'terminal' && node.data.sessionId === cardId)?.id
  // origin: a session id. target: a session id (a terminal) or a node id (a note, a Portal, a component).
  function connected(origin: string, target: string): boolean {
    if (origin === target) return false
    const from = cardOf(origin)
    // v2 V5 (§6.4 §23): a component's dispatch has its node as origin; the edge is the same in both directions.
    // Only a component node is ever such an origin (never a note or a Portal).
    if (!from) {
      const to = cardOf(target)
      const layout = to && layoutOf(to.workspaceId)
      return !!layout && layout.nodes.some(node => node.id === origin && node.type === 'component') && connected(target, origin)
    }
    const layout = layoutOf(from.workspaceId)
    if (!layout) return false
    const a = terminalNode(layout, from.cardId)
    if (!a) return false
    const to = cardOf(target)
    const b = to ? (to.workspaceId === from.workspaceId ? terminalNode(layout, to.cardId) : undefined) : layout.nodes.some(node => node.id === target) ? target : undefined
    if (!b || a === b) return false
    return layout.edges.some(edge => (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a))
  }
  return { connected }
}
