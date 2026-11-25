import type { Layout } from '../../packages/protocol'

// A note's text and revision live in its own CAS record (main drops them from every layout save, store.saveLayout):
// the copy sent to layout:save leaves them out, so a large note never makes a layout save (mode, color, position, an
// edge removed) too big for the IPC schema.
export const withoutNoteText = (layout: Layout): Layout => ({ ...layout, nodes: layout.nodes.map(node => {
  if (node.type !== 'note') return node
  const { content: _content, revision: _revision, ...data } = node.data
  return { ...node, data }
}) })
