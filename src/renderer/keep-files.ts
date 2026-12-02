import type { Layout } from '../../packages/protocol'

// F3 close: a File card is main's for its whole life (contrato 6.6; main's reconcileFileCards puts back one a save
// leaves out). A layout this view writes may be built from a render before main announced a card (canvas:card), and
// would drop it here, with any edge drawn to it: several files dropped at once, or opened in a row, lost all but one
// card until a reload. So a write never drops a File card the view has; only canvas:card `removed` takes one out.
// A kept card returns at its place in the view (moving its DOM would refit and reload its preview), with its edges.
export function keepFiles(sent: Layout, current: Layout | undefined): Layout {
  if (!current) return sent
  const ids = new Set(sent.nodes.map(node => node.id))
  const missing = current.nodes.flatMap((node, index) => node.type === 'file' && !ids.has(node.id) ? [{ node, index }] : [])
  if (!missing.length) return sent
  const nodes = [...sent.nodes]
  for (const { node, index } of missing) nodes.splice(Math.min(index, nodes.length), 0, node)
  const kept = new Set(nodes.map(node => node.id)), lost = new Set(missing.map(({ node }) => node.id))
  const edges = current.edges.filter(edge => (lost.has(edge.source) || lost.has(edge.target)) && kept.has(edge.source) && kept.has(edge.target) &&
    !sent.edges.some(other => other.id === edge.id))
  return { ...sent, nodes, edges: [...sent.edges, ...edges] }
}
