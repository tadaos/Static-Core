import { randomUUID } from 'node:crypto'
import { uniqueName, type CardArea, type CanvasNode, type Layout, type StartupResult, type TerminalOptions } from '../../../packages/protocol'
import { assertNameFree, configureTerminal } from '../card-data'
import { effectiveCwd, isDirectory } from '../terminal-options'
import type { Core } from './core'
import type { Launches } from './launches'

export type CreatedTerminal = { nodeId: string; sessionId: string; title: string; startup: StartupResult }
export type CreateTerminal = (workspaceId: string, options: TerminalOptions, area: CardArea, naming?: 'auto' | 'exact') => Promise<CreatedTerminal>

// A Terminal main creates (A1c, §6.1 §8): the shell starts in the card's effective cwd, main saves the node (as Reabrir
// does) and runs its startup with Enter.
export function terminalCreator(core: Pick<Core, 'store' | 'terminals'>, launches: Pick<Launches, 'launch' | 'launchStartup'>, creating: Map<string, Set<string>>): CreateTerminal {
  const { store, terminals } = core
  const { launch, launchStartup } = launches
  return async (workspaceId, options, area, naming) => {
    const nodeId = randomUUID()
    // Validated as card:configure does, before anything starts ('exact': a name another card has is refused here).
    const draft: Layout = { nodes: [{ id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: '', program: 'pwsh' } }], edges: [] }
    configureTerminal(draft, nodeId, options, isDirectory)
    if (naming !== 'auto') assertNameFree(store.workspace(workspaceId).layout, null, String(draft.nodes[0].data.title))
    const session = await launch(workspaceId, effectiveCwd(options.cwd?.trim(), store.workspace(workspaceId).cwd))
    // The renderer's create learns the node when the call returns: until its save has it, a save sent before keeps it.
    const pending = creating.get(workspaceId) ?? new Set<string>()
    creating.set(workspaceId, pending.add(nodeId))
    let title: string
    try {
      // Chosen (or checked again) with the node's save, no await in between: a create that raced keeps its own name.
      const layout = store.workspace(workspaceId).layout
      title = String(draft.nodes[0].data.title)
      if (naming === 'auto') title = uniqueName(title, layout.nodes.map(node => typeof node.data.title === 'string' ? node.data.title : ''))
      else assertNameFree(layout, null, title)
      const node: CanvasNode = { id: nodeId, type: 'terminal', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height, data: { ...draft.nodes[0].data, title, sessionId: session.id } }
      layout.nodes.push(node)
      store.saveLayout(workspaceId, layout)
    } catch (error) { pending.delete(nodeId); void terminals.stop(session.id).catch(() => {}); throw error }
    // The node is saved: the renderer must learn it, so a startup that throws is reported as not run.
    const startup: StartupResult = await launchStartup(session.id, options.startup).catch(() => ({ prefilled: false, submitted: false, reason: 'rejected' }) as const)
    return { nodeId, sessionId: session.id, title, startup }
  }
}
