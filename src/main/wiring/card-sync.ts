import type { Layout } from '../../../packages/protocol'
import type { ManagedSession } from '../session-registry'
import { withMainData } from '../card-data'
import { onConfirmedStart } from '../invocation-started'
import { harvestCodexResume } from '../resume/harvest'
import type { Core } from './core'
import type { Launches } from './launches'

// Card data owned by main (card-data.ts), kept in step with the registry.
export function wireCardSync(core: Core, launches: Launches) {
  const { store, links, registry, terminals, agentCommands, launchedProviders } = core
  const { invocations } = launches
  // Card data owned by main (card-data.ts): the session ids main set, the registry's association for each card's
  // conversation (§6.5 §1) and the Terminals' last agent commands, else what is saved for the node.
  const withProviderIds = (workspaceId: string, layout: Layout, sessions: 'saved' | 'layout' = 'saved') => withMainData(layout, store.workspace(workspaceId).layout, {
    // A legacy direct card's conversation: confirmed by its hook or found by discovery (5.10, lastAgent).
    providerId: sessionId => { try { return registry.get(sessionId).provider === 'pwsh' ? undefined : registry.lastAgent(sessionId)?.providerId ?? undefined } catch { return undefined } },
    // A session of an earlier run (or not a card) is unknown to the registry: what is saved stays.
    agent: sessionId => { try { return registry.associationForCard(sessionId) } catch { return { state: 'unchanged' } } },
    launched: sessionId => launchedProviders.get(sessionId),
    command: sessionId => agentCommands.get(sessionId)
  }, sessions)
  // Written when it changes (SessionStart, a new agent command), in case the renderer does not save the layout again;
  // a card not saved yet gets it on its first save through withProviderIds.
  const persistCardData = (workspaceId: string) => {
    const layout = store.workspace(workspaceId).layout, before = JSON.stringify(layout)
    const after = withProviderIds(workspaceId, JSON.parse(before) as Layout)
    if (JSON.stringify(after) !== before) store.saveLayout(workspaceId, after)
  }
  links.persistCardData = persistCardData
  const rememberProvider = (session: ManagedSession) => persistCardData(session.workspaceId)
  // A SessionStart that came before `invocation.started`: the card's conversation is persisted once it started.
  onConfirmedStart(invocations, registry, shell => persistCardData(shell.workspaceId))
  // §6.5 §1: a confirmed or invalidated conversation is written at once, before anything else reads the card.
  registry.onAssociation(cardId => {
    try { persistCardData(registry.get(cardId).workspaceId) } catch (error) { console.error('staticCore: card conversation not saved', error) }
  })
  // An agent typed in a card really launched once it started (its process runs), not when it was reserved.
  const lifecycleOf = invocations.connection.bind(invocations)
  invocations.connection = () => {
    const connection = lifecycleOf()
    return { ...connection, rpc: async (shell, method, input) => {
      // D32: a Codex that exits prints its resume id; read it from the card's screen while the agent is still current.
      if (method === 'invocation.ended') {
        const agent = registry.activeInvocation(shell.id)
        if (agent?.provider === 'codex' && !agent.providerConfirmed) {
          // ConPTY may hand over the last output a little after the wrapper reports the exit.
          let id: string | null = null
          for (let attempt = 0; attempt < 4 && !id; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 250))
            id = await terminals.inspect(shell.id).then(screen => harvestCodexResume(screen.lines), () => null)
          }
          if (id && registry.activeInvocation(shell.id) === agent) registry.harvested(agent.id, id)
        }
      }
      const result = await connection.rpc(shell, method, input)
      if (method === 'invocation.started') { const agent = registry.activeInvocation(shell.id); if (agent?.invocationState === 'running') launches.launchedIn(shell.id, agent.provider) }
      return result
    } }
  }
  return { withProviderIds, rememberProvider }
}
export type CardSync = ReturnType<typeof wireCardSync>
