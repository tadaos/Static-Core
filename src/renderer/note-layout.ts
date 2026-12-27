import type { Layout } from '../../packages/protocol'

// A note's text and revision live in its own CAS record (main drops them from every layout save, store.saveLayout):
// the copy sent to layout:save leaves them out, so a large note never makes a layout save (mode, color, position, an
// edge removed) too big for the IPC schema.
export const withoutNoteText = (layout: Layout): Layout => ({ ...layout, nodes: layout.nodes.map(node => {
  if (node.type !== 'note') return node
  const { content: _content, revision: _revision, ...data } = node.data
  return { ...node, data }
}) })

// UTF-16 units, as the store counts them.
export const NOTE_LIMIT = 65_536
export type NoteVersion = { content: string; revision: number }
// A note's text against a version saved by someone else (an agent, a component). `sent` is this editor's own save still
// without a reply: its echo (note:changed comes first) is not a change. 'ask' is unsaved text the version would erase.
export function noteChange(local: { text: string; saved: string; revision: number; sent?: NoteVersion | null }, next: NoteVersion): 'ignore' | 'adopt' | 'ask' {
  if (next.revision <= local.revision) return 'ignore'
  if (local.sent && next.revision === local.sent.revision + 1 && next.content === local.sent.content) return 'ignore'
  return local.text === local.saved || local.text === next.content ? 'adopt' : 'ask'
}
export type NoteChoice = 'theirs' | 'mine' | 'both'
// The text each choice leaves in the note; null when the two together pass the limit.
export function mergeNote(choice: NoteChoice, mine: string, theirs: string): string | null {
  if (choice !== 'both') return choice === 'mine' ? mine : theirs
  if (!mine || !theirs) return mine || theirs
  const joined = theirs + (theirs.endsWith('\n\n') ? '' : theirs.endsWith('\n') ? '\n' : '\n\n') + mine
  return joined.length > NOTE_LIMIT ? null : joined
}
