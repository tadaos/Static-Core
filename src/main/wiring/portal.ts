import { join } from 'node:path'
import { app, session } from 'electron'
import { PortalNode } from '../../../packages/protocol'
import { PortalInterruptInput, type PortalBinding } from '../../../packages/protocol/portal'
import { PortalViews } from '../portal/views'
import { PortalBroker } from '../portal/broker'
import { PortalNavigation } from '../portal/navigation'
import type { WebviewAttach } from '../webview-attach'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'

// The live agent of a conversation: same workspace and generation, its workspace open and not closing. The Portal's broker
// and the components' reads (v1.2 §13) judge an actor by it.
export const liveAgent = ({ registry, store }: Core, launches: Launches) => (actor: { workspaceId: string; agentId: string; generation: number }) => {
  try {
    const agent = registry.get(actor.agentId), workspace = store.workspace(actor.workspaceId)
    return !!agent.engineConversation && agent.active && agent.workspaceId === actor.workspaceId && agent.generation === actor.generation && !workspace.closed && !launches.closing.has(actor.workspaceId)
  } catch { return false }
}
const samePortal =(a: PortalBinding, b: PortalBinding) => a.workspaceId === b.workspaceId && a.portalId === b.portalId && a.instance === b.instance && a.generation === b.generation

// Portal cards (§6.3). An agent drives a Portal while its card is connected to the Portal's (5.34): no grant, no
// confirmation; the edge is the permission.
export function wirePortalAndEdges(core: Core, launches: Launches, { dispatcher }: Services, attach: WebviewAttach) {
  const { store, requests, window, handle } = core
  // Portal cards (§6.3, B3.3a): PortalViews owns each card's <webview> guest (attach token, partition per workspace,
  // navigation policy). Only a Portal node of an open workspace's saved layout gets one; data.url is main's, written
  // as each navigation commits. Local network: localhost yes, private addresses only by a workspace policy (none yet).
  const portalNode = (workspace: unknown, node: unknown) => PortalNode.parse({ workspaceId: workspace, portalId: node })
  const portals = new PortalViews({
    attach,
    embedder: window.webContents,
    ownsNode: node => { try { const workspace = store.workspace(node.workspaceId); return !workspace.closed && workspace.layout.nodes.some(each => each.id === node.portalId && each.type === 'portal') } catch { return false } },
    sessionForPartition: partition => session.fromPartition(partition),
    navigation: new PortalNavigation(() => ({ allowPrivate: false })),
    // D51c: a page's download, saved without a dialog where the agent can read it.
    downloadDir: node => join(app.getPath('userData'), 'portal-downloads', node.portalId),
    deactivate: node => { if (!window.isDestroyed()) window.webContents.send('portal:deactivate', { workspaceId: node.workspaceId, portalId: node.portalId }) },
    persistUrl: (node, url) => {
      const layout = store.workspace(node.workspaceId).layout, saved = layout.nodes.find(each => each.id === node.portalId && each.type === 'portal')
      if (!saved) throw new Error('portal_not_found')
      if (saved.data.url === url) return
      saved.data.url = url
      store.saveLayout(node.workspaceId, layout)
    }
  })
  // The Portal cards each project has: one that leaves the saved layout takes its downloads along, unless another project
  // has a card with its id (a layout copied with its ids): the folder is that one's too.
  const portalIds = (workspaceId: string) => new Set(store.workspace(workspaceId).layout.nodes.filter(node => node.type === 'portal').map(node => node.id))
  const cards = new Map(store.list().map(workspace => [workspace.id, portalIds(workspace.id)]))
  const forget = (workspaceId: string, present: Set<string>) => {
    const before = cards.get(workspaceId)
    if (present.size) cards.set(workspaceId, present); else cards.delete(workspaceId)
    for (const portalId of before ?? []) {
      if (present.has(portalId) || [...cards.values()].some(ids => ids.has(portalId))) continue
      void portals.removeDownloads({ workspaceId, portalId }).catch(error => console.error('staticCore: Portal downloads not removed', error))
    }
  }
  store.onLayoutSaved(workspaceId => forget(workspaceId, portalIds(workspaceId)))
  portals.lifecycle.onProgress(progress => { if (!window.isDestroyed()) window.webContents.send('portal:progress', progress) })
  // The Portal's current binding: the canonical snapshot, while its instance is not destroyed.
  const currentPortal = (node: PortalNode) => { try { const state = portals.lifecycle.snapshot(node); return state.destroyed ? undefined : state } catch { return undefined } }
  // The CDP broker (§6.3, B3.2): an agent's command runs while it is live (liveAgent), the binding the
  // Portal's current one, and its card connected to the Portal's.
  const portalBroker = new PortalBroker({
    views: portals,
    permits: (actor, binding) => {
      const current = currentPortal({ workspaceId: binding.workspaceId, portalId: binding.portalId })
      return !!current && samePortal(current.binding, binding) && actor.workspaceId === binding.workspaceId && requests.connected(actor.agentId, binding.portalId)
    },
    live: liveAgent(core, launches),
    // Nothing to revoke: Interromper cancels the queue; the connection stays and the agent may command again.
    revokeNode: () => {}
  })
  dispatcher.usePortal({ broker: portalBroker, lifecycle: portals.lifecycle })
  // Interromper (the card's band) and Fechar/Remover of its workspace: the Portal's queue stops.
  const interruptPortals = (workspaceId: string) => {
    for (const node of store.workspace(workspaceId).layout.nodes) if (node.type === 'portal') { try { portalBroker.interrupt(workspaceId, node.id) } catch { /* Nothing running. */ } }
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
  // The human's controls over an agent driving the page (B3.3b): Interromper needs no binding (it cancels the node's
  // queue); Retomar automação, after the user closed DevTools, gives the page a new generation.
  handle('portal:interrupt', input => { const node = PortalInterruptInput.parse(input); portalBroker.interrupt(node.workspaceId, node.portalId) })
  handle('portal:recover', input => { portalBroker.recover(PortalNode.parse(input)) })
  // A project was removed (no layout save tells it): the downloads of its Portals go with it.
  return { interruptPortals, portals, removeWorkspace: (workspaceId: string) => forget(workspaceId, new Set()) }
}
export type Edges = ReturnType<typeof wirePortalAndEdges>
