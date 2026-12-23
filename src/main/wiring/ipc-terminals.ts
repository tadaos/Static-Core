import { z } from 'zod'
import { CardAreaSchema, TerminalOptionsSchema } from '../../../packages/protocol'
import { configureTerminal, renameCard, withMainData } from '../card-data'
import { checkStartup, isDirectory, secretWarning } from '../terminal-options'
import { terminalCreator } from './terminal-create'
import { cardReopener } from '../reopen'
import type { BootTerminals } from '../boot-terminals'
import type { Core } from './core'
import type { Launches } from './launches'

const TerminalCreateSchema = TerminalOptionsSchema.extend({ naming: z.enum(['auto', 'exact']).optional() })
// Terminal cards: create, options, Reabrir, and the PTY's own channel (snapshot, input, resize, stop).
export function wireTerminals(core: Core, launches: Launches, creating: Map<string, Set<string>>, boot: () => BootTerminals) {
  const { store, id, registry, terminals, handle } = core
  const { launch, launchStartup } = launches
  // A drawn Terminal (A1c, §6.1 §8): created by main (terminalCreator), the renderer adds the node it returns.
  const createTerminal = terminalCreator(core, launches, creating)
  handle('terminal:create', (workspace, input, rawArea) => {
    const workspaceId = id.parse(workspace), { naming, ...rest } = TerminalCreateSchema.parse(input), options = TerminalOptionsSchema.parse(rest), area = CardAreaSchema.parse(rawArea)
    return createTerminal(workspaceId, options, area, naming)
  })
  // Any card's name: refused (nothing changes) when empty, too long, an id, or another card's (nameKey).
  handle('card:rename', (workspace, node, input) => {
    const workspaceId = id.parse(workspace), layout = store.workspace(workspaceId).layout
    const title = renameCard(layout, id.parse(node), z.string().max(1000).parse(input))
    store.saveLayout(workspaceId, layout)
    return { title }
  })
  handle('terminal:check-startup', startup => checkStartup(startup))
  handle('card:configure', (workspace, node, options) => {
    const workspaceId = id.parse(workspace), parsed = TerminalOptionsSchema.parse(options)
    store.saveLayout(workspaceId, configureTerminal(store.workspace(workspaceId).layout, id.parse(node), parsed, isDirectory))
    return { warning: secretWarning(parsed.startup) }
  })
  handle('note:save',(workspace, note, content, revision) => store.saveNote(id.parse(workspace), id.parse(note), z.string().max(65536).parse(content), z.number().int().nonnegative().parse(revision)))
  const reopen = cardReopener({
    layout: workspaceId => store.workspace(workspaceId).layout,
    // Reopen sets the card's new session: main's own write.
    save: (workspaceId, layout) => { store.saveLayout(workspaceId, withMainData(layout, store.workspace(workspaceId).layout, 'layout')) },
    active: sessionId => { try { return registry.get(sessionId).active } catch { return false } },
    launch,
    stop: sessionId => { void terminals.stop(sessionId).catch(() => {}) },
    workspaceCwd: workspaceId => store.workspace(workspaceId).cwd,
    launchStartup
  })
  // Reabrir takes the card out of the boot's queue and waits for it first; never a second shell beside it.
  handle('terminal:reopen', async (workspace, node) => {
    const workspaceId = id.parse(workspace), nodeId = id.parse(node)
    await boot().cancel(workspaceId, nodeId)
    return reopen(workspaceId, nodeId)
  })
  handle('terminal:snapshot', session => terminals.snapshot(id.parse(session)))
  handle('terminal:input', (session, data) => terminals.input(id.parse(session), z.string().max(65536).parse(data)))
  handle('terminal:resize', (session, cols, rows) => terminals.resize(id.parse(session), z.number().int().min(10).max(400).parse(cols), z.number().int().min(3).max(200).parse(rows)))
  handle('terminal:stop', session => terminals.stop(id.parse(session)))
  return { reopen }
}
