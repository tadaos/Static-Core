import { applySandboxAcl, startPipe } from '../pipe'
import type { AutoResume } from '../auto-resume'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'
import type { CardSync } from './card-sync'
import { observedInvocations } from './component-events'

// The CLI's named pipe: once it settles the dispatcher starts, then the boot's auto-resume (an agent typed in a card
// reserves its invocation through it). autoResume is created later in the wiring; read when the pipe has settled.
export function startPipeServer(core: Core, launches: Launches, { dispatcher }: Services, cards: CardSync, autoResume: () => AutoResume) {
  const { env, state, registry, pipeName, bootCards, links } = core
  const pipe = { server: null as { close(): Promise<void> } | null, error: null as string | null, degraded: null as string | null }
  // The invocation lifecycle the CLI reports (reserve, started, ended) changes a shell's agent for components (§6.4 §8).
  const invocations = observedInvocations(launches.invocations, workspaceId => links.componentEvent(workspaceId, 'agents'))
  void startPipe({ pipe: pipeName, registry, invocations, applyAcl: () => applySandboxAcl(pipeName, env.aclHelper), handler: async (session, method, params) => {
    const result = await dispatcher.rpc(session, method, params)
    if (method === 'hook.event' && (params as { event?: unknown }).event === 'SessionStart' && session.providerConfirmed) {
      cards.rememberProvider(session)
      // A new agent in a Terminal card, confirmed: the card's edges bind to it.
      if (session.shellId && session.active && registry.activeInvocation(session.shellId) === session) cards.regrant(session.shellId)
    }
    // Only a hook the dispatcher accepted (it threw otherwise) reaches the components' view of the agents.
    if (method === 'hook.event') {
      const { event, payload } = params as { event?: unknown; payload?: unknown }
      if ((event === 'SessionStart' || event === 'UserPromptSubmit' || event === 'Stop') && payload && typeof payload === 'object') links.componentHook(session, event, payload as Record<string, unknown>)
    }
    return result
  } })
    .then(server => { if (state.shuttingDown) void server.close(); else { pipe.server = server; pipe.degraded = server.degraded; dispatcher.start() } }, error => { pipe.error = String(error instanceof Error ? error.message : error); console.error(`[stcore pipe] startup failed: ${pipe.error}`) })
    .then(() => { if (!state.shuttingDown) void autoResume().start(bootCards) })
  return pipe
}
export type PipeState = ReturnType<typeof startPipeServer>
