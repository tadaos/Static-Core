import type { Layout } from '../../../packages/protocol'
import type { ComponentAgents } from '../components/agents'
import type { Invocations } from '../invocations'
import type { SessionRegistry } from '../session-registry'

// The registry's side of a component's agents (§6.4 §8): a session revoked (an agent that ended while its shell stays
// open, a shell that ended) forgets its activity, and that or a card's association changing notifies the project's
// agents; nothing waits for a save, a hook or a poll. Returns the unsubscribe, called at shutdown.
export function watchAgents(registry: Pick<SessionRegistry, 'onRevoke' | 'onAssociation' | 'get'>, agents: Pick<ComponentAgents, 'forget'>, notify: (workspaceId: string) => void) {
  const changed = (id: string) => { let workspaceId; try { workspaceId = registry.get(id).workspaceId } catch { return } notify(workspaceId) }
  const off = [
    registry.onRevoke(id => { agents.forget(id); changed(id) }),
    registry.onAssociation(cardId => changed(cardId))
  ]
  return () => { for (const each of off) each() }
}
// The CLI's invocation lifecycle (reserve, started, ended) goes from the pipe straight to Invocations: each answered
// call is a change of the shell's agent, notified after it. Everything else is Invocations itself.
export function observedInvocations(invocations: Invocations, notify: (workspaceId: string) => void): Invocations {
  return new Proxy(invocations, {
    get(target, key, receiver) {
      if (key !== 'connection') return Reflect.get(target, key, receiver)
      return () => {
        const connection = target.connection()
        return { ...connection, rpc: async (...args: Parameters<typeof connection.rpc>) => { try { return await connection.rpc(...args) } finally { notify(args[0].workspaceId) } } }
      }
    }
  })
}
// What a component sees of a project's cards: its terminals' id, session, name and preset, in order. Geometry,
// selection, edges and other cards are not part of it, so moving or resizing never notifies.
export const terminalProjection = (layout: Layout) => JSON.stringify(layout.nodes.filter(node => node.type === 'terminal')
  .map(node => [node.id, node.data.sessionId ?? null, node.data.title, typeof node.data.preset === 'string' ? node.data.preset : null]))
// Notifies only when the projection differs from the last one seen for the project.
export function cardProjections(layout: (workspaceId: string) => Layout, notify: (workspaceId: string) => void) {
  const last = new Map<string, string>()
  return (workspaceId: string) => {
    let next
    try { next = terminalProjection(layout(workspaceId)) } catch { last.delete(workspaceId); return }
    if (last.get(workspaceId) === next) return
    last.set(workspaceId, next)
    notify(workspaceId)
  }
}
