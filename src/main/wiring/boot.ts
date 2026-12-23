import { BootTerminals } from '../boot-terminals'
import type { Reopen } from '../reopen'
import type { Core } from './core'

// The boot's Terminal cards (contract 6.5), through reopen only. The renderer learns each card's new session.
export function wireBoot({ store, window, registry }: Core, reopen: Reopen) {
  return new BootTerminals({
    card: (workspaceId, nodeId) => {
      const node = store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId)
      if (node?.type !== 'terminal' || registry.list(workspaceId).some(session => session.id === node.data.sessionId && session.active)) return undefined
      return { autoRun: node.data.autoRun === true }
    },
    reopen,
    opened: event => { if (!window.isDestroyed()) window.webContents.send('terminal:opened', event) }
  })
}
