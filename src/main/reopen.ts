// "Reabrir" for a Terminal card whose session ended or belongs to an earlier run; the boot opens every card through here
// too (boot-terminals.ts). The node keeps its id and edges, which stay in effect for the new session (5.34: a connection
// is the whole permission). It opens a new shell in the card's effective cwd and types its startup command, with Enter
// unless enter is false.
import type { Layout, ReopenResult } from '../../packages/protocol'
import { effectiveCwd } from './terminal-options'
import type { LaunchStartup } from './startup-launch'

export type ReopenDeps = {
  layout(workspaceId: string): Layout
  save(workspaceId: string, layout: Layout): void
  active(sessionId: string): boolean
  launch(workspaceId: string, cwd: string): Promise<{ id: string }>
  stop(sessionId: string): void
  workspaceCwd(workspaceId: string): string
  launchStartup: LaunchStartup
  isDirectory?(path: string): boolean
}
// signal: the boot item's cancel, carried to launchStartup.
export type ReopenOptions = { enter?: boolean; signal?: AbortSignal }
export type Reopen = (workspaceId: string, nodeId: string, options?: ReopenOptions) => Promise<ReopenResult>
// What the command and its folder come from: a change to any of them (card:configure) during the reopen makes the attempt
// stale, and launchStartup writes nothing more.
const configuration = ({ startup, cwd, autoRun }: Record<string, unknown>) => JSON.stringify([startup, cwd, autoRun])
export function cardReopener(deps: ReopenDeps): Reopen {
  // One reopen per card at a time: a second click while the first launch is pending would start a second session.
  // The lease is per operation: an aborted one gives it up at once, and its late continuation frees only its own.
  const inFlight = new Map<string, symbol>()
  async function reopen(workspaceId: string, nodeId: string, { enter, signal }: ReopenOptions, owns: () => boolean): Promise<ReopenResult> {
    const node = deps.layout(workspaceId).nodes.find(node => node.id === nodeId)
    if (node?.type !== 'terminal') throw new Error('Card de terminal inexistente')
    const before = node.data.sessionId
    if (before && deps.active(before)) throw new Error('O terminal deste card ainda está ativo')
    const composedFrom = configuration(node.data)
    const session = await deps.launch(workspaceId, effectiveCwd(node.data.cwd, deps.workspaceCwd(workspaceId), deps.isDirectory))
    // The card may have changed while the launch was pending; then the new session belongs to nobody.
    try {
      if (signal?.aborted || !owns()) throw new Error('A reabertura foi cancelada')
      const layout = deps.layout(workspaceId), saved = layout.nodes.find(node => node.id === nodeId)
      if (!saved) throw new Error('O card foi removido durante a reabertura')
      if (saved.data.sessionId !== before) throw new Error('O card mudou durante a reabertura')
      saved.data.sessionId = session.id
      // Connections are checked against the saved layout, so the new session id goes there first.
      deps.save(workspaceId, layout)
    } catch (error) { deps.stop(session.id); throw error }
    const current = () => {
      try { const saved = deps.layout(workspaceId).nodes.find(node => node.id === nodeId); return !!saved && saved.data.sessionId === session.id && configuration(saved.data) === composedFrom } catch { return false }
    }
    const startup = typeof node.data.startup === 'string' ? node.data.startup : ''
    return { sessionId: session.id, startup: await deps.launchStartup(session.id, startup, { enter, signal, current }) }
  }
  return async (workspaceId, nodeId, options = {}) => {
    const key = `${workspaceId}/${nodeId}`
    if (inFlight.has(key)) throw new Error('Este card já está sendo reaberto')
    const lease = Symbol(key), release = () => { if (inFlight.get(key) === lease) inFlight.delete(key) }
    inFlight.set(key, lease)
    options.signal?.addEventListener('abort', release, { once: true })
    try { return await reopen(workspaceId, nodeId, options, () => inFlight.get(key) === lease) } finally { options.signal?.removeEventListener('abort', release); release() }
  }
}
