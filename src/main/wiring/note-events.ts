import type { Layout, NoteCardChanged, NoteChanged } from '../../../packages/protocol'
import type { Store } from '../store'

type View = {
  isDestroyed(): boolean
  webContents: { send(channel: string, change: NoteChanged | NoteCardChanged): void }
  once(event: 'closed', listener: () => void): unknown
}
export function forwardNoteChanges(store: Pick<Store, 'onNoteChanged'>, window: View) {
  const stop = store.onNoteChanged(change => {
    if (!window.isDestroyed()) window.webContents.send('note:changed', change)
  })
  window.once('closed', stop)
  return stop
}

// 5.62: a card main added or removed (`stcore note create/delete`, `stcore terminal create`) reaches the renderer at
// once (canvas:card). A layout save the renderer sent before it learned of one keeps the card created (and its edges)
// and drops the note deleted (and its edges), until a save of its own agrees.
export function forwardNoteCards(store: Pick<Store, 'onNoteCard'>, window: View) {
  const pending = new Map<string, { added: Map<string, { node: Layout['nodes'][number]; edges: Layout['edges'] }>; removed: Set<string> }>()
  const of = (workspaceId: string) => pending.get(workspaceId) ?? pending.set(workspaceId, { added: new Map(), removed: new Set() }).get(workspaceId)!
  const stop = store.onNoteCard(change => {
    if ('added' in change) {
      if (change.added.node.type !== 'file') of(change.workspaceId).added.set(change.added.node.id, change.added)
    } else { const known = of(change.workspaceId); known.added.delete(change.removed); known.removed.add(change.removed) }
    // canvas:card (plano-migracao T) is the renderer's; note:card stays as its alias.
    if (!window.isDestroyed()) { window.webContents.send('canvas:card', change); window.webContents.send('note:card', change) }
  })
  window.once('closed', stop)
  function reconcile(workspaceId: string, layout: Layout): Layout {
    const known = pending.get(workspaceId)
    if (!known) return layout
    for (const [nodeId, added] of known.added) {
      if (layout.nodes.some(node => node.id === nodeId)) { known.added.delete(nodeId); continue }
      layout.nodes.push(added.node)
      const ids = new Set(layout.nodes.map(node => node.id))
      for (const edge of added.edges) if (ids.has(edge.source) && ids.has(edge.target) && !layout.edges.some(other => other.id === edge.id)) layout.edges.push(edge)
    }
    for (const nodeId of known.removed) {
      if (!layout.nodes.some(node => node.id === nodeId)) { known.removed.delete(nodeId); continue }
      layout.nodes = layout.nodes.filter(node => node.id !== nodeId)
      layout.edges = layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId)
    }
    return layout
  }
  return { reconcile, stop }
}
export type NoteCards = ReturnType<typeof forwardNoteCards>
