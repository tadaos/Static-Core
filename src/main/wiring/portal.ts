import { session } from 'electron'
import { z } from 'zod'
import { CapabilitySchema, PortalNode } from '../../../packages/protocol'
import { PortalGrantConfirmation, PortalInterruptInput } from '../../../packages/protocol/portal'
import { PortalViews } from '../portal/views'
import { PortalBroker } from '../portal/broker'
import { PortalNavigation } from '../portal/navigation'
import { edgeCapabilities } from '../capabilities'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'

// Portal cards (§6.3) and the edges' capabilities, which bind a portal grant to the Portal's current instance.
export function wirePortalAndEdges(core: Core, launches: Launches, { dispatcher }: Services) {
  const { store, requests, window, id, registry, handle } = core
  // Portal cards (§6.3, B3.3a): PortalViews owns each card's <webview> guest (attach token, partition per workspace,
  // navigation policy). Only a Portal node of an open workspace's saved layout gets one; data.url is main's, written
  // as each navigation commits. Local network: localhost yes, private addresses only by a workspace policy (none yet).
  // Built before the capabilities: a portal grant binds the Portal's current instance and generation.
  const portalNode = (workspace: unknown, node: unknown) => PortalNode.parse({ workspaceId: workspace, portalId: node })
  const portals = new PortalViews({
    embedder: window.webContents,
    ownsNode: node => { try { const workspace = store.workspace(node.workspaceId); return !workspace.closed && workspace.layout.nodes.some(each => each.id === node.portalId && each.type === 'portal') } catch { return false } },
    sessionForPartition: partition => session.fromPartition(partition),
    navigation: new PortalNavigation(() => ({ allowPrivate: false })),
    deactivate: node => { if (!window.isDestroyed()) window.webContents.send('portal:deactivate', { workspaceId: node.workspaceId, portalId: node.portalId }) },
    persistUrl: (node, url) => {
      const layout = store.workspace(node.workspaceId).layout, saved = layout.nodes.find(each => each.id === node.portalId && each.type === 'portal')
      if (!saved) throw new Error('portal_not_found')
      if (saved.data.url === url) return
      saved.data.url = url
      store.saveLayout(node.workspaceId, layout)
    }
  })
  portals.lifecycle.onProgress(progress => { if (!window.isDestroyed()) window.webContents.send('portal:progress', progress) })
  // The Portal's current binding: the canonical snapshot, while its instance is not destroyed.
  const currentPortal = (node: PortalNode) => { try { const state = portals.lifecycle.snapshot(node); return state.destroyed ? undefined : state } catch { return undefined } }
  const capabilities = edgeCapabilities(store, registry, requests, {
    binding: node => currentPortal(node)?.binding,
    onInvalidate: listener => portals.lifecycle.onInvalidate(listener),
    onChange: listener => portals.lifecycle.onProgress(progress => listener(progress.binding)),
    grantChanged: (node, hasGrant) => { const state = currentPortal(node); if (state) portals.lifecycle.update(state.binding, { hasGrant }) }
  })
  // The CDP broker (§6.3, B3.2): an agent's command runs while it is the live, current agent of its card (same
  // workspace and generation; an invocation still its shell's active one), its workspace open, and its edge grants it.
  const portalBroker = new PortalBroker({
    views: portals,
    permits: (actor, binding) => capabilities.permitsPortal(actor, binding),
    live: actor => {
      try {
        const agent = registry.get(actor.agentId), workspace = store.workspace(actor.workspaceId)
        const current = !agent.shellId || registry.activeInvocation(agent.shellId)?.id === agent.id
        return agent.active && current && agent.workspaceId === actor.workspaceId && agent.generation === actor.generation && !workspace.closed && !launches.closing.has(actor.workspaceId)
      } catch { return false }
    },
    revokeNode: node => capabilities.revokePortalNode(node)
  })
  // A revoked grant cancels the Portal's queue, keeping the owner (the broker's own navigation is not its revocation).
  capabilities.onPortalRevoke((node, owner) => portalBroker.permissionRevoked(node, owner))
  dispatcher.usePortal({ broker: portalBroker, lifecycle: portals.lifecycle })
  // Interromper (the card's band) and Fechar/Remover of its workspace: the Portal's grants go and its queue stops.
  const interruptPortals = (workspaceId: string) => {
    for (const node of store.workspace(workspaceId).layout.nodes) if (node.type === 'portal') { try { portalBroker.interrupt(workspaceId, node.id) } catch { /* Nothing granted. */ } }
  }
  handle('portal:create', (workspace, node) => {
    const target = portalNode(workspace, node), saved = store.workspace(target.workspaceId).layout.nodes.find(each => each.id === target.portalId)
    return portals.create(target, typeof saved?.data.url === 'string' && saved.data.url ? saved.data.url : undefined)
  })
  handle('portal:bounds', input => portals.updateBounds(input))
  handle('portal:navigate', input => portals.navigate(input))
  handle('portal:history', input => portals.history(input))
  handle('portal:state', (workspace, node) => { try { return portals.lifecycle.snapshot(portalNode(workspace, node)) } catch { return null } })
  handle('portal:destroy', (workspace, node) => { try { portals.destroy(portals.lifecycle.snapshot(portalNode(workspace, node)).binding) } catch { /* Already gone. */ } })
  // The human's controls over an agent driving the page (B3.3b): Interromper needs no binding (it revokes the node's
  // grants and cancels its queue); Retomar automação, after the user closed DevTools, gives the page a new generation.
  handle('portal:interrupt', input => { const node = PortalInterruptInput.parse(input); portalBroker.interrupt(node.workspaceId, node.portalId) })
  handle('portal:recover', input => { portalBroker.recover(PortalNode.parse(input)) })
  handle('edge:status', workspace => capabilities.status(id.parse(workspace)))
  // Optional legacy identity proof: stale proofs are refused, but remembered
  // connections rebind without a dialogue or portalConfirmed requirement.
  handle('edge:authorize', (workspace, edgeId, selection, confirmation) => capabilities.authorize(id.parse(workspace), z.string().max(200).parse(edgeId), z.array(CapabilitySchema).max(4).parse(selection),
    confirmation === undefined ? undefined : PortalGrantConfirmation.parse(confirmation)))
  handle('edge:revoke', (workspace, edgeId) => capabilities.revoke(id.parse(workspace), z.string().max(200).parse(edgeId)))
  return { capabilities, interruptPortals }
}
export type Edges = ReturnType<typeof wirePortalAndEdges>
