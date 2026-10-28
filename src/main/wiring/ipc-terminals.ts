import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CardAreaSchema, LaunchSchema, TerminalOptionsSchema, type Layout, type ReopenResult, type StartupResult } from '../../../packages/protocol'
import { configureTerminal } from '../card-data'
import { checkStartup, effectiveCwd, isDirectory, loadPresets, secretWarning } from '../presets'
import { preferredRole } from '../session-services'
import { cardReopener } from '../reopen'
import type { AutoResume } from '../auto-resume'
import { claudeConversationSaved } from '../resume/session-files'
import type { Core } from './core'
import type { Launches } from './launches'
import type { CardSync } from './card-sync'

// Terminal cards: create, options, Reabrir/Continuar, and the PTY's own channel (snapshot, input, resize, stop).
export function wireTerminals(core: Core, launches: Launches, cards: CardSync, creating: Map<string, Set<string>>, autoResume: () => AutoResume) {
  const { store, id, registry, terminals, roleList, handle, links } = core
  const { launch, launchStartup } = launches
  // A drawn Terminal (A1c, §6.1 §8): the shell starts in the card's effective cwd, main saves the node (as Reabrir
  // does) and runs its startup with Enter.
  handle('terminal:create', async (workspace, input, rawArea) => {
    const workspaceId = id.parse(workspace), options = TerminalOptionsSchema.parse(input), area = CardAreaSchema.parse(rawArea)
    const workspaceCwd = store.workspace(workspaceId).cwd, presets = loadPresets(app.getPath('userData')).presets
    const nodeId = randomUUID()
    const cwd = options.cwd?.trim() ? options.cwd.trim() : undefined
    // Validated as card:configure does, before anything starts.
    const draft: Layout = { nodes: [{ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: options.title, program: 'pwsh' } }], edges: [] }
    configureTerminal(draft, nodeId, options, presets, isDirectory)
    const session = await launch(workspaceId, 'pwsh', null, undefined, effectiveCwd(cwd, workspaceCwd))
    const pending = creating.get(workspaceId) ?? new Set<string>()
    creating.set(workspaceId, pending.add(nodeId))
    try {
      const layout = store.workspace(workspaceId).layout
      layout.nodes.push({ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...draft.nodes[0].data, sessionId: session.id } })
      store.saveLayout(workspaceId, layout)
      links.componentCards(workspaceId)
    } catch (error) { pending.delete(nodeId); void terminals.stop(session.id).catch(() => {}); throw error }
    // The node is saved: the renderer must learn it, so a startup that throws is reported as not run.
    const startup: StartupResult = await launchStartup({ workspaceId, nodeId, sessionId: session.id, preset: options.preset }, options.startup)
      .catch(() => ({ prefilled: false, submitted: false, reason: 'rejected' }) as const)
    return { nodeId, sessionId: session.id, startup }
  })
  handle('presets:list', () => loadPresets(app.getPath('userData')))
  handle('presets:check', startup => checkStartup(startup))
  handle('card:configure', (workspace, node, options) => {
    const workspaceId = id.parse(workspace), parsed = TerminalOptionsSchema.parse(options)
    store.saveLayout(workspaceId, configureTerminal(store.workspace(workspaceId).layout, id.parse(node), parsed, loadPresets(app.getPath('userData')).presets, isDirectory))
    links.componentCards(workspaceId)
    return { warning: secretWarning(parsed.startup) }
  })
  handle('note:save',(workspace, note, content, revision) => store.saveNote(id.parse(workspace), id.parse(note), z.string().max(65536).parse(content), z.number().int().nonnegative().parse(revision)))
  handle('role:list', workspace => roleList(workspace).map(({ instructions: _, ...role }) => role))
  handle('terminal:launch', async input => {
    const args = LaunchSchema.parse(input)
    // An explicit choice wins; otherwise the role a session asked for the next session (role.set).
    // undefined = the project's default (set by `stcore role set`); null = the user explicitly chose no role.
    const roleName = args.role !== undefined ? args.role : args.program === 'pwsh' ? null : preferredRole(store, args.workspaceId, args.program)
    return launch(args.workspaceId, args.program, roleName)
  })
  const reopen = cardReopener({
    layout: workspaceId => store.workspace(workspaceId).layout,
    // Reopen sets the card's new session: main's own write.
    save: (workspaceId, layout) => { store.saveLayout(workspaceId, cards.withProviderIds(workspaceId, layout, 'layout')); links.componentCards(workspaceId) },
    sessions: workspaceId => registry.list(workspaceId),
    launch: (workspaceId, program, roleName, cwd) => launch(workspaceId, program, roleName, undefined, cwd),
    stop: sessionId => terminals.stop(sessionId),
    workspaceCwd: workspaceId => store.workspace(workspaceId).cwd,
    presets: () => loadPresets(app.getPath('userData')).presets,
    launchStartup,
    conversationSaved: (provider, providerId, cwd) => provider !== 'claude' || claudeConversationSaved(cwd, providerId)
  })
  // Reabrir/Continuar cancel the card's boot item and wait for it first (§6.5 §3); never a second Enter beside it.
  handle('terminal:reopen', async (workspace, node, resume): Promise<ReopenResult> => {
    const workspaceId = id.parse(workspace), nodeId = id.parse(node), options = { resume: z.boolean().parse(resume) }
    await autoResume().cancel(workspaceId, nodeId)
    return reopen(workspaceId, nodeId, options)
  })
  handle('terminal:snapshot', session => terminals.snapshot(id.parse(session)))
  handle('terminal:input', (session, data) => terminals.input(id.parse(session), z.string().max(65536).parse(data)))
  // Pre-typed agent command (L4.4): written at the shell's idle prompt, never with Enter; false when it gave up.
  // The renderer only needs whether the text was typed; the ticket is for submit, in main (launchStartup, A1c).
  handle('terminal:prefill', async (session, text) => (await terminals.prefill(id.parse(session), z.string().max(512).parse(text))).ok)
  handle('terminal:resize', (session, cols, rows) => terminals.resize(id.parse(session), z.number().int().min(10).max(400).parse(cols), z.number().int().min(3).max(200).parse(rows)))
  handle('terminal:stop', session => terminals.stop(id.parse(session)))
  return { reopen }
}
