import { z } from 'zod'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Credentials } from '../cli/client'
import type { StartupLifecycle, RawReservation } from './startup-launch'
import type { ShellPrompt, PrefillTicket } from './terminals'
export type ManagedSession = { id: string; generation: number; token: string; workspaceId: string; provider: 'claude'|'codex'|'pwsh'; providerId: string|null; providerConfirmed?: boolean; version: string|null; active: boolean; paused: boolean; bootstrapped: boolean; role?: {name:string;hash:string;source:string;path:string}; bootstrapPrompt?: string; bootstrapTurn?: string; deliveryReason?: string|null; providerChanged?:boolean; shellId?:string; invocationState?:'reserved'|'running'|'ended'; cwd?:string; rawPreset?: 'opencode'|'antigravity'; launchBaseline?: {promptRevision:number;promptSeq:number} }
export class SessionRegistry {
  private lastInvocations = new Map<string, string>()
  // A card is a shell or a direct legacy agent; an invocation only belongs to its shell's card.
  private card(cardId:string) { const card=this.get(cardId); if(card.shellId)throw new Error('Session is not a card'); return card }
  agentForCard(cardId:string) { const card=this.card(cardId); return card.active ? (card.provider==='pwsh'?this.activeInvocation(cardId):card) : undefined }
  requireAgent(cardId:string, expectedAgentId:string): ManagedSession { const agent=this.agentForCard(cardId); if(!agent || (agent.provider==='pwsh' && !agent.rawPreset) || agent.id!==expectedAgentId)throw new Error('agent_changed'); return agent }
  invocationStarted(id:string) { const agent=this.get(id); if(!agent.active || !agent.shellId || this.activeInvocation(agent.shellId)!==agent)throw new Error('agent_changed'); this.lastInvocations.set(agent.shellId,id) }
  lastAgent(cardId:string) {
    const card=this.card(cardId), lastId=card.provider==='pwsh'?this.lastInvocations.get(cardId):cardId
    const agent=lastId?this.get(lastId):undefined
    return agent && agent.provider!=='pwsh'?{invocationId:agent.id,provider:agent.provider,providerId:agent.providerConfirmed?agent.providerId:null}:undefined
  }
  private invocations = new Map<string, string>()
  private revoked = new Set<(id:string)=>void>()
  onRevoke(listener:(id:string)=>void) { this.revoked.add(listener); return () => { this.revoked.delete(listener) } }
  activeInvocation(shellId:string) { const id=this.invocations.get(shellId); const s=id?this.sessions.get(id):undefined; return s?.active?s:undefined }
  shellFor(id:string) { const s=this.get(id); return s.shellId?this.get(s.shellId):undefined }
  invocationEligible(id:string) { const s=this.get(id); return !s.shellId || (s.invocationState==='running' && (s.rawPreset!==undefined || s.providerConfirmed===true) && this.activeInvocation(s.shellId)===s && this.get(s.shellId).active) }
  // Raw launches carry no hook credentials and never become remembered conversations.
  startupLifecycle(targetExited: (id:string) => unknown, baseline:(shellId:string,ticket:PrefillTicket)=>{promptRevision:number;promptSeq:number}): StartupLifecycle {
    const reservations = new Map<string, {reservation:RawReservation;agent:ManagedSession;shellGeneration:number}>()
    const finish = (launchId:string) => {
      const entry = reservations.get(launchId)
      if (!entry) return
      reservations.delete(launchId)
      this.revoke(entry.agent.id)
      try { targetExited(entry.agent.id) } catch { /* Cleanup must not escape a terminal event. */ }
    }
    const owner = (reservation:RawReservation) => {
      const entry = reservations.get(reservation.launchId)
      if (!entry || entry.reservation !== reservation) throw new Error('raw_launch_changed')
      const shell = this.get(entry.agent.shellId!)
      if (!shell.active || shell.generation !== entry.shellGeneration || this.activeInvocation(shell.id) !== entry.agent) throw new Error('raw_launch_changed')
      return entry
    }
    this.onRevoke(id => {
      for (const [launchId, entry] of reservations) {
        if (entry.agent.id === id || entry.agent.shellId === id) finish(launchId)
      }
    })
    this.rawPromptListeners.add(event => {
      for (const [launchId, entry] of reservations) {
        if (entry.agent.shellId === event.sessionId && entry.shellGeneration === event.generation &&
          event.promptRevision > entry.agent.launchBaseline!.promptRevision) finish(launchId)
      }
    })
    return {
      reserve: (card, ticket) => {
        if (card.preset !== 'opencode' && card.preset !== 'antigravity') throw new Error('raw_preset_unsupported')
        const shell = this.get(card.sessionId)
        if (!shell.active || shell.provider !== 'pwsh' || shell.workspaceId !== card.workspaceId || shell.generation !== ticket.generation) throw new Error('shell_ending')
        if (this.activeInvocation(shell.id)) throw new Error('invocation_active')
        const launch = baseline(shell.id, ticket)
        if (launch.promptRevision !== ticket.promptRevision || launch.promptSeq > ticket.seq) throw new Error('shell_prompt_changed')
        const agent = this.create(shell.workspaceId, 'pwsh')
        agent.token = ''
        agent.shellId = shell.id
        agent.rawPreset = card.preset
        agent.invocationState = 'reserved'
        agent.launchBaseline = { ...launch }
        this.invocations.set(shell.id, agent.id)
        const reservation = { launchId: randomUUID(), binding: { workspaceId: card.workspaceId, nodeId: card.nodeId, cardId: shell.id, agentId: agent.id, generation: agent.generation } }
        reservations.set(reservation.launchId, { reservation, agent, shellGeneration: shell.generation })
        return reservation
      },
      submitted: (reservation, _info) => {
        const { agent } = owner(reservation)
        agent.invocationState = 'running'
      },
      cancelled: (reservation, _info) => {
        // Even an ambiguous Enter invalidates this reservation: delivery stays off without an identified execution.
        finish(reservation.launchId)
      }
    }
  }
  private rawPromptListeners = new Set<(event:ShellPrompt)=>void>()
  shellPrompt(event:ShellPrompt): void {
    for (const listener of this.rawPromptListeners) listener(event)
  }
  childExited(agentId:string): void {
    const agent = this.get(agentId)
    if (agent.rawPreset) this.revoke(agent.id)
  }
  reserveInvocation(shellId:string, provider:'claude'|'codex', cwd:string) {
    const shell=this.get(shellId)
    if (!shell.active || shell.provider!=='pwsh') throw new Error('shell_ending: shell unavailable')
    if(this.activeInvocation(shellId))throw new Error('invocation_active: an agent already owns this shell')
    const invocation=this.create(shell.workspaceId,provider)
    invocation.shellId=shellId; invocation.cwd=cwd; invocation.invocationState='reserved'; this.invocations.set(shellId,invocation.id)
    return invocation
  }
  private sessions = new Map<string, ManagedSession>()
  constructor(readonly pipe: string) {}
  create(workspaceId: string, provider: ManagedSession['provider'], options: { id?: string; providerId?: string; version?: string } = {}) {
    if(options.providerId!==undefined) z.string().uuid().parse(options.providerId)
    const id = options.id ?? randomUUID()
    if (this.sessions.has(id)) throw new Error('Session id already used')
    const session: ManagedSession = { id, generation: 1, token: randomBytes(32).toString('hex'), workspaceId, provider, providerId: options.providerId ?? null, version: options.version ?? null, active: true, paused: false, bootstrapped: false }
    this.sessions.set(id, session); return session
  }
  get(id: string) { const session = this.sessions.get(id); if (!session) throw new Error('Unknown session'); return session }
  list(workspaceId?: string) { return [...this.sessions.values()].filter(s => !workspaceId || s.workspaceId === workspaceId).map(({ token: _, bootstrapPrompt: _prompt, ...s }) => ({ ...s })) }
  credentials(id: string): Credentials { const s = this.get(id); return { pipe: this.pipe, sessionId: s.id, generation: s.generation, token: s.token } }
  environment(id: string) { const c = this.credentials(id); return { STCORE_PIPE: c.pipe, STCORE_SESSION: c.sessionId, STCORE_GENERATION: String(c.generation), STCORE_TOKEN: c.token } }
  authenticate(auth: unknown) {
    if (!auth || typeof auth !== 'object') throw new Error('Unauthorized')
    const a = auth as Partial<Credentials>, s = typeof a.sessionId === 'string' ? this.sessions.get(a.sessionId) : undefined
    if (!s || !s.active || a.generation !== s.generation || typeof a.token !== 'string' || !/^[0-9a-f]{64}$/.test(a.token) || !timingSafeEqual(Buffer.from(a.token, 'hex'), Buffer.from(s.token, 'hex'))) throw new Error('Unauthorized')
    return s
  }
  bind(id: string, providerId: string) {
    const s = this.get(id)
    if (s.providerChanged || !/^[0-9a-f-]{36}$/i.test(providerId) || !s.active || (s.providerId && s.providerId !== providerId) || [...this.sessions.values()].some(other => other.id !== id && other.active && other.providerId === providerId)) {s.bootstrapped=false;s.providerChanged=true;s.deliveryReason='provider_session_changed';throw new Error('Provider session mismatch')}
    s.providerId = providerId; s.providerConfirmed = true; return s
  }
  revoke(id: string) { const s = this.get(id); if(!s.active)return; s.active = false; s.token = randomBytes(32).toString('hex'); s.generation++; if(s.shellId){s.invocationState='ended'; if(this.invocations.get(s.shellId)===id)this.invocations.delete(s.shellId)}; for(const listener of this.revoked)listener(id); const child=this.activeInvocation(id); if(child)this.revoke(child.id) }
  close() { for (const s of this.sessions.values()) if (s.active) this.revoke(s.id) }
}
