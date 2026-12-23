import { Dispatcher, type WorkspaceName } from '../dispatcher'
import { sessionServices } from '../session-services'
import type { Core } from './core'
import type { Push } from './notifications'
import type { InboxNotice } from '../../../packages/protocol'

// The pipe's dispatcher: the tools of the agent cards' stcore MCP server.
export function createDispatcher(core: Core, push: Push) {
  const { store, conversations, requests, registry, terminals } = core
  // Card names for the tools' targets, read from the saved layout of the caller's workspace only (Plano §16, L1.2).
  const names = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(node =>
    node.type === 'terminal' || node.type === 'note' || node.type === 'portal' || node.type === 'file' || node.type === 'agent' ? [{ nodeId: node.id, title: node.data.title, type: node.type, ...(node.type === 'terminal' && node.data.sessionId ? { sessionId: node.data.sessionId } : {}),
      ...(node.type === 'agent' ? { engineAgent: conversations.current(workspaceId, node.id)?.engineAgent } : {}) }] : [])
  // The notify tool (5.62), only when the user asked to be told: always to the inbox, and a system notification too when
  // they are on (D3).
  const notify = (notice: InboxNotice, title: string) => {
    if (!core.window.isDestroyed()) core.window.webContents.send('inbox:notice', notice)
    return push('staticCore', `${title}: ${notice.text}`)
  }
  return { dispatcher: new Dispatcher(registry, requests, { services: sessionServices(store, requests, notify), names, terminals }) }
}
export type Services = ReturnType<typeof createDispatcher>
