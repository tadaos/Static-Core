import { z } from 'zod'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Credentials } from '../cli/client'
import { transportEnvironment } from './transport'
import { agentIdentity } from './identity'
import type { StartupLifecycle, RawReservation } from './startup-launch'
import type { ShellPrompt, PrefillTicket } from './terminals'
import { associate, validCwd, type Association } from './resume/identity'
import type { DiscoveryResult, DiscoveryScope } from './resume/discovery'
import { discoverSessionFile } from './resume/session-files'
import { HookDiagnostics, type HookRejection } from '../../packages/protocol/hook-diagnostics'
// provider 'engine' with engineNode: an agent card of the engine (contrato 6.7, Servidor MCP stcore), no PTY; its card
// is the layout node engineNode, and it is never in list() (no live count, no delivery pump, no component agent).
export type ManagedSession = { id: string; generation: number; token: string; workspaceId: string; provider: 'claude'|'codex'|'pwsh'|'engine'; engineNode?: string; providerId: string|null; providerConfirmed?: boolean; version: string|null; active: boolean; paused: boolean; role?: {name:string;hash:string;source:string;path:string}; deliveryReason?: string|null; providerChanged?:boolean; shellId?:string; invocationState?:'reserved'|'running'|'ended'; cwd?:string; workRoot?:string; rawPreset?: 'claude'|'codex'|'opencode'|'antigravity'; launchBaseline?: {promptRevision:number;promptSeq:number} }
export class SessionRegistry {
  private discovered = new Set<string>()
  private launchedAt = new Map<string, number>()
  private discovery = new Map<string, AbortController>()
  invocationPrepared(id: string) { this.launchedAt.set(id, Date.now()) }
  private watchConversation(agent: ManagedSession) {
    if (this.discovery.has(agent.id) || !agent.cwd || !['claude', 'codex'].includes(agent.provider) || agent.providerConfirmed || !this.invocationEligible(agent.id)) return
    const controller = new AbortController(), generation = agent.generation
    this.discovery.set(agent.id, controller)
    let timer: ReturnType<typeof setTimeout> | undefined
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    const poll = async () => {
      try {
        const found = await discoverSessionFile(agent.provider as 'claude' | 'codex', agent.cwd!, this.launchedAt.get(agent.id) ?? Date.now(), { signal: controller.signal })
        if (controller.signal.aborted || !agent.active || agent.generation !== generation || !this.invocationEligible(agent.id) || agent.providerConfirmed) return
        if (found && ![...this.sessions.values()].some(other => other.id !== agent.id && other.active && other.providerId === found.providerId)) {
          agent.providerId = found.providerId
          this.discovered.add(agent.id)
          this.rememberAssociation(agent)
          return
        }
      } catch { if (controller.signal.aborted) return }
      if (!controller.signal.aborted && agent.active && agent.generation === generation && !agent.providerConfirmed) {
        timer = setTimeout(() => { void poll() }, 1000); timer.unref()
      }
    }
    void poll()
  }
  private hookStates = new Map<string, HookDiagnostics>()
  private hookState(id: string): HookDiagnostics {
    this.get(id)
    let state = this.hookStates.get(id)
    if (!state) {
      state = { configuration: { source: 'unknown', files: [] }, sessionStart: 'never', rejection: null, lastPipeAt: null, lastHookAt: null, lastAuthFailureAt: null, lastAuthFailureCode: null, authFailures: 0 }
      this.hookStates.set(id, state)
    }
    return state
  }
  hookDiagnostics(id: string): HookDiagnostics { return HookDiagnostics.parse(this.hookState(id)) }
  hookConfiguration(id: string, configuration: HookDiagnostics['configuration']): void { this.hookState(id).configuration = HookDiagnostics.shape.configuration.parse(configuration) }
  pipeConnected(id: string): void { this.hookState(id).lastPipeAt = Date.now() }
  hookAuthFailed(auth: unknown): void {
    if (!auth || typeof auth !== 'object') return
    const claim = auth as { sessionId?: unknown; generation?: unknown }
    const session = typeof claim.sessionId === 'string' ? this.sessions.get(claim.sessionId) : undefined
    // An untrusted claim may update only its diagnostic counter; never identity or eligibility.
    if (!session?.active || claim.generation !== session.generation) return
    const state = this.hookState(session.id)
    state.authFailures++; state.lastAuthFailureAt = Date.now(); state.lastAuthFailureCode = 'auth'
  }
  hookReceived(id: string, sessionStart: boolean): void {
    const state = this.hookState(id)
    state.lastHookAt = Date.now()
    if (sessionStart && state.sessionStart !== 'accepted') { state.sessionStart = 'received'; state.rejection = null }
  }
  hookResult(id: string, sessionStart: boolean, rejection: HookRejection | null): void {
    const state = this.hookState(id)
    // Preserve acceptance but retain the code of a rejected later attempt for diagnosis.
    if (sessionStart && state.sessionStart !== 'accepted') state.sessionStart = rejection ? 'rejected' : 'accepted'
    if (rejection || sessionStart) state.rejection = rejection
  }
  private associations = new Map<string, Association>()
  private associationOwners = new Map<string, string>()
  private rawNodes = new Map<string, string>()
  private associationListeners = new Set<(cardId: string, association: Association) => void>()
  onAssociation(listener: (cardId: string, association: Association) => void) {
    this.associationListeners.add(listener)
    return () => { this.associationListeners.delete(listener) }
  }
  private publishAssociation(cardId: string, association: Association): void {
    const previous = this.associations.get(cardId)
    this.associations.set(cardId, association)
    if (JSON.stringify(previous) === JSON.stringify(association)) return
    for (const listener of this.associationListeners) {
      const copy = association.state === 'confirmed' ? { ...association, agent: { ...association.agent } } : { ...association }
      listener(cardId, copy)
    }
  }
  associationForCard(cardId: string): Association {
    const card = this.card(cardId)
    const last = card.provider === 'pwsh' ? this.lastInvocations.get(cardId) : cardId
    const agent = last ? this.get(last) : undefined
    if (!this.associations.has(cardId) && agent?.providerConfirmed && !agent.providerChanged && agent.providerId && agent.cwd && (!agent.active || !agent.shellId || agent.invocationState === 'running')) {
      this.rememberAssociation(agent)
    }
    const association = this.associations.get(cardId)
    const current = this.agentForCard(cardId)
    if (association?.state === 'confirmed' && current && current.invocationState !== 'reserved' && (this.associationOwners.get(cardId) !== current.id || !current.cwd)) return { state: 'unchanged' }
    return association?.state === 'confirmed' ? { state: 'confirmed', agent: { ...association.agent } } : association ? { ...association } : { state: 'unchanged' }
  }
  invalidateAssociation(cardId: string): void {
    this.card(cardId)
    this.publishAssociation(cardId, { state: 'invalidated', reason: 'revoked' })
  }
  private rememberAssociation(agent: ManagedSession): void {
    const cardId = agent.shellId ?? agent.id
    const result = associate({ provider: agent.rawPreset ?? agent.provider, providerId: agent.providerId, cwd: agent.cwd, authenticatedRoot: (agent.providerConfirmed === true || this.discovered.has(agent.id)) && !agent.providerChanged, current: true })
    if (result.state !== 'unchanged') {
      this.associationOwners.set(cardId, agent.id)
      this.publishAssociation(cardId, result)
    }
  }
  private launchingAssociation(cardId: string, provider: string): void {
    const prior = this.associations.get(cardId)
    const result = associate({ previous: prior?.state === 'confirmed' ? prior.agent : undefined, provider, authenticatedRoot: false, current: true, launched: true })
    if (result.state !== 'unchanged') this.publishAssociation(cardId, result)
  }
  setExecutionCwd(agentId: string, generation: number, cwd: string): void {
    const agent = this.get(agentId)
    if (!agent.active || agent.generation !== generation || (agent.cwd && agent.cwd !== cwd) || !validCwd(cwd)) throw new Error('execution_changed')
    agent.cwd = cwd
    this.watchConversation(agent)
  }
  confirmDiscovered(scope: DiscoveryScope, result: DiscoveryResult): boolean {
    if (!scope.agentId) return false
    const agent = this.get(scope.agentId)
    if (!agent.rawPreset || scope.provider !== agent.rawPreset || scope.workspaceId !== agent.workspaceId || scope.cardId !== agent.shellId || scope.nodeId !== this.rawNodes.get(agent.id) || scope.cwd !== agent.cwd || !agent.active || agent.generation !== scope.generation || agent.invocationState !== 'running' || !agent.shellId || this.activeInvocation(agent.shellId) !== agent || !this.get(agent.shellId).active || result.kind !== 'confirmed' || !result.evidenceKey) return false
    const association = associate({ provider: agent.rawPreset, providerId: result.providerId, cwd: agent.cwd, authenticatedRoot: true, current: true })
    if (association.state !== 'confirmed') return false
    agent.providerId = result.providerId
    agent.providerConfirmed = true
    this.lastInvocations.set(agent.shellId, agent.id)
    this.associationOwners.set(agent.shellId, agent.id)
    this.publishAssociation(agent.shellId, association)
    return true
  }
  // D32: the id a typed Codex printed when it exited (resume/harvest.ts), read before its end is recorded. A conversation
  // confirmed by a hook, or already held by another live agent, is never replaced.
  harvested(id: string, providerId: string): boolean {
    const s = this.get(id)
    if (!s.active || !s.shellId || s.provider !== 'codex' || s.providerConfirmed || s.providerChanged || !s.cwd || !z.string().uuid().safeParse(providerId).success || [...this.sessions.values()].some(other => other.id !== id && other.active && other.providerId === providerId)) return false
    s.providerId = providerId
    this.discovered.add(id)
    this.discovery.get(id)?.abort()
    this.lastInvocations.set(s.shellId, id)
    this.rememberAssociation(s)
    return true
  }
  // The agents typed in a card that are running now, by provider (the shutdown asks them to exit first).
  runningAgents(provider: ManagedSession['provider']) { return [...this.sessions.values()].filter(s => s.active && s.shellId && s.invocationState === 'running' && s.provider === provider) }
  private lastInvocations = new Map<string, string>()
  // A card is a shell or a direct legacy agent; an invocation only belongs to its shell's card.
  private card(cardId:string) { const card=this.get(cardId); if(card.shellId)throw new Error('Session is not a card'); return card }
  agentForCard(cardId:string) { const card=this.card(cardId); return card.active ? (card.provider==='pwsh'?this.activeInvocation(cardId):card) : undefined }
  requireAgent(cardId:string, expectedAgentId:string): ManagedSession { const agent=this.agentForCard(cardId); if(!agent || (agent.provider==='pwsh' && !agent.rawPreset) || agent.id!==expectedAgentId)throw new Error('agent_changed'); return agent }
  invocationStarted(id:string) {
    const agent = this.get(id)
    if (!agent.active || !agent.shellId || this.activeInvocation(agent.shellId) !== agent) throw new Error('agent_changed')
    agent.invocationState = 'running'
    this.launchingAssociation(agent.shellId, agent.rawPreset ?? agent.provider)
    this.lastInvocations.set(agent.shellId, id)
    if (agent.providerConfirmed) this.rememberAssociation(agent)
    this.watchConversation(agent)
  }
  lastAgent(cardId:string) {
    const card=this.card(cardId), lastId=card.provider==='pwsh'?this.lastInvocations.get(cardId):cardId
    const agent=lastId?this.get(lastId):undefined
    return agent && agent.provider!=='pwsh'?{invocationId:agent.id,provider:agent.provider,providerId:agent.providerConfirmed || this.discovered.has(agent.id)?agent.providerId:null}:undefined
  }
  private invocations = new Map<string, string>()
  private revoked = new Set<(id:string)=>void>()
  onRevoke(listener:(id:string)=>void) { this.revoked.add(listener); return () => { this.revoked.delete(listener) } }
  activeInvocation(shellId:string) { const id=this.invocations.get(shellId); const s=id?this.sessions.get(id):undefined; return s?.active?s:undefined }
  shellFor(id:string) { const s=this.get(id); return s.shellId?this.get(s.shellId):undefined }
  invocationEligible(id:string) { const s=this.get(id); return s.active && (!s.shellId || (s.invocationState==='running' && this.activeInvocation(s.shellId)===s && this.get(s.shellId).active)) }
  // Raw launches carry no hook credentials; only validated discovery can remember a conversation.
  startupLifecycle(targetExited: (id:string) => unknown, baseline:(shellId:string,ticket:PrefillTicket)=>{promptRevision:number;promptSeq:number}): StartupLifecycle {
    const reservations = new Map<string, {reservation:RawReservation;agent:ManagedSession;shellGeneration:number}>()
    const finish = (launchId:string) => {
      const entry = reservations.get(launchId)
      if (!entry) return
      reservations.delete(launchId)
      this.rawNodes.delete(entry.agent.id)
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
        const identity = agentIdentity(card.command ?? (card.preset === 'antigravity' ? 'agy' : card.preset))
        if (!identity.preset) throw new Error('raw_preset_unsupported')
        const shell = this.get(card.sessionId)
        if (!shell.active || shell.provider !== 'pwsh' || shell.workspaceId !== card.workspaceId || shell.generation !== ticket.generation) throw new Error('shell_ending')
        if (this.activeInvocation(shell.id)) throw new Error('invocation_active')
        const launch = baseline(shell.id, ticket)
        if (launch.promptRevision !== ticket.promptRevision || launch.promptSeq > ticket.seq) throw new Error('shell_prompt_changed')
        const agent = this.create(shell.workspaceId, identity.preset === 'claude' || identity.preset === 'codex' ? identity.preset : 'pwsh')
        agent.token = ''
        agent.shellId = shell.id
        agent.rawPreset = identity.preset
        agent.invocationState = 'reserved'
        agent.launchBaseline = { ...launch }
        this.launchingAssociation(shell.id, identity.preset)
        this.invocations.set(shell.id, agent.id)
        this.rawNodes.set(agent.id, card.nodeId)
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
    const session: ManagedSession = { id, generation: 1, token: randomBytes(32).toString('hex'), workspaceId, provider, providerId: options.providerId ?? null, version: options.version ?? null, active: true, paused: false }
    this.sessions.set(id, session); this.launchedAt.set(id, Date.now()); return session
  }
  get(id: string) { const session = this.sessions.get(id); if (!session) throw new Error('Unknown session'); return session }
  list(workspaceId?: string) { return [...this.sessions.values()].filter(s => !s.engineNode && (!workspaceId || s.workspaceId === workspaceId)).map(({ token: _, ...s }) => ({ ...s })) }
  // An agent card's session (engine-access.ts): its id and token come from main's derivation, so the same card keeps
  // the same credential. A card that comes back after a revoke is the same card again: active, its token, generation 1.
  engineCard(workspaceId: string, nodeId: string, id: string, token: string) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid token')
    const existing = this.sessions.get(id)
    if (existing && (existing.engineNode !== nodeId || existing.workspaceId !== workspaceId)) throw new Error('Session id already used')
    if (existing) {
      if (!existing.active) Object.assign(existing, { active: true, token, generation: 1, paused: false })
      return existing
    }
    const session: ManagedSession = { id, generation: 1, token, workspaceId, provider: 'engine', engineNode: nodeId, providerId: null, version: null, active: true, paused: false }
    this.sessions.set(id, session); return session
  }
  // The active session of an agent card, by its node: a Terminal's request to that card is addressed to it.
  engineSession(workspaceId: string, nodeId: string) {
    for (const session of this.sessions.values()) if (session.engineNode === nodeId && session.workspaceId === workspaceId && session.active) return session
  }
  credentials(id: string): Credentials { const s = this.get(id); return { pipe: this.pipe, sessionId: s.id, generation: s.generation, token: s.token } }
  environment(id: string) { return transportEnvironment({ pipe: this.pipe, cliDirectory: '' }, this.credentials(id)) }
  authenticate(auth: unknown) {
    if (!auth || typeof auth !== 'object') throw new Error('Unauthorized')
    const a = auth as Partial<Credentials>, s = typeof a.sessionId === 'string' ? this.sessions.get(a.sessionId) : undefined
    if (!s || !s.active || a.generation !== s.generation || typeof a.token !== 'string' || !/^[0-9a-f]{64}$/.test(a.token) || !timingSafeEqual(Buffer.from(a.token, 'hex'), Buffer.from(s.token, 'hex'))) throw new Error('Unauthorized')
    return s
  }
  bind(id: string, providerId: string) {
    const s = this.get(id)
    if (s.providerChanged || !z.string().uuid().safeParse(providerId).success || !s.active || (s.shellId && this.activeInvocation(s.shellId) !== s) || (s.providerId && s.providerId !== providerId && !this.discovered.has(id)) || [...this.sessions.values()].some(other => other.id !== id && other.active && other.providerId === providerId)) {
      if (s.deliveryReason !== 'provider_session_changed') console.log(`[delivery] ${s.id} deliveryReason ${s.deliveryReason ?? 'null'} -> provider_session_changed`)
      s.providerChanged=true;s.deliveryReason='provider_session_changed';throw new Error('Provider session mismatch')
    }
    s.providerId = providerId
    s.providerConfirmed = true
    this.discovered.delete(id)
    this.discovery.get(id)?.abort()
    if (!s.shellId || s.invocationState === 'running') this.rememberAssociation(s)
    return s
  }
  revoke(id: string) { const s = this.get(id); if(!s.active)return; this.discovery.get(id)?.abort(); this.discovery.delete(id); s.active = false; s.token = randomBytes(32).toString('hex'); s.generation++; if(s.shellId){s.invocationState='ended'; if(this.invocations.get(s.shellId)===id)this.invocations.delete(s.shellId)}; for(const listener of this.revoked)listener(id); const child=this.activeInvocation(id); if(child)this.revoke(child.id) }
  close() { for (const s of this.sessions.values()) if (s.active) this.revoke(s.id) }
}
