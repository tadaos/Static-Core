import { app } from 'electron'
import { join } from 'node:path'
import { deliveryCaptures } from '../delivery/attempt-capture'
import { Dispatcher, type WorkspaceName } from '../dispatcher'
import { presetFor, loadPresets } from '../presets'
import { sessionServices } from '../session-services'
import { agentTerminal } from '../agent-queue'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Push } from './notifications'
import { sessionIdentity } from '../identity'
import { createCodexAdapter } from '../delivery/codex'
import type { DeliveryAdapter } from '../delivery/adapter'
import type { InboxNotice } from '../../../packages/protocol'

// The plan/Enter loop is shared by every agent. Other CLIs need no Codex composer layout to be eligible;
// retain the same visible menu/selection blockers, and let the host's settled/human-input guards decide the rest.
function commandAdapter(preset: 'opencode'|'antigravity'): DeliveryAdapter {
  const adapter=createCodexAdapter()
  return {...adapter,preset,ready(screen) {
    const verdict=adapter.ready(screen)
    return verdict.reason==='no_composer'||verdict.reason==='cursor_not_at_start' ? {ready:true,reason:null} : verdict
  }}
}

// The pipe's dispatcher (stcore list/send/ask/…) and its TUI delivery host (§6.2).
export function createDispatcher(core: Core, launches: Launches, push: Push) {
  const { store, requests, registry, terminals, roleList } = core
  // Card names for `stcore` targets, read from the saved layout of the caller's workspace only (Plano §16, L1.2).
  const workspaceNames = (workspaceId: string): WorkspaceName[] => store.workspace(workspaceId).layout.nodes.flatMap(node =>
    node.type === 'terminal' || node.type === 'note' || node.type === 'portal' || node.type === 'file' || node.type === 'agent' ? [{ nodeId: node.id, title: node.data.title, type: node.type, ...(node.type === 'terminal' && node.data.sessionId ? { sessionId: node.data.sessionId } : {}),
      ...(node.type === 'agent' && typeof node.data.engineAgent === 'string' && /^[\w-]{1,64}$/.test(node.data.engineAgent) ? { engineAgent: node.data.engineAgent } : {}) }] : [])
  // Adapters and `stcore check` address the agent (invocation id); its screen is its shell's PTY (agentTerminal).
  const agentScreens = agentTerminal(registry, terminals)
  // `stcore notify` (5.62), only when the user asked to be told (the skill says so): always to the inbox, and a system
  // notification too when they are on (D3).
  const notify = (notice: InboxNotice, title: string) => {
    if (!core.window.isDestroyed()) core.window.webContents.send('inbox:notice', notice)
    return push('staticCore', `${title}: ${notice.text}`)
  }
  const dispatcher = new Dispatcher(registry, requests, sessionServices(store, requests, roleList, id => agentScreens.inspect(id), notify), workspaceNames)
  // TUI delivery (§6.2): the host types into the agent's screen. The preset is the execution's own (an invocation's
  // provider, a raw launch's preset), never the card's current options; an unknown one has no delivery.
  dispatcher.useTuiDelivery({
    terminal: { inspect: (id, options) => agentScreens.inspect(id, options), write: (id, text) => agentScreens.write(id, text), capture: deliveryCaptures(join(app.getPath('userData'), 'delivery-captures')) },
    deliveryLaunchBaseline: launches.baselines.get,
    adapters: { opencode: commandAdapter('opencode'), antigravity: commandAdapter('antigravity') },
    // A plain shell card runs a request as one command line (5.35), through the same prefill/submit as a startup.
    // stcore ask --raw (plano-migracao R): to the card's PTY, by terminals.write (not human typing).
    raw: { guard: id => terminals.rawGuard(id), write: (id, data) => agentScreens.write(id, data) },
    shell: { prefill: (id, text, options) => terminals.prefill(id, text, options), submit: (id, text, ticket, beforeEnter) => terminals.submit(id, text, ticket, beforeEnter), inspect: id => terminals.inspect(id) },
    preset: agent => {
      const identity = sessionIdentity(agent)
      if (!identity.isAgent) return undefined
      const { delivery, detector, hooks } = presetFor(loadPresets(app.getPath('userData')).presets, identity.preset, identity.binary ?? '')
      return { delivery, detector, hooks }
    }
  })
  return { dispatcher, agentScreens }
}
export type Services = ReturnType<typeof createDispatcher>
