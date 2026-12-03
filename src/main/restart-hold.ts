// D47: a request still queued (never pasted) when the app closes survives it. The shutdown holds it with its target's
// card and conversation (holdLocator); on the boot after it the request goes to the agent resumed in that card once it
// proved the same conversation, and fails (target_exited) when the card came back with no agent or another one
// (HeldRequests). A request already pasted is never held: it ends as before (app_restarted).
import type { AutoResumeProgress, DeliveryBinding } from '../../packages/protocol'
import type { Request, Requests, RestartHold } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'

export type HoldDeps = {
  registry: Pick<SessionRegistry, 'get' | 'lastAgent'>
  // A card's node in the saved layout, by the card's session id.
  nodeOf(workspaceId: string, cardId: string): string | undefined
  fileOrigin?(workspaceId: string, nodeId: string): boolean
}
// Only an agent whose conversation is known (confirmed by a hook, discovered, or harvested at exit) is held for.
export function holdLocator({ registry, nodeOf, fileOrigin }: HoldDeps) {
  return (row: Request): { binding: DeliveryBinding; hold: RestartHold } | undefined => {
    try {
      const agent = registry.get(row.target), cardId = agent.shellId ?? agent.id
      const last = registry.lastAgent(cardId)
      if (!last || last.invocationId !== agent.id || !last.providerId) return undefined
      const bound = row.target_binding ? JSON.parse(row.target_binding) as DeliveryBinding : undefined
      const nodeId = bound?.nodeId ?? nodeOf(agent.workspaceId, cardId)
      if (!nodeId) return undefined
      const hold: RestartHold = { provider: last.provider, providerId: last.providerId, originNode: null }
      if (fileOrigin?.(agent.workspaceId, row.origin)) {
        hold.originNode = row.origin
        hold.originKind = 'file'
      } else {
        try { const origin = registry.get(row.origin); hold.originNode = nodeOf(origin.workspaceId, origin.shellId ?? origin.id) ?? null } catch { /* An unknown sender keeps its id. */ }
      }
      return { binding: bound ?? { workspaceId: agent.workspaceId, nodeId, cardId, agentId: agent.id, generation: agent.generation }, hold }
    } catch { return undefined }
  }
}

export type SettleDeps = {
  requests: Pick<Requests, 'allHeld' | 'adoptHeld' | 'failHeld'>
  registry: Pick<SessionRegistry, 'get' | 'agentForCard' | 'lastAgent'>
  // A Terminal node's session id as the layout has it now (the last run's until the card is reopened); undefined when
  // the node is gone.
  card(workspaceId: string, nodeId: string): { sessionId?: string } | undefined
  fileOrigin?(workspaceId: string, nodeId: string): boolean
}
type Held = Request & { hold: RestartHold }
type Decision = 'wait' | { fail: string } | { origin: string; binding: DeliveryBinding }
const FINAL: readonly AutoResumeProgress['state'][] = ['ready', 'launched', 'prefilled', 'skipped', 'waiting_user', 'cancelled']
// What the last shutdown held, on the boot after it. A request is handed over only when both ends are known: its
// target card's agent proved (a hook, discovery) it runs the held conversation, and its sender's card runs again (its
// agent once started, else its shell). Unknown is waited for: settle runs on each progress of the boot's resume and on
// a timer, and expire fails what is still held at the deadline (main: 60 s after the boot's resume ended).
export class HeldRequests {
  private ended = new Set<string>()
  // boot: the cards the boot restores; a card outside it is as it will be.
  constructor(private deps: SettleDeps, private boot: { workspaceId: string; nodeId: string }[]) {}
  progress(progress: AutoResumeProgress) {
    if (!FINAL.includes(progress.state)) return
    this.ended.add(`${progress.workspaceId}/${progress.nodeId}`)
    this.settle()
  }
  settle() {
    for (const row of this.deps.requests.allHeld()) {
      const decision = this.decide(row)
      if (decision === 'wait') continue
      if ('fail' in decision) this.deps.requests.failHeld(row.id, decision.fail)
      else this.deps.requests.adoptHeld(row.id, decision.origin, decision.binding)
    }
  }
  expire() { this.deps.requests.failHeld() }
  // Every card the boot restores ended its resume (the deadline counts from here).
  bootEnded() { return this.boot.every(card => this.ended.has(`${card.workspaceId}/${card.nodeId}`)) }
  private resumed(workspaceId: string, nodeId: string) {
    return this.ended.has(`${workspaceId}/${nodeId}`) || !this.boot.some(card => card.workspaceId === workspaceId && card.nodeId === nodeId)
  }
  private session(id: string | undefined): ManagedSession | undefined {
    try { return id ? this.deps.registry.get(id) : undefined } catch { return undefined }
  }
  private decide(row: Held): Decision {
    const { workspaceId, nodeId } = JSON.parse(row.target_binding!) as DeliveryBinding
    const node = this.deps.card(workspaceId, nodeId)
    if (!node) return { fail: 'target_exited' }
    if (!this.resumed(workspaceId, nodeId)) return 'wait'
    const card = this.session(node.sessionId)
    if (!card?.active || card.shellId) return { fail: 'target_exited' }
    let agent: ManagedSession | undefined
    try { agent = this.deps.registry.agentForCard(card.id) } catch { agent = undefined }
    if (!agent?.active || agent.provider === 'pwsh' || agent.providerChanged) return { fail: 'target_exited' }
    if (agent.shellId && agent.invocationState !== 'running') return 'wait'
    // Only a conversation the agent proved counts; one still unknown is waited for, never assumed.
    const proven = this.deps.registry.lastAgent(card.id)
    if (proven?.invocationId !== agent.id || !proven.providerId) return 'wait'
    if (proven.provider !== row.hold.provider || proven.providerId !== row.hold.providerId) return { fail: 'target_exited' }
    const origin = this.origin(workspaceId, row)
    if (origin === 'wait' || 'fail' in origin) return origin
    return { origin: origin.id, binding: { workspaceId, nodeId, cardId: card.id, agentId: agent.id, generation: agent.generation } }
  }
  // The sender's card as it runs now: its agent once started, else its shell.
  private origin(workspaceId: string, row: Held): { id: string } | Exclude<Decision, { origin: string }> {
    if (row.hold.originKind === 'file') {
      const id = row.hold.originNode
      return id && this.deps.fileOrigin?.(workspaceId, id) ? { id } : { fail: 'origin_exited' }
    }
    const node = row.hold.originNode ? this.deps.card(workspaceId, row.hold.originNode) : undefined
    if (!node) return { fail: 'origin_exited' }
    if (!this.resumed(workspaceId, row.hold.originNode!)) return 'wait'
    const card = this.session(node.sessionId)
    if (!card?.active || card.shellId) return { fail: 'origin_exited' }
    let agent: ManagedSession | undefined
    try { agent = this.deps.registry.agentForCard(card.id) } catch { agent = undefined }
    if (agent && agent.shellId && agent.invocationState === 'reserved') return 'wait'
    return { id: agent?.active && agent.provider !== 'pwsh' && (!agent.shellId || agent.invocationState === 'running') ? agent.id : card.id }
  }
}
