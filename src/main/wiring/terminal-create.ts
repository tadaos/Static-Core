import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { uniqueName, type CardArea, type CanvasNode, type Layout, type StartupResult, type TerminalOptions } from '../../../packages/protocol'
import { assertNameFree, configureTerminal } from '../card-data'
import { effectiveCwd, isDirectory, loadPresets } from '../presets'
import type { Core } from './core'
import type { Launches } from './launches'

export type CreatedTerminal = { nodeId: string; sessionId: string; title: string; startup: StartupResult }
// next: an agent's `stcore terminal create` (plano-migracao T): the card it is linked to (the only edge it gets), and
// the renderer learns node and edge from main (canvas:card), as a note an agent creates.
export type CreateTerminal = (workspaceId: string, options: TerminalOptions, area: CardArea, naming: 'auto' | 'exact' | undefined, next?: { linkTo: string }) => Promise<CreatedTerminal>

// `stcore terminal create --preset <id> [--name]` (plano-migracao T): only a preset of presets.json, in the
// workspace's cwd, with the preset's startup; no env, command or cwd from the caller. A pwsh card of its own (its own
// credentials, as any launch), to the right of the caller's card, linked to it only. No retry.
export function agentTerminalCreator(store: Pick<Core['store'], 'workspace'>, create: CreateTerminal, presets: () => { id: string; defaultName: string; startup: string }[]) {
  return async (caller: { workspaceId: string; cardSession: string }, input: { preset: string; name?: string }) => {
    const card = store.workspace(caller.workspaceId).layout.nodes.find(node => node.type === 'terminal' && node.data.sessionId === caller.cardSession)
    if (!card) throw new Error('Your card is not on the canvas yet')
    const preset = presets().find(preset => preset.id === input.preset)
    if (!preset) throw new Error(`Preset ${input.preset} não existe`)
    const width = card.width ?? 420, height = card.height ?? 250
    const area = { x: card.position.x + width + 24, y: card.position.y, width, height }
    const options: TerminalOptions = { title: input.name?.trim() || preset.defaultName, preset: preset.id, startup: preset.startup, autoResume: preset.id !== 'shell' }
    const created = await create(caller.workspaceId, options, area, 'auto', { linkTo: card.id })
    return { name: created.title, nodeId: created.nodeId, sessionId: created.sessionId, startup: created.startup }
  }
}

// A Terminal main creates (A1c, §6.1 §8): the shell starts in the card's effective cwd, main saves the node (as
// Reabrir does) and runs its startup with Enter. Used by terminal:create (the renderer's) and terminal.create (an agent's).
export function terminalCreator(core: Core, launches: Launches, creating: Map<string, Set<string>>): CreateTerminal {
  const { store, terminals, links } = core
  const { launch, launchStartup } = launches
  return async (workspaceId, options, area, naming, next) => {
    const workspaceCwd = store.workspace(workspaceId).cwd, presets = loadPresets(app.getPath('userData')).presets
    const nodeId = randomUUID()
    const cwd = options.cwd?.trim() ? options.cwd.trim() : undefined
    // Validated as card:configure does, before anything starts ('exact': a name another card has is refused here).
    const draft: Layout = { nodes: [{ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: '', program: 'pwsh' } }], edges: [] }
    configureTerminal(draft, nodeId, options, presets, isDirectory)
    if (naming !== 'auto') assertNameFree(store.workspace(workspaceId).layout, null, String(draft.nodes[0].data.title))
    if (next && !store.workspace(workspaceId).layout.nodes.some(node => node.id === next.linkTo)) throw new Error('Card not in workspace')
    const session = await launch(workspaceId, 'pwsh', null, undefined, effectiveCwd(cwd, workspaceCwd))
    // The renderer's create learns the node when the call returns: until its save has it, a save sent before keeps it.
    // An agent's is kept by noteCards.reconcile instead, which also keeps its edge (creating would re-add only the node).
    const pending = creating.get(workspaceId) ?? new Set<string>()
    if (!next) creating.set(workspaceId, pending.add(nodeId))
    let title: string
    try {
      // Chosen (or checked again) with the node's save, no await in between: a create that raced keeps its own name.
      const layout = store.workspace(workspaceId).layout, others = layout.nodes.map(node => typeof node.data.title === 'string' ? node.data.title : '')
      title = String(draft.nodes[0].data.title)
      if (naming === 'auto') title = uniqueName(title, others)
      else assertNameFree(layout, null, title)
      if (next && !layout.nodes.some(node => node.id === next.linkTo)) throw new Error('Card not in workspace')
      if (next && layout.nodes.length >= 100) throw new Error('Workspace has too many cards')
      const node: CanvasNode = { id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...draft.nodes[0].data, title, sessionId: session.id } }
      const edges = next ? [{ id: randomUUID(), source: next.linkTo, target: nodeId }] : []
      layout.nodes.push(node)
      layout.edges.push(...edges)
      store.saveLayout(workspaceId, layout)
      if (next) store.announceCard({ workspaceId, added: { node, edges } })
      links.componentCards(workspaceId)
    } catch (error) { pending.delete(nodeId); void terminals.stop(session.id).catch(() => {}); throw error }
    // The node is saved: the renderer must learn it, so a startup that throws is reported as not run.
    const startup: StartupResult = await launchStartup({ workspaceId, nodeId, sessionId: session.id, preset: options.preset }, options.startup)
      .catch(() => ({ prefilled: false, submitted: false, reason: 'rejected' }) as const)
    return { nodeId, sessionId: session.id, title, startup }
  }
}
