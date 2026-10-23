// "Reabrir" (resume=false) and "Continuar conversa" (resume=true) for a card whose session ended or belongs to an
// earlier run (Plano §16, L1.3; L4.4 F3; §6.1 §3-4). The node keeps its id and edges; the capabilities the user last
// chose on those edges (data.capabilities) are granted again, through the same authorize path, wherever the other end
// is live. The card reopens as a Terminal (pwsh) in its effective cwd and runs its startup command with Enter
// (launchStartup): Reabrir the startup as saved, Continuar the startup with the resume of the conversation its
// SessionStart confirmed (resumeLine), or the startup alone when that is indeterminate, with the reason. A card from
// before v5 is migrated first (§5); its requests and grants are not carried over. The boot's auto-resume (§6.5 §3)
// reopens through here too; enter false (autoResume off) only types the line.
import type { Capability, Layout, Preset, ReopenResult } from '../../packages/protocol'
import { migrateTerminal } from './card-data'
import { effectiveCwd, presetFor, resumeLine, type ResumeLine } from './presets'
import type { LaunchStartup } from './startup-launch'

const PROGRAMS: readonly string[] = ['pwsh', 'claude', 'codex']
export const NO_STARTUP = 'Defina o comando de inicialização em Opções'
export type ReopenDeps = {
  layout(workspaceId: string): Layout
  save(workspaceId: string, layout: Layout): void
  sessions(workspaceId: string): { id: string; provider: string; active: boolean }[]
  launch(workspaceId: string, program: 'pwsh', roleName: null, cwd: string): Promise<ReopenResult['session']>
  stop(sessionId: string): void
  authorize(workspaceId: string, edgeId: string, capabilities: Capability[]): Capability[]
  workspaceCwd(workspaceId: string): string
  presets(): readonly Preset[]
  launchStartup: LaunchStartup
  isDirectory?(path: string): boolean
}

// signal: the boot item's cancel and deadline (§6.5), carried to launchStartup.
export type ReopenOptions = { resume: boolean; enter?: boolean; signal?: AbortSignal }
// What the line is composed from and whether it runs by itself: a change to any of them (card:configure) during the
// reopen makes the attempt stale, and launchStartup writes nothing more.
const configuration = (data: Record<string, unknown>, workspaceCwd: string) => { const { preset, startup, cwd, autoResume } = migrateTerminal(data, workspaceCwd); return JSON.stringify([preset, startup, cwd, autoResume]) }
export function cardReopener(deps: ReopenDeps) {
  // One reopen per card at a time: a second click while the first launch is pending would start a second session.
  // The lease is per operation: an aborted one gives it up at once, and its late continuation frees only its own.
  const inFlight = new Map<string, symbol>()
  async function reopen(workspaceId: string, nodeId: string, { resume, enter, signal }: ReopenOptions, owns: () => boolean): Promise<ReopenResult> {
    const node = deps.layout(workspaceId).nodes.find(node => node.id === nodeId)
    if (node?.type !== 'terminal') throw new Error('Card de terminal inexistente')
    const before = node.data.sessionId
    const previous = deps.sessions(workspaceId).find(session => session.id === before)
    if (previous?.active) throw new Error('O terminal deste card ainda está ativo')
    const program = String(previous?.provider ?? node.data.program ?? node.data.title)
    if (!PROGRAMS.includes(program)) throw new Error('Programa do card desconhecido')
    const workspaceCwd = deps.workspaceCwd(workspaceId)
    const options = migrateTerminal(node.data, workspaceCwd), composedFrom = configuration(node.data, workspaceCwd)
    const cwd = effectiveCwd(options.cwd, workspaceCwd, deps.isDirectory)
    const preset = presetFor(deps.presets(), options.preset), startup = typeof options.startup === 'string' ? options.startup : ''
    // A Shell (or a card with no startup) has no conversation to continue.
    if (resume && (preset.id === 'shell' || !startup)) throw new Error(NO_STARTUP)
    const line: ResumeLine = resume ? resumeLine(startup, preset, options.agent as Parameters<typeof resumeLine>[2], cwd) : { line: startup, resume: 'none' }
    const session = await deps.launch(workspaceId, 'pwsh', null, cwd)
    // The card may have changed while the launch was pending; then the new session belongs to nobody.
    let layout: Layout
    try {
      // A cancelled or timed-out boot item lost its lease: its late launch stops only the session it just made.
      if (signal?.aborted || !owns()) throw new Error('A reabertura foi cancelada')
      layout = deps.layout(workspaceId)
      const saved = layout.nodes.find(node => node.id === nodeId)
      if (!saved) throw new Error('O card foi removido durante a reabertura')
      if (saved.data.sessionId !== before) throw new Error('O card mudou durante a reabertura')
      // A Terminal has no role of its own: an agent typed in it gets the project's.
      const { role: _, ...data } = migrateTerminal(saved.data, workspaceCwd)
      saved.data = { ...data, title: saved.data.title, program: 'pwsh', sessionId: session.id }
      // Edges are authorized against the saved layout, so the new session id goes there first.
      deps.save(workspaceId, layout)
    } catch (error) { deps.stop(session.id); throw error }
    const granted: ReopenResult['granted'] = {}
    for (const edge of layout.edges) {
      const remembered = edge.data?.capabilities ?? []
      if (!remembered.length || (edge.source !== nodeId && edge.target !== nodeId)) continue
      // The other end may be closed; its own reopen grants the edge later. A remembered ask toward this card waits for
      // its agent (granted again at its SessionStart). The label shows what is in effect.
      try { granted[edge.id] = deps.authorize(workspaceId, edge.id, remembered) } catch {}
    }
    const current = () => {
      try { const saved = deps.layout(workspaceId).nodes.find(node => node.id === nodeId); return !!saved && saved.data.sessionId === session.id && configuration(saved.data, workspaceCwd) === composedFrom } catch { return false }
    }
    const result = await deps.launchStartup({ workspaceId, nodeId, sessionId: session.id, preset: preset.id }, line.line, { enter, signal, current })
    const { line: _, ...info } = line
    return { session, program: 'pwsh', granted, startup: result, ...(resume ? { resume: info } : {}) }
  }
  return async (workspaceId: string, nodeId: string, options: ReopenOptions) => {
    const key = `${workspaceId}/${nodeId}`
    if (inFlight.has(key)) throw new Error('Este card já está sendo reaberto')
    const lease = Symbol(key), release = () => { if (inFlight.get(key) === lease) inFlight.delete(key) }
    inFlight.set(key, lease)
    options.signal?.addEventListener('abort', release, { once: true })
    try { return await reopen(workspaceId, nodeId, options, () => inFlight.get(key) === lease) } finally { options.signal?.removeEventListener('abort', release); release() }
  }
}
