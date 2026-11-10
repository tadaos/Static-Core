// Card data that belongs to main (L1.3, L4.4): whatever the renderer sends for these fields is ignored.
// - data.sessionId (§6.5 §1): the card's PTY. Only main sets it (creating or reopening the card); a save keeps the
//   saved one, so a late save from the renderer never brings an old session back.
// - data.providerId: a legacy agent card's conversation, confirmed by its SessionStart ("Continuar conversa").
// - data.agent (§6.5 §1): a Terminal's conversation { provider, providerId, cwd }. The registry's association for the
//   card (this run) replaces it when confirmed and removes it when invalidated; unchanged keeps the saved one, unless
//   another provider really launched in the card since.
// - data.agentCommand: a Terminal's last agent command, the user's options only ({ provider, argv }, "Reabrir").
// Each comes from this run when known, else from the saved node. A legacy card becomes a Terminal only through main
// (the boot migration, Reabrir/Continuar), which carries its conversation over as data.agent.
// - data.program: a saved card keeps its own; only a card new to main takes the one sent.
// - data.url (§6.3): a Portal's page, written by main as each navigation commits (sanitized).
// - data.preset, data.startup, data.cwd, data.autoResume (§6.1 §1): what runs by itself when the card opens. Only
//   card:configure changes them; a save keeps the saved values, and a Terminal new to main starts as a Shell.
import { isAbsolute } from 'node:path'
import { DEFAULT_NAMES, PresetIdSchema, cleanName, dedupeTitles, duplicateNameError, nameError, nameKey, uniqueName, type Layout, type TerminalOptions } from '../../packages/protocol'
import { agentCommandLine, type AgentCommand } from './agent-invocation'
import { validProviderId } from './presets'
import { associate, type Association } from './resume/identity'

// cwd: the cwd the confirmed execution ran in (§6.5 §1); absent on older records.
export type CardAgent = { provider: string; providerId: string; cwd?: string }
const MAIN_FIELDS = ['preset', 'startup', 'cwd', 'autoResume'] as const
export type LiveCardData = {
  // Keyed by the node's data.sessionId (the PTY's id).
  providerId(sessionId: string): string | undefined
  agent(sessionId: string): Association
  // The provider of the last execution that really launched in the card in this run, if any.
  launched(sessionId: string): string | undefined
  command(sessionId: string): AgentCommand | undefined
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const programOf = (data: Record<string, unknown>) => String(data.program ?? data.title)
const isAgent = (value: unknown): value is CardAgent => {
  const agent = value as Partial<CardAgent> | undefined
  return !!agent && PresetIdSchema.safeParse(agent.provider).success && validProviderId(agent.provider!, agent.providerId) && (agent.cwd === undefined || typeof agent.cwd === 'string')
}
const isCommand = (value: unknown): value is AgentCommand => {
  const command = value as Partial<AgentCommand> | undefined
  return !!command && (command.provider === 'claude' || command.provider === 'codex') && Array.isArray(command.argv) && command.argv.every(arg => typeof arg === 'string')
}

// sessions 'layout': main's own write (a create or reopen that set the node's new session); otherwise the saved one.
export function withMainData(layout: Layout, saved: Layout, live: LiveCardData, sessions: 'saved' | 'layout' = 'saved'): Layout {
  const before = new Map(saved.nodes.map(node => [node.id, node.data as Record<string, unknown>]))
  for (const node of layout.nodes) {
    const previous = before.get(node.id)
    if (sessions === 'saved') { if (typeof previous?.sessionId === 'string') node.data.sessionId = previous.sessionId; else delete node.data.sessionId }
    const sessionId = node.data.sessionId
    delete node.data.providerId; delete node.data.agent; delete node.data.agentCommand
    for (const key of MAIN_FIELDS) delete node.data[key]
    // A Portal's page (§6.3): main writes it as each navigation commits; a save keeps the saved one.
    delete node.data.url
    if (node.type === 'portal' && typeof previous?.url === 'string') node.data.url = previous.url
    if (node.type !== 'terminal') continue
    // The program is main's too (it launched the PTY): a saved card keeps its own, whatever the save says, so the
    // branch below is the saved card's.
    if (previous) node.data.program = programOf(previous)
    if (programOf(node.data) !== 'pwsh') {
      const providerId = (sessionId ? live.providerId(sessionId) : undefined) ?? previous?.providerId
      if (typeof providerId === 'string') node.data.providerId = providerId
      continue
    }
    if (typeof previous?.preset === 'string') { for (const key of MAIN_FIELDS) if (previous[key] !== undefined) node.data[key] = previous[key] }
    else if (!previous) Object.assign(node.data, SHELL)
    const association: Association = sessionId ? live.agent(sessionId) : { state: 'unchanged' }
    let agent = association.state === 'confirmed' ? association.agent : association.state === 'invalidated' ? undefined : previous?.agent
    // A saved conversation the registry does not know (an earlier run's) ends when another provider launched here.
    const launched = association.state === 'unchanged' && sessionId ? live.launched(sessionId) : undefined
    if (launched && isAgent(agent) && associate({ previous: { ...agent, cwd: agent.cwd ?? '' }, provider: launched, authenticatedRoot: false, current: true, launched: true }).state === 'invalidated') agent = undefined
    const command = (sessionId ? live.command(sessionId) : undefined) ?? previous?.agentCommand
    if (isAgent(agent)) node.data.agent = { provider: agent.provider, providerId: agent.providerId, ...(typeof agent.cwd === 'string' ? { cwd: agent.cwd } : {}) }
    if (isCommand(command)) node.data.agentCommand = { provider: command.provider, argv: [...command.argv] }
  }
  return layout
}
const SHELL = { preset: 'shell', startup: '', autoResume: false }

// A Terminal card from before v5 gets its preset and startup (§6.1 §5), once: a card with a preset is returned as is.
// The startup comes from the remembered command (REMEMBER allowlist) when it is the same agent's, else the binary; the
// conversation, born in the workspace's cwd like every card before v5, gets that cwd. data.cwd is not written.
export function migrateTerminal(data: Record<string, unknown>, workspaceCwd: string): Record<string, unknown> {
  if (typeof data.preset === 'string') return data
  const program = programOf(data)
  const startup = (provider: string) => isCommand(data.agentCommand) && data.agentCommand.provider === provider ? agentCommandLine(data.agentCommand).trim() : provider
  if (program === 'claude' || program === 'codex') {
    const { providerId, ...rest } = data
    const agent = typeof providerId === 'string' && UUID.test(providerId) ? { agent: { provider: program, providerId, cwd: workspaceCwd } } : {}
    return { ...rest, program: 'pwsh', preset: program, startup: startup(program), autoResume: true, ...agent }
  }
  if (program !== 'pwsh') return data
  const agent = isAgent(data.agent) ? data.agent : undefined
  const provider = agent?.provider ?? (isCommand(data.agentCommand) ? data.agentCommand.provider : undefined)
  if (!provider) return { ...data, ...SHELL }
  return { ...data, preset: provider, startup: startup(provider), autoResume: true, ...(agent ? { agent: { ...agent, cwd: typeof agent.cwd === 'string' ? agent.cwd : workspaceCwd } } : {}) }
}
// card:configure (§6.1 §1): the only writer of a Terminal's preset, startup, cwd and autoResume, with its title from
// the modal. The preset must exist (or be the card's own, gone from presets.json); a cwd must be an existing absolute
// directory, and an empty one means the workspace's. Throws without changing anything.
export function configureTerminal(layout: Layout, nodeId: string, options: TerminalOptions, presets: { id: string }[], isDirectory: (path: string) => boolean): Layout {
  const node = layout.nodes.find(node => node.id === nodeId)
  if (node?.type !== 'terminal' || programOf(node.data) !== 'pwsh') throw new Error('Card de terminal inexistente')
  if (!presets.some(preset => preset.id === options.preset) && options.preset !== node.data.preset) throw new Error(`Preset ${options.preset} não existe`)
  const cwd = options.cwd?.trim()
  if (cwd && !(isAbsolute(cwd) && isDirectory(cwd))) throw new Error('A pasta do terminal precisa ser um caminho absoluto existente')
  const title = cleanName(options.title), error = nameError(title)
  if (error) throw new Error(error)
  assertNameFree(layout, nodeId, title)
  const { cwd: _, ...data } = node.data
  node.data = { ...data, title, preset: options.preset, startup: options.startup, autoResume: options.autoResume, ...(cwd ? { cwd } : {}) }
  return layout
}
// Card names (plano-nomes-unicos): the title is main's. A name the user typed that collides with another card's is
// refused; automatic ones are numbered (uniqueName).
const titleOf = (node: Layout['nodes'][number]) => typeof node.data.title === 'string' ? node.data.title : ''
export function assertNameFree(layout: Layout, nodeId: string | null, title: string): void {
  const key = nameKey(title)
  if (layout.nodes.some(node => node.id !== nodeId && nameKey(titleOf(node)) === key)) throw new Error(duplicateNameError(title))
}
// A legacy Terminal without data.program keeps its program, only in its title until now (as renamedData).
function withTitle(node: Layout['nodes'][number], title: string): Record<string, unknown> {
  const legacy = node.type === 'terminal' && node.data.program === undefined && ['pwsh', 'claude', 'codex'].includes(String(node.data.title))
  return { ...node.data, ...(legacy ? { program: node.data.title } : {}), title }
}
// card:rename: one line, 1–80, not an id, free among the other cards. Throws without changing anything.
export function renameCard(layout: Layout, nodeId: string, input: string): string {
  const node = layout.nodes.find(node => node.id === nodeId)
  if (!node) throw new Error('Card inexistente')
  const title = cleanName(input), error = nameError(title)
  if (error) throw new Error(error)
  assertNameFree(layout, nodeId, title)
  node.data = withTitle(node, title) as typeof node.data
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
    return { ...node, data: withTitle(node, titles[index]) as typeof node.data }
  })
  return { layout: changes.length ? { ...layout, nodes } : layout, changes }
}
export function migrateLayout(layout: Layout, workspaceCwd: string): { layout: Layout; changed: boolean } {
  let changed = false
  const nodes = layout.nodes.map(node => {
    if (node.type !== 'terminal') return node
    const data = migrateTerminal(node.data, workspaceCwd)
    if (data === node.data) return node
    changed = true
    return { ...node, data: data as typeof node.data }
  })
  return { layout: { ...layout, nodes }, changed }
}
