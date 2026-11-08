import type { Layout } from '../../../packages/protocol'
import { ComponentSwitchInput, type ComponentManifest, type ComponentSwitchResult } from '../../../packages/protocol/components'

// C1 (acabamentos, decisions 3 and 4): a card switches between a factory component and a user copy of it.
export type SwitchPackage = { manifest: ComponentManifest, factory: boolean }
// A component node of an open workspace's current layout; componentOrigin: what an earlier switch saved in it.
export type SwitchNode = { workspaceId: string, nodeId: string, componentId: string, componentOrigin?: string }
export type SwitchDeps = {
  // The node now (sync): an open workspace, the current layout, type component; else throws component_not_found.
  node(workspaceId: string, nodeId: string): SwitchNode
  // The installed package (factory wins an id) with a valid manifest; throws otherwise.
  load(componentId: string): Promise<SwitchPackage>
  // The studio's reservation gate (ComponentReservationGate): a package read across an install or a delete is refused.
  ticket(componentId: string): number
  valid(componentId: string, ticket: number): boolean
  // Advances the card's generation and ends its instance, ports, watcher, expose/listening and calls in flight.
  end(workspaceId: string, nodeId: string): void
  // Publishes the switch: the node's data in the saved layout (componentSwitchedData).
  save(node: SwitchNode, result: ComponentSwitchResult): void
  closed(): boolean
}
const fail = (code: string): never => { throw new Error(code) }

// Decision 3: only factory ↔ a user package whose manifest's origin is that factory id. A copy that is gone or whose
// manifest no longer parses can still go back to the origin main saved in the node when it switched to it; a copy
// that parses decides by its own manifest. Two user packages, or two factory ones, never relate.
export function switchRelated(from: { id: string, pkg: SwitchPackage | null, recorded?: string }, to: { id: string, pkg: SwitchPackage }) {
  if (from.id === to.id) return false
  if (to.pkg.factory) return from.pkg ? !from.pkg.factory && from.pkg.manifest.origin === to.id : from.recorded === to.id
  return Boolean(from.pkg?.factory) && to.pkg.manifest.origin === from.id
}

// The renderer's layout saves never change a saved component card's identity: its componentId and componentOrigin are
// main's (component:switch writes them). A save the renderer sent before a switch landed, arriving after it, keeps
// everything it carries (moves, sizes, titles, edges, new cards) and the switched identity, with no later save to
// repair it. A new card (no saved node with its id) brings its own.
export function keepComponentIdentity(saved: Layout, incoming: Layout): Layout {
  const identity = new Map(saved.nodes.filter(node => node.type === 'component').map(node => [node.id, node.data]))
  return {
    ...incoming,
    nodes: incoming.nodes.map(node => {
      const kept = identity.get(node.id)
      if (!kept || node.type !== 'component') return node
      const { componentId: _id, componentOrigin: _origin, ...data } = node.data
      return { ...node, data: { ...data, componentId: kept.componentId, ...(kept.componentOrigin !== undefined ? { componentOrigin: kept.componentOrigin } : {}) } }
    })
  }
}

// component:switch (decision 4). Both packages are read with awaits; after them, synchronously up to the publication,
// the node is read again (still this workspace's, open, the same component and recorded origin) and the studio's
// tickets checked, so a concurrent switch, a removal, a close or an install refuses this one. The card's instance ends
// before the layout changes; a reservation already reading the old package is refused (its epoch and componentId
// change); the old proof no longer matches a live binding. No grant, setting or secret is copied: the target's own,
// under its id, apply by the current policy (it asks again for what was never granted).
export async function switchComponent(deps: SwitchDeps, input: unknown): Promise<ComponentSwitchResult> {
  if (deps.closed()) fail('component_shutdown')
  const parsed = ComponentSwitchInput.safeParse(input)
  if (!parsed.success) return fail('component_protocol_invalid')
  const { workspaceId, nodeId, componentId } = parsed.data
  const before = deps.node(workspaceId, nodeId)
  if (before.componentId === componentId) fail('component_switch_denied')
  const tickets = [before.componentId, componentId].map(id => [id, deps.ticket(id)] as const)
  const from = await deps.load(before.componentId).catch(() => null)
  const to = await deps.load(componentId).catch(() => fail('component_manifest_invalid'))
  if (!switchRelated({ id: before.componentId, pkg: from, recorded: before.componentOrigin }, { id: componentId, pkg: to })) fail('component_switch_denied')
  if (deps.closed()) fail('component_shutdown')
  const now = deps.node(workspaceId, nodeId)
  if (now.componentId !== before.componentId || now.componentOrigin !== before.componentOrigin || tickets.some(([id, ticket]) => !deps.valid(id, ticket))) fail('component_document_changed')
  const result: ComponentSwitchResult = to.factory ? { componentId } : { componentId, componentOrigin: before.componentId }
  deps.end(workspaceId, nodeId)
  deps.save(now, result)
  return result
}
