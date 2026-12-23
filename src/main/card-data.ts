// Card data that belongs to main: whatever the renderer sends for these fields is ignored.
// - data.sessionId: the card's PTY. Only main sets it (creating or reopening the card); a save keeps the saved one, so a
//   late save from the renderer never brings an old session back.
// - data.program: always 'pwsh', a Terminal's shell.
// - data.url (§6.3): a Portal's page, written by main as each navigation commits (sanitized).
// - data.startup, data.cwd, data.autoRun (§6.1 §1): what runs by itself when the card opens. Only card:configure changes
//   them; a save keeps the saved values, and a Terminal new to main starts as a bare shell.
import { isAbsolute } from 'node:path'
import { DEFAULT_NAMES, cleanName, dedupeTitles, duplicateNameError, nameError, nameKey, uniqueName, type Layout, type TerminalOptions } from '../../packages/protocol'

const MAIN_FIELDS = ['startup', 'cwd', 'autoRun'] as const
const SHELL = { startup: '', autoRun: false }

// sessions 'layout': main's own write (a create or reopen that set the node's new session); otherwise the saved one.
export function withMainData(layout: Layout, saved: Layout, sessions: 'saved' | 'layout' = 'saved'): Layout {
  const before = new Map(saved.nodes.map(node => [node.id, node.data as Record<string, unknown>]))
  for (const node of layout.nodes) {
    const previous = before.get(node.id)
    if (sessions === 'saved') { if (typeof previous?.sessionId === 'string') node.data.sessionId = previous.sessionId; else delete node.data.sessionId }
    // A Portal's page (§6.3): main writes it as each navigation commits; a save keeps the saved one.
    delete node.data.url
    if (node.type === 'portal' && typeof previous?.url === 'string') node.data.url = previous.url
    if (node.type !== 'terminal') continue
    node.data.program = 'pwsh'
    for (const key of MAIN_FIELDS) delete node.data[key]
    if (!previous) Object.assign(node.data, SHELL)
    else for (const key of MAIN_FIELDS) if (previous[key] !== undefined) node.data[key] = previous[key]
  }
  return layout
}

// A Terminal card of a version that ran agents in terminals becomes a plain one, once (autoRun says it already is). What
// that version kept of its agent (data.agent, agentCommand, providerId, role) stays in the node, unread. Its command
// stays as text; that of a card which was an agent's no longer runs by itself when the app opens. A card older than the
// startup command (program claude or codex) gets none.
const AGENT_PRESETS = new Set<unknown>(['claude', 'codex', 'opencode', 'antigravity'])
export function migrateTerminal(data: Record<string, unknown>): Record<string, unknown> {
  if (typeof data.autoRun === 'boolean') return data
  const { preset, autoResume, ...rest } = data
  const agent = AGENT_PRESETS.has(preset) || AGENT_PRESETS.has(data.program ?? data.title) || data.agent !== undefined || data.agentCommand !== undefined
  return { ...rest, program: 'pwsh', startup: typeof data.startup === 'string' ? data.startup : '', autoRun: autoResume === true && !agent }
}
// card:configure (§6.1 §1): the only writer of a Terminal's startup, cwd and autoRun, with its title from the modal. A cwd
// must be an existing absolute directory, and an empty one means the workspace's. Throws without changing anything.
export function configureTerminal(layout: Layout, nodeId: string, options: TerminalOptions, isDirectory: (path: string) => boolean): Layout {
  const node = layout.nodes.find(node => node.id === nodeId)
  if (node?.type !== 'terminal') throw new Error('Card de terminal inexistente')
  const cwd = options.cwd?.trim()
  if (cwd && !(isAbsolute(cwd) && isDirectory(cwd))) throw new Error('A pasta do terminal precisa ser um caminho absoluto existente')
  const title = cleanName(options.title), error = nameError(title)
  if (error) throw new Error(error)
  assertNameFree(layout, nodeId, title)
  const { cwd: _, ...data } = node.data
  node.data = { ...data, title, startup: options.startup, autoRun: options.autoRun, ...(cwd ? { cwd } : {}) }
  return layout
}
// Card names (plano-nomes-unicos): the title is main's. A name the user typed that collides with another card's is
// refused; automatic ones are numbered (uniqueName).
const titleOf = (node: Layout['nodes'][number]) => typeof node.data.title === 'string' ? node.data.title : ''
export function assertNameFree(layout: Layout, nodeId: string | null, title: string): void {
  const key = nameKey(title)
  if (layout.nodes.some(node => node.id !== nodeId && nameKey(titleOf(node)) === key)) throw new Error(duplicateNameError(title))
}
// card:rename: one line, 1–80, not an id, free among the other cards. Throws without changing anything.
export function renameCard(layout: Layout, nodeId: string, input: string): string {
  const node = layout.nodes.find(node => node.id === nodeId)
  if (!node) throw new Error('Card inexistente')
  const title = cleanName(input), error = nameError(title)
  if (error) throw new Error(error)
  assertNameFree(layout, nodeId, title)
  node.data = { ...node.data, title }
  return title
}
// layout:save: a node already saved keeps its SAVED title (a late save never undoes a rename); a node new to main gets
// its title cleaned (empty or an id → the type's default) and made unique against the final layout. Returns the
// titles that differ from the ones sent.
export function settleTitles(layout: Layout, saved: Layout, sent: Map<string, unknown>): Record<string, string> {
  const before = new Map(saved.nodes.map(node => [node.id, node]))
  const fresh = layout.nodes.filter(node => !before.has(node.id))
  for (const node of layout.nodes) { const previous = before.get(node.id); if (previous) node.data.title = previous.data.title }
  const taken = layout.nodes.filter(node => before.has(node.id)).map(titleOf)
  for (const node of fresh) {
    const cleaned = cleanName(titleOf(node)), base = cleaned && !nameError(cleaned) ? cleaned : DEFAULT_NAMES[node.type] ?? 'Card'
    node.data.title = uniqueName(base, taken)
    taken.push(node.data.title)
  }
  const changed: Record<string, string> = {}
  for (const node of layout.nodes) if (sent.has(node.id) && sent.get(node.id) !== node.data.title) changed[node.id] = titleOf(node)
  return changed
}
// Boot (after migrateLayout): empty names get the type's default and repeated ones a " #N" (dedupeTitles).
export function migrateTitles(layout: Layout): { layout: Layout; changes: { nodeId: string; from: unknown; to: string }[] } {
  const titles = dedupeTitles(layout.nodes.map(node => ({ type: node.type, title: node.data.title })))
  const changes: { nodeId: string; from: unknown; to: string }[] = []
  const nodes = layout.nodes.map((node, index) => {
    if (node.data.title === titles[index]) return node
    changes.push({ nodeId: node.id, from: node.data.title, to: titles[index] })
    return { ...node, data: { ...node.data, title: titles[index] } }
  })
  return { layout: changes.length ? { ...layout, nodes } : layout, changes }
}
export function migrateLayout(layout: Layout): { layout: Layout; changed: boolean } {
  let changed = false
  const nodes = layout.nodes.map(node => {
    if (node.type !== 'terminal') return node
    const data = migrateTerminal(node.data)
    if (data === node.data) return node
    changed = true
    return { ...node, data: data as typeof node.data }
  })
  return { layout: { ...layout, nodes }, changed }
}
