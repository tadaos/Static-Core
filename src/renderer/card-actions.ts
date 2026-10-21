import type { DesktopApi, Layout } from '../../packages/protocol'

// Card actions that wait on the main process. Each one is bound to the workspace it started in: after an await it
// reads that workspace's latest layout and writes only to it, whatever workspace is on screen by then.
export type Layouts = { get(workspaceId: string): Layout | undefined; set(workspaceId: string, layout: Layout): void; settled(): Promise<void> }

// A new session for the same card (L1.3); main also saved it in the layout and granted the remembered edges again.
export async function reopenCard(api: Pick<DesktopApi, 'reopen'>, layouts: Layouts, workspaceId: string, nodeId: string, resume: boolean) {
  await layouts.settled()
  const { session, program } = await api.reopen(workspaceId, nodeId, resume)
  const layout = layouts.get(workspaceId)
  if (!layout) return
  layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(node => {
    if (node.id !== nodeId) return node
    const { role: _, ...data } = node.data
    return { ...node, data: { ...data, program, sessionId: session.id, ...(session.role ? { role: session.role } : {}) } }
  }) })
}

// Only ended terminals and confirmed notes get here; the card's connections are revoked and removed with it.
export async function removeCard(api: Pick<DesktopApi, 'revokeEdge'>, layouts: Layouts, workspaceId: string, nodeId: string) {
  await layouts.settled()
  for (const edge of layouts.get(workspaceId)?.edges ?? []) if (edge.source === nodeId || edge.target === nodeId) await api.revokeEdge(workspaceId, edge.id).catch(() => {})
  const layout = layouts.get(workspaceId)
  if (!layout) return
  layouts.set(workspaceId, { nodes: layout.nodes.filter(node => node.id !== nodeId), edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) })
}
