import type { DesktopApi, Layout } from '../../packages/protocol'
import { componentSwitchedData } from '../../packages/protocol/components'
import { startupMessage } from './startup-message'

// Card actions that wait on the main process. Each one is bound to the workspace it started in: after an await it
// reads that workspace's latest layout and writes only to it, whatever workspace is on screen by then.
export type Layouts = { get(workspaceId: string): Layout | undefined; set(workspaceId: string, layout: Layout): void; settled(): Promise<void> }

// A new session for the same card (L1.3); main also saved it in the layout and ran the card's startup (Continuar:
// with the resume) with Enter (§6.1 §4). Its connections stay in effect for the new session. Returns what to tell
// the user when that did not run or the resume was left out.
export async function reopenCard(api: Pick<DesktopApi, 'reopen'>, layouts: Layouts, workspaceId: string, nodeId: string, resume: boolean): Promise<string | null> {
  await layouts.settled()
  const { session, program, startup, resume: resumed } = await api.reopen(workspaceId, nodeId, resume)
  const layout = layouts.get(workspaceId)
  if (layout) layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(node => {
    if (node.id !== nodeId) return node
    const { role: _, ...data } = node.data
    return { ...node, data: { ...data, program, sessionId: session.id, ...(session.role ? { role: session.role } : {}) } }
  }) })
  return startupMessage(startup, resumed)
}

// C1 (acabamentos, decision 4): main switches the card's component and saves the node; then the same change goes into
// this workspace's latest layout (its next save carries it) and the card reserves the new package. The saves sent
// before are awaited first, so none of them crosses main's write with the old componentId.
export async function switchCard(api: Pick<DesktopApi, 'componentSwitch'>, layouts: Layouts, workspaceId: string, nodeId: string, componentId: string) {
  await layouts.settled()
  const result = await api.componentSwitch(workspaceId, nodeId, componentId)
  const layout = layouts.get(workspaceId)
  if (layout) layouts.set(workspaceId, { ...layout, nodes: layout.nodes.map(node => node.id === nodeId ? { ...node, data: componentSwitchedData(node.data, result) } : node) })
  await layouts.settled()
}

// Only ended terminals and confirmed notes get here; the card's connections go with it.
export async function removeCard(layouts: Layouts, workspaceId: string, nodeId: string) {
  await layouts.settled()
  const layout = layouts.get(workspaceId)
  if (!layout) return
  layouts.set(workspaceId, { ...layout, nodes: layout.nodes.filter(node => node.id !== nodeId), edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) })
}

// A connection is the whole permission (5.34): one edge per pair, direction irrelevant, between any two different
// cards. Connected cards interact freely; main reads the saved layout on every request.
export const connected = (layout: Layout, a: string, b: string) => layout.edges.some(edge => (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a))
export function plannedEdge(layout: Layout, source: string, target: string): { error: string } | { source: string; target: string } | null {
  if (source === target) return { error: 'Um card não se liga a si mesmo.' }
  if (!layout.nodes.some(node => node.id === source) || !layout.nodes.some(node => node.id === target)) return { error: 'Card inexistente.' }
  return connected(layout, source, target) ? null : { source, target }
}

// The edge is saved in the layout; nothing else to do, main sees it on the next request.
export async function connectCards(layouts: Layouts, workspaceId: string, source: string, target: string): Promise<void> {
  await layouts.settled()
  const layout = layouts.get(workspaceId)
  if (!layout) return
  const planned = plannedEdge(layout, source, target)
  if (planned && 'error' in planned) throw new Error(planned.error)
  if (!planned) throw new Error('Esses cards já estão conectados.')
  layouts.set(workspaceId, { ...layout, edges: [...layout.edges, { id: crypto.randomUUID(), source: planned.source, target: planned.target }] })
  await layouts.settled()
}

// "Ligar a…" (L4.3): every other card of the workspace; one already linked says so.
export function linkTargets(layout: Layout, nodeId: string): { id: string; title: string; hint?: string }[] {
  return layout.nodes.filter(node => node.id !== nodeId).map(node => ({ id: node.id, title: String(node.data.title), ...(connected(layout, nodeId, node.id) ? { hint: 'já ligado' } : {}) }))
}
