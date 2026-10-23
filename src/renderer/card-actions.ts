import type { CanvasNode, Capability, DesktopApi, Layout } from '../../packages/protocol'
import { startupMessage } from './startup-message'

// Card actions that wait on the main process. Each one is bound to the workspace it started in: after an await it
// reads that workspace's latest layout and writes only to it, whatever workspace is on screen by then.
export type Layouts = { get(workspaceId: string): Layout | undefined; set(workspaceId: string, layout: Layout): void; settled(): Promise<void> }

// A new session for the same card (L1.3); main also saved it in the layout, granted the remembered edges again and ran
// the card's startup (Continuar: with the resume) with Enter (§6.1 §4). Returns what to tell the user when that did
// not run or the resume was left out.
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

// Only ended terminals and confirmed notes get here; the card's connections are revoked and removed with it.
export async function removeCard(api: Pick<DesktopApi, 'revokeEdge'>, layouts: Layouts, workspaceId: string, nodeId: string) {
  await layouts.settled()
  for (const edge of layouts.get(workspaceId)?.edges ?? []) if (edge.source === nodeId || edge.target === nodeId) await api.revokeEdge(workspaceId, edge.id).catch(() => {})
  const layout = layouts.get(workspaceId)
  if (!layout) return
  layouts.set(workspaceId, { ...layout, nodes: layout.nodes.filter(node => node.id !== nodeId), edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) })
}

// Connecting is permitting (L4.2, the user's change to Plano §4.4): an edge gets by default every capability that
// applies to its pair. A terminal reads and edits a note and sends requests to another terminal: an agent runs in a
// Terminal card (L4.4), so the ask is remembered on the edge and main grants it only while an agent holds the target,
// never to the shell itself. A terminal drives a Portal (B3.3b), granted only through the identity dialog.
export function defaultCapabilities(source: CanvasNode | undefined, target: CanvasNode | undefined): Capability[] {
  if (source?.type !== 'terminal' || !target || target.id === source.id) return []
  if (target.type === 'note') return ['read-note', 'edit-note']
  if (target.type === 'portal') return ['portal']
  if (target.type === 'terminal') return ['ask']
  return []
}

// The edges one connection creates: each direction of the pair that grants something (two agents: ask both ways;
// a note dragged onto a terminal: the terminal's edge to it), skipping a direction that already has an edge.
export function plannedEdges(layout: Layout, source: string, target: string): { error: string } | { source: string; target: string; capabilities: Capability[] }[] {
  const find = (id: string) => layout.nodes.find(node => node.id === id)
  const directions = [[source, target], [target, source]].map(([from, to]) => ({ source: from, target: to, capabilities: defaultCapabilities(find(from), find(to)) })).filter(edge => edge.capabilities.length)
  if (!directions.length) return { error: source === target ? 'Um card não se liga a si mesmo.' : 'Esses cards não têm o que conceder um ao outro: ligue um terminal a outro terminal, a uma nota ou a um Portal.' }
  return directions.filter(edge => !layout.edges.some(other => other.source === edge.source && other.target === edge.target))
}

// The edges are saved first (main authorizes against the saved layout), then granted. An end that is not live keeps
// the set as remembered, as after a restart: the label says it needs authorization and Reabrir grants it. An edge to a
// Portal is saved but not granted here: its ids are returned for the identity dialog (B3.3b), the only way to grant it.
export async function connectCards(api: Pick<DesktopApi, 'authorizeEdge'>, layouts: Layouts, workspaceId: string, source: string, target: string): Promise<string[]> {
  await layouts.settled()
  const layout = layouts.get(workspaceId)
  if (!layout) return []
  const planned = plannedEdges(layout, source, target)
  if ('error' in planned) throw new Error(planned.error)
  const added = planned.map(edge => ({ id: crypto.randomUUID(), source: edge.source, target: edge.target, data: { capabilities: edge.capabilities } }))
  if (!added.length) throw new Error('Esses cards já estão conectados.')
  layouts.set(workspaceId, { ...layout, edges: [...layout.edges, ...added] })
  await layouts.settled()
  const portal = added.filter(edge => edge.data.capabilities.includes('portal'))
  // Only an end that is closed or from an earlier run, or a Terminal with no agent yet (the ask waits for one), is
  // expected here; anything else (a vanished edge, a duplicate) would leave the label with no clue, so it is reported.
  const problems: string[] = []
  for (const edge of added) if (!portal.includes(edge)) await api.authorizeEdge(workspaceId, edge.id, edge.data.capabilities).catch(error => {
    const message = error instanceof Error ? error.message : String(error)
    if (!/não existe nesta execução|encerrada|Capability ask não se aplica a este destino/.test(message)) problems.push(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
  })
  if (problems.length) throw new Error(`Conexão criada sem permissões: ${problems.join('; ')}`)
  return portal.map(edge => edge.id)
}

// "Ligar a…" (L4.3): every other card of the workspace; one where connecting adds nothing says why.
export function linkTargets(layout: Layout, nodeId: string): { id: string; title: string; hint?: string }[] {
  return layout.nodes.filter(node => node.id !== nodeId).map(node => {
    const planned = plannedEdges(layout, nodeId, node.id)
    return { id: node.id, title: String(node.data.title), ...('error' in planned ? { hint: 'nada a conceder' } : planned.length ? {} : { hint: 'já ligado' }) }
  })
}
