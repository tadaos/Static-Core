import type { Layout } from '../../packages/protocol'

type Node = Layout['nodes'][number]

// Cards from `current` (this view) that `sent` lacks and `keep` says stay: back at their place in the view (moving
// their DOM would refit and reload a preview, restart a terminal's attach), with their edges.
function keepMissing(sent: Layout, current: Layout, keep: (node: Node) => boolean): Layout {
  const ids = new Set(sent.nodes.map(node => node.id))
  const missing = current.nodes.flatMap((node, index) => keep(node) && !ids.has(node.id) ? [{ node, index }] : [])
  if (!missing.length) return sent
  const nodes = [...sent.nodes]
  for (const { node, index } of missing) nodes.splice(Math.min(index, nodes.length), 0, node)
  const kept = new Set(nodes.map(node => node.id)), lost = new Set(missing.map(({ node }) => node.id))
  const edges = current.edges.filter(edge => (lost.has(edge.source) || lost.has(edge.target)) && kept.has(edge.source) && kept.has(edge.target) &&
    !sent.edges.some(other => other.id === edge.id))
  return { ...sent, nodes, edges: [...sent.edges, ...edges] }
}

// F3 close: a File card is main's for its whole life (contrato 6.6; main's reconcileFileCards puts back one a save
// leaves out). A layout this view writes may be built from a render before main announced a card (canvas:card), and
// would drop it here, with any edge drawn to it: several files dropped at once, or opened in a row, lost all but one
// card until a reload. So a write never drops a File card the view has; only canvas:card `removed` takes one out.
export function keepFiles(sent: Layout, current: Layout | undefined): Layout {
  return current ? keepMissing(sent, current, node => node.type === 'file') : sent
}

// F4 (risk left at the F3 close): a note an agent created, or a conversation's new card, (canvas:card `added`) may be dropped the same way
// by a write built before it arrived, and a card main removed (canvas:card `removed`) may come back in one. Main already
// keeps the saved layout right (forwardNoteCards.reconcile: pending until a save of the renderer agrees); this is the
// same rule for what the view shows, so the screen matches what main saved. Such a card, unlike a File card, is
// the renderer's to remove: once a write of this view has it, or the person removes it here (forgetCard), its absence
// from a write is a removal again.
export type PendingCards = { added: Set<string>; removed: Set<string> }
export const pendingCards = (): PendingCards => ({ added: new Set(), removed: new Set() })
// A File card is left to keepFiles, both ways (`file` says whether the removed card was one, from the view).
export function noteCardChange(pending: PendingCards, change: { added: { node: Node } } | { removed: string }, file = false) {
  if ('removed' in change) { pending.added.delete(change.removed); if (!file) pending.removed.add(change.removed); return }
  if (change.added.node.type !== 'file') { pending.added.add(change.added.node.id); pending.removed.delete(change.added.node.id) }
}
export const forgetCard = (pending: PendingCards | undefined, nodeId: string) => { pending?.added.delete(nodeId) }

// The write the view keeps and sends: main's cards it has not acknowledged yet stay, removed ones stay out, and File
// cards stay. Settles `pending` as main does: an id a write agrees with leaves it.
export function keepCards(sent: Layout, current: Layout | undefined, pending: PendingCards | undefined): Layout {
  let layout = sent
  if (pending) {
    for (const id of pending.added) if (sent.nodes.some(node => node.id === id)) pending.added.delete(id)
    for (const id of pending.removed) if (!sent.nodes.some(node => node.id === id)) pending.removed.delete(id)
    if (pending.removed.size) {
      const gone = pending.removed
      layout = { ...layout, nodes: layout.nodes.filter(node => !gone.has(node.id)), edges: layout.edges.filter(edge => !gone.has(edge.source) && !gone.has(edge.target)) }
    }
    if (current && pending.added.size) { const added = pending.added; layout = keepMissing(layout, current, node => added.has(node.id)) }
  }
  return keepFiles(layout, current)
}
