import { app } from 'electron'
import { join } from 'node:path'
import { deliveryCaptures } from '../delivery/attempt-capture'
import { Dispatcher, type WorkspaceName } from '../dispatcher'
import { presetFor, loadPresets } from '../presets'
import { sessionServices } from '../session-services'
import { agentTerminal } from '../agent-queue'
import type { Core } from './core'
import type { Launches } from './launches'

// The pipe's dispatcher (stcore list/send/ask/…) and its TUI delivery host (§6.2).
export function createDispatcher(core: Core, launches: Launches) {
  const { store, requests, registry, terminals, roleList } = core
  // Card names for `stcore` targets, read from the saved layout of the caller's workspace only (Plano §16, L1.2).
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(node =>
    node.type === 'terminal' || node.type === 'note' || node.type === 'portal' ? [{ nodeId: node.id, title: node.data.title, type: node.type, ...(node.type === 'terminal' && node.data.sessionId ? { sessionId: node.data.sessionId } : {}) }] : [])
  // Adapters and `stcore check` address the agent (invocation id); its screen is its shell's PTY (agentTerminal).
  const agentScreens = agentTerminal(registry, terminals)
  const dispatcher = new Dispatcher(registry, requests, {}, sessionServices(store, requests, roleList, id => agentScreens.inspect(id)), workspaceNames)
  // TUI delivery (§6.2): the host types into the agent's screen. The preset is the execution's own (an invocation's
  // provider, a raw launch's preset), never the card's current options; an unknown one has no delivery.
  dispatcher.useTuiDelivery({
    terminal: { inspect: (id, options) => agentScreens.inspect(id, options), write: (id, text) => agentScreens.write(id, text), capture: deliveryCaptures(join(app.getPath('userData'), 'delivery-captures')) },
    deliveryLaunchBaseline: launches.baselines.get,
    // A plain shell card runs a request as one command line (5.35), through the same prefill/submit as a startup.
    shell: { prefill: (id, text, options) => terminals.prefill(id, text, options), submit: (id, text, ticket, beforeEnter) => terminals.submit(id, text, ticket, beforeEnter), inspect: id => terminals.inspect(id) },
    preset: agent => {
      const id = agent.rawPreset ?? (agent.provider === 'pwsh' ? undefined : agent.provider)
      if (!id) return undefined
      const { delivery, detector, hooks } = presetFor(loadPresets(app.getPath('userData')).presets, id)
      return { delivery, detector, hooks }
    }
  })
  return { dispatcher, agentScreens }
}
export type Services = ReturnType<typeof createDispatcher>
