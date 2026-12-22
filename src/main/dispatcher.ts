import { z } from 'zod'
import { digest, renderEnvelope, type Request, type Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
import { DeliveryBinding, QueueStateInput, ResolveDelivery, awaitingUserChoice } from '../../packages/protocol/delivery'
import { deliveryQueueState } from './agent-queue'
import { DeliveryHost, deliveryScreen, type HostDependencies, type LaunchBaseline } from './delivery/host'
import { createClaudeAdapter } from './delivery/claude'
import { createCodexAdapter } from './delivery/codex'
import type { DeliveryAdapter } from './delivery/adapter'
import type { CaptureEntry } from './delivery/attempt-capture'
import { readJson, sameBinding } from './delivery/records'
import type { Inspection, PrefillResult, PrefillTicket, SubmitResult } from './terminals'
import type { AutoResumeReadyResult, AutoResumeReadinessReason } from '../../packages/protocol/auto-resume'
import type { HookDiagnostics, HookRejection } from '../../packages/protocol/hook-diagnostics'
import { PortalCommandInput } from '../../packages/protocol/portal'
import type { PortalBroker } from './portal/broker'
import type { PortalLifecycle } from './portal/lifecycle'
import { publicPortalUrl } from './portal/navigation'
import type { ComponentReads } from './components/agent-reads'
import type { UnloadedCards } from './unloaded-cards'
import type { FileAgentReads } from './files/agent-reads'
import { fileCliError, type FileAskAgentInput } from '../../packages/protocol/file'
import { performance } from 'node:perf_hooks'
import { RAW_INPUT_MAX, decodeRawKeys } from './raw-keys'
import { ENGINE_METHODS } from './engine-access'
import { EngineChildren } from './engine-children'
import { EngineRefusal, agentState, engineFrame, engineOrigin, engineSummary, type EngineLink } from './engine-client'
import type { TaskRecord } from 'staticrelay/protocol'
export type TuiDelivery = {
  terminal: HostDependencies
  deliveryLaunchBaseline(agentId:string): LaunchBaseline | undefined
  // A preset with delivery:none, or an unknown preset, returns undefined.
  preset(agent:ManagedSession): {delivery:'tui'|'none';detector:string|null;hooks:boolean} | undefined
  adapters?: Partial<Record<string,DeliveryAdapter>>
  // A plain shell as a target (5.35): the request's text is pre-typed at its idle prompt and entered, and its screen
  // once the prompt is back is the reply. Without this, a shell with no agent refuses requests.
  shell?: ShellDelivery
  // stcore ask --raw (plano-migracao R): the card PTY's synchronous guard state and the write (agentTerminal: an
  // invocation's keys go to its shell's PTY). Without this, raw is refused.
  raw?: { guard(ptyId: string): { exited: boolean; generation: number; prefilling: boolean; lastTypedAt: number | null } | undefined; write(id: string, data: string): void; now?(): number }
}
// R.4: human typing in the card this recently hands it to the human; raw writes nothing.
export const RAW_HUMAN_QUIET_MS = 2000
// R.6: the target's screen is read this long after the write.
export const RAW_SCREEN_DELAY_MS = 500
// The caller's card is its Terminal (an invocation's shell); only a preset name and a card name come from the caller.
export type TerminalCreateService = (caller: { workspaceId: string; cardSession: string }, input: { preset: string; name?: string }) => Promise<unknown>
export type RawIntervention ={ origin: string; target: string; bytes: number; at: number }
export type ShellDelivery = {
  prefill(id: string, text: string, options?: { timeout?: number; quiet?: number }): Promise<PrefillResult>
  submit(id: string, text: string, ticket: PrefillTicket, beforeEnter: () => void): SubmitResult
  inspect(id: string): Promise<Pick<Inspection, 'lines' | 'promptRevision' | 'exited' | 'generation'>>
}
// What a shell may run as one command line: one line, no control characters, at most 512 characters (prefill's rule).
export const shellCommandOk = (text: string) => /^[^\p{Cc}\p{Cf}]{1,512}$/u.test(text)
// engineAgent: the name in the engine of the agent of the conversation an agent card shows (contrato 6.10).
export type WorkspaceName = { nodeId: string; title: string; type: 'terminal'|'note'|'portal'|'file'|'agent'; sessionId?: string; engineAgent?: string }
// Why an active agent that is not eligible gets nothing: its typed invocation has not started, or it left its shell.
const notRunning = (agent: ManagedSession) => agent.shellId && agent.invocationState !== 'running' ? 'awaiting_invocation_start' : 'target_exited'
// D61: an agent with no shell prompt to compare (none was taken at its launch) is delivered without that guard; its
// invocation's own end still stops delivery (invocationEligible).
const NO_BASELINE: LaunchBaseline = { promptRevision: 0, promptSeq: 0 }
const HookSchema = z.object({ event: z.enum(['SessionStart','UserPromptSubmit','Stop']), payload: z.record(z.string(), z.unknown()) })
export class Dispatcher {
  private setDeliveryReason(session: ManagedSession, reason: string | null) {
    const changed = session.deliveryReason !== reason
    if (changed) console.log(`[delivery] ${session.id} deliveryReason ${session.deliveryReason ?? 'null'} -> ${reason ?? 'null'}`)
    session.deliveryReason = reason
    return changed
  }
  private async captureNotReady(session: ManagedSession, requestId: string, preset: string, reason: string) {
    const terminal = this.tui?.terminal
    if (!terminal?.capture) return
    try {
      const raw = await terminal.inspect(session.id, { styled: [] })
      const entry: CaptureEntry = { requestId, preset, reason, envelope: '', terminalId: session.shellId ?? session.id,
        screen: deliveryScreen(raw, terminal.now?.() ?? Date.now(), null) }
      terminal.capture(entry)
    } catch { /* Diagnostics must never change delivery or cause a retry. */ }
  }
  private busy = new Set<string>()
  // A shell delivery attempt in course (pumpShell, from prepare until it is entered or ends): raw refuses meanwhile.
  private shellAttempts = new Set<string>()
  // R.5: raw keys written while a confirmed request to that target was in flight, by request id (shown in status).
  private interventions = new Map<string, RawIntervention[]>()
  private replyWaiting = new Map<string, 'user_permission' | 'user_choice'>()
  private timer?: ReturnType<typeof setInterval>
  private abort = new AbortController()
  private tasks = new Set<Promise<void>>()
  private host?: DeliveryHost
  private tui?: TuiDelivery
  private portal?: { broker: PortalBroker; lifecycle: PortalLifecycle }
  usePortal(service: { broker: PortalBroker; lifecycle: PortalLifecycle }): void {
    if (this.portal) throw new Error('portal_already_started')
    this.portal = service
  }
  // v1.2 §13: what connected components expose (stcore component list|read); wired once the components start.
  private components?: ComponentReads
  useComponents(reads: ComponentReads): void {
    if (this.components) throw new Error('components_already_started')
    this.components = reads
  }
  // F1: the cards whose page is unloaded; a connected agent that uses one loads it again.
  private unloaded?: UnloadedCards
  useUnloaded(cards: UnloadedCards): void { this.unloaded = cards }
  private files?: FileAgentReads
  useFiles(reads: FileAgentReads): void {
    this.files = reads
  }
  // plano-migracao T: `stcore terminal create` (main's terminal-create); wired once the renderer's IPC exists.
  private terminalCreate?: TerminalCreateService
  useTerminalCreate(create: TerminalCreateService): void {
    if (this.terminalCreate) throw new Error('terminal_create_already_started')
    this.terminalCreate = create
  }
  // Contrato 6.7, Terminais e cards de agente: main's client of the agent engine; wired with the engine.
  private engine?: EngineLink
  private engineStarting = new Set<string>()
  private engineChildren = new EngineChildren()
  // nodeTitle: any card's title in the saved layout (names leaves components out), for the origin line of the text.
  private nodeTitle?: (workspaceId: string, nodeId: string) => string | undefined
  useEngine(link: EngineLink, nodeTitle?: (workspaceId: string, nodeId: string) => string | undefined): void { this.engine = link; this.nodeTitle = nodeTitle; link.onAgents = () => this.engineChildren.guard(link) }
  private componentActor(session: ManagedSession) { return { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation } }
  constructor(readonly registry: SessionRegistry, readonly requests: Requests, private services?: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>, private names?: (workspaceId: string) => WorkspaceName[], tui?:TuiDelivery) {
    if (tui) this.useTuiDelivery(tui)
    registry.onRevoke(id => {
      this.host?.forget(id)
      // An ask to an agent card is an engine task: the task settles it (engineSettled), not the card's credential.
      let engineCard = false
      try { engineCard = !!this.registry.get(id).engineConversation } catch { /* Unknown session: nothing of the engine. */ }
      if (engineCard) return
      for (const row of this.requests.pendingTarget(id)) this.requests.stopScreenReply(row.id, 'target_exited')
    })
  }
  useTuiDelivery(deps:TuiDelivery): void {
    if (this.tasks.size || this.host) throw new Error('delivery_already_started')
    this.tui = deps
    const builtins: Record<string, DeliveryAdapter> = { claude: createClaudeAdapter(), codex: createCodexAdapter() }
    this.host = new DeliveryHost({ ...deps.terminal, resolveResume: binding => {
      try {
        const agent = this.registry.get(binding.agentId)
        const current = this.binding(agent.id)
        if (!agent.active || !current || !sameBinding(current, binding)) return undefined
        if (agent.shellId && (!this.registry.get(agent.shellId).active || this.registry.activeInvocation(agent.shellId) !== agent)) return undefined
        const launch = agent.launchBaseline ?? deps.deliveryLaunchBaseline(agent.id)
        const preset = deps.preset(agent)
        const adapter = preset?.detector ? deps.adapters?.[preset.detector] ?? builtins[preset.detector] ?? null : null
        return { binding: current, adapter, launch: launch ?? NO_BASELINE, shellPromptGuard: !!launch && (!!agent.shellId || agent.provider === 'pwsh'), state:agent.invocationState === 'reserved' ? 'not_started' : undefined }
      } catch {
        return undefined
      }
    } })
  }
  observeResumeReady(binding: DeliveryBinding, signal: AbortSignal, onReadiness?: (reason: AutoResumeReadinessReason | null) => void): Promise<AutoResumeReadyResult> {
    if (!this.host) return Promise.resolve({ ready: false, reason: 'detector_unavailable', detailCode: 'adapter_absent' })
    return this.host.observeResumeReady(binding, AbortSignal.any([signal, this.abort.signal]), onReadiness)
  }
  deliveryStatus(agentId:string): {enabled:boolean;reason:string|null;hooks?:HookDiagnostics;awaitingChoice?:boolean} {
    const status = { ...this.deliveryEligibility(agentId), ...(this.awaitingChoice(agentId) ? { awaitingChoice: true } : {}) }
    const agent = this.registry.get(agentId)
    return agent.provider === 'pwsh' ? status : { ...status, hooks: this.registry.hookDiagnostics(agentId) }
  }
  // D52 (live test 7): the agent's last delivery attempt found a menu or choice only the user answers, and a request
  // still waits for it. The pump never answers it; the card and the senders tell the user.
  awaitingChoice(agentId:string): boolean {
    let agent
    try { agent = this.registry.get(agentId) } catch { return false }
    return agent.active && awaitingUserChoice(agent.deliveryReason) &&
      this.requests.pendingTarget(agentId).some(row => row.outcome === 'pending' && (row.delivery_phase ?? 'queued') === 'queued')
  }
  // A sender's queued request to such an agent says so (send, ask, status): tell the user, do not resend.
  private waitingRow<T extends Request>(input: T): T & { waiting?: 'user_permission' | 'user_choice' } {
    const raw = this.interventions.get(input.id)
    const row = raw ? { ...input, raw } : input
    if (row.outcome !== 'pending' || row.delivery_phase !== 'confirmed') this.replyWaiting.delete(row.id)
    const waiting = this.replyWaiting.get(row.id)
    if (waiting) return { ...row, waiting }
    return row.outcome === 'pending' && (row.delivery_phase ?? 'queued') === 'queued' && this.awaitingChoice(row.target) ? { ...row, waiting: 'user_choice' } : row
  }
  private deliveryEligibility(agentId:string): {enabled:boolean;reason:string|null} {
    const agent = this.registry.get(agentId)
    if (!agent.active) return {enabled:false,reason:'target_exited'}
    if (!this.host || !this.tui) return {enabled:false,reason:'delivery_host_required'}
    if (agent.paused) return {enabled:false,reason:'paused'}
    if (agent.providerChanged) return {enabled:false,reason:'provider_session_changed'}
    // D61: no hook is required; the running PTY and its settled screen are enough (host.ts).
    if (!this.registry.invocationEligible(agentId)) return {enabled:false,reason:notRunning(agent)}
    const preset = this.tui.preset(agent)
    if (preset?.delivery !== 'tui' || !preset.detector) return {enabled:false,reason:'delivery_disabled'}
    if (!this.tui.adapters?.[preset.detector] && !['claude','codex'].includes(preset.detector)) return {enabled:false,reason:'detector_unavailable'}
    const binding = this.binding(agentId)
    if (!binding) return {enabled:false,reason:'binding_unavailable'}
    return {enabled:true,reason:null}
  }
  private resolve(session: ManagedSession, value: string, type: WorkspaceName['type']): string {
    const nodes = this.names?.(session.workspaceId) ?? []
    const byId = nodes.filter(n => n.nodeId === value || n.sessionId === value)
    const matches = byId.length ? byId : nodes.filter(n => n.title === value)
    if (matches.length > 1) throw new Error('Ambiguous name; use an id')
    if (matches.length === 1) {
      const node = matches[0]
      // Between agent cards the engine's own relay is the way (contrato 6.7, Servidor MCP stcore). A Terminal reaches
      // one through the card's session (engine-access.ts), which exists while the renderer runs the card's agent.
      if (node.type === 'agent' && type !== 'note') {
        if (session.engineConversation) throw new Error(`"${node.title}" is an agent card: reach it with the ask, send or delegate tool of your relay server${node.engineAgent ? `, agent "${node.engineAgent}"` : ''}, not stcore`)
        const card = this.registry.engineSession(session.workspaceId, node.nodeId)
        if (!card) throw new Error(`"${node.title}" is an agent card that is not running now; ask the user to check it in staticCore`)
        return card.id
      }
      if (node.type !== type) throw new Error('Wrong target type')
      if (type === 'note') return node.nodeId
      if (!node.sessionId) throw new Error('Target unavailable')
      const peer = this.registry.get(node.sessionId)
      if (peer.workspaceId !== session.workspaceId) throw new Error('Target unavailable')
      return this.registry.activeInvocation(peer.id)?.id ?? peer.id
    }
    // Preserve direct session IDs even before a newly launched card is saved.
    if (type === 'terminal') {
      const peer = this.registry.list(session.workspaceId).find(s => s.id === value)
      if (peer) return this.registry.activeInvocation(peer.id)?.id ?? peer.id
    }
    if (!this.names && type === 'note') return z.string().uuid().parse(value)
    throw new Error('Unknown target in workspace')
  }
  // 5.62: the text the plan writes ends at its last character: the Enter goes apart, and a final line break left the
  // cursor on an empty row where the text's tail is never before it (paste_not_shown).
  private planned(session: ManagedSession, row: Request) { return renderEnvelope(row, this.cardName(session, row.origin)).replace(/[\r\n]+$/, '') }
  private cardName(session: ManagedSession, target: string) {
    // An agent card's session is named by its node (it is never in registry.list).
    let agentNode: string | undefined
    try { const engine = this.registry.get(target); if (engine.engineConversation) agentNode = engine.engineNode ?? 'sem card' } catch { /* A node id, or a session of an earlier run. */ }
    target = agentNode ?? this.registry.list(session.workspaceId).find(s=>s.id===target)?.shellId ?? target
    return this.names?.(session.workspaceId).find(n=>n.nodeId===target || n.sessionId===target)?.title ?? target
  }
  private missingAsk(session: ManagedSession, target: string) {
    return new Error(`${this.cardName(session,session.id)} não está conectado a ${this.cardName(session,target)}. Peça ao usuário para ligar os dois cards no canvas.`)
  }
  private binding(targetId:string): DeliveryBinding | undefined {
    const agent = this.registry.get(targetId)
    const cardId = agent.shellId ?? agent.id
    const node = this.names?.(agent.workspaceId).find(n => n.type === 'terminal' && n.sessionId === cardId)
    if (!node) return undefined
    const parsed = DeliveryBinding.safeParse({ workspaceId: agent.workspaceId, nodeId: node.nodeId, cardId, agentId: agent.id, generation: agent.generation })
    return parsed.success ? parsed.data : undefined
  }
  // v2 V5 (§6.4 §23): an approved component dispatch, by the normal message path: origin is the component's node (the
  // edge to the target card is checked by Requests.send and again at every delivery step), the requestId dedupes
  // (the same id and body return the same request). Only an active agent of that workspace is a target.
  componentDispatch(workspaceId: string, originNode: string, targetAgent: string, body: string, requestId: string) {
    // Contrato 6.7: an agent card linked to the component (its card session as targetAgent) gets it as an engine send.
    const card = this.engineSession(workspaceId, targetAgent)
    if (card) {
      if (!this.requests.connected(originNode, card.id)) throw new Error('component_not_connected')
      const row = this.requests.send(originNode, card.id, body, requestId)
      this.engineFromCard(row, card, 'component')
      return row.id
    }
    const target = this.registry.list(workspaceId).find(s => s.id === targetAgent)
    if (!target || !target.active || target.workspaceId !== workspaceId || (target.provider === 'pwsh' && !target.rawPreset)) throw new Error('component_not_connected')
    if (!this.requests.connected(originNode, targetAgent)) throw new Error('component_not_connected')
    const binding = this.binding(targetAgent)
    const row = binding ? this.requests.delivery.send(originNode, binding, body, requestId) : this.requests.send(originNode, targetAgent, body, requestId)
    void this.pump(targetAgent)
    return row.id
  }
  // Where that delivery is: confirmed (pasted and submitted), failed (never written) or still on its way / unknown.
  componentDispatchState(requestId: string): 'delivered' | 'not_sent' | 'pending' | 'uncertain' {
    const row = this.requests.get(requestId)
    if (row.delivery_phase === 'confirmed') return 'delivered'
    if (row.delivery_phase === 'failed' || row.outcome === 'failed') return 'not_sent'
    if (row.delivery_phase === 'unknown' || row.outcome === 'unknown') return 'uncertain'
    return 'pending'
  }
  fileDispatch(input: FileAskAgentInput, body: string): void {
    const { workspaceId, nodeId, target, requestId } = input
    // Contrato 6.7: an agent card linked to the File card gets the request as an engine task; the binding names its
    // node, so the File card follows the request (and the agent's file_comment_add with request_id answers it) as a
    // Terminal's.
    const card = this.engineSession(workspaceId, target.agentId)
    if (card) {
      if (card.engineNode !== target.nodeId || card.generation !== target.generation) throw new Error('file_agent_changed')
      if (!this.names?.(workspaceId).some(node => node.nodeId === nodeId && node.type === 'file') || !this.requests.connected(nodeId, card.id)) throw new Error('file_not_connected')
      const row = this.requests.delivery.send(nodeId, { workspaceId, nodeId: card.engineNode, cardId: card.id, agentId: card.id, generation: card.generation }, body, requestId)
      this.engineFromCard(row, card, 'file')
      return
    }
    const agent = this.registry.list(workspaceId).find(session => session.id === target.agentId)
    if (!agent || agent.providerChanged || (agent.provider === 'pwsh' && !agent.rawPreset) || !this.registry.invocationEligible(agent.id))
      throw new Error('file_agent_changed')
    const binding = this.binding(agent.id)
    if (!binding || binding.nodeId !== target.nodeId || binding.generation !== target.generation)
      throw new Error('file_agent_changed')
    if (!this.names?.(workspaceId).some(node => node.nodeId === nodeId && node.type === 'file') ||
        !this.requests.connected(nodeId, agent.id)) throw new Error('file_not_connected')
    this.requests.delivery.send(nodeId, binding, body, requestId)
    void this.pump(agent.id)
  }
  queueState(input:unknown) {
    const {workspaceId,nodeId}=QueueStateInput.parse(input)
    const node=this.names?.(workspaceId).find(n=>n.nodeId===nodeId && n.type==='terminal')
    if(!node)throw new Error('target_unavailable')
    const card=node.sessionId?this.registry.list(workspaceId).find(s=>s.id===node.sessionId):undefined
    const agent=card?this.registry.agentForCard(card.id):undefined
    const binding = agent ? this.binding(agent.id) : undefined
    // Backfill live v4 requests when first observed; bindings never move to a new execution.
    if (agent && binding) {
      for (const row of this.requests.list(agent.id).filter(r => r.target === agent.id && !r.target_binding)) {
        this.requests.delivery.bind(row.id, binding)
      }
    }
    const snapshot = deliveryQueueState(this.requests, workspaceId, nodeId, agent && (agent.provider !== 'pwsh' || agent.rawPreset) && binding ? { agent, binding } : undefined)
    if (snapshot.agent && agent) {
      snapshot.delivery = {...snapshot.delivery,...this.deliveryStatus(agent.id)}
    }
    return snapshot
  }
  resolveDelivery(input:unknown, authority:{actor:string;workspaceId:string;source:'cli'|'desktop'}) {
    const parsed=ResolveDelivery.parse(input)
    const result = this.requests.delivery.resolve(parsed,{...authority,currentTarget:()=>{
      if(parsed.action!=='resend')return undefined
      const nodes=this.names?.(authority.workspaceId)??[]
      const cardId=nodes.find(n=>n.nodeId===parsed.expectedTarget.nodeId && n.type==='terminal')?.sessionId
      if(!cardId)return undefined
      const card=this.registry.list(authority.workspaceId).find(s=>s.id===cardId)
      const agent=card?this.registry.agentForCard(card.id):undefined
      if(!agent || (agent.provider==='pwsh' && !agent.rawPreset))return undefined
      const originId=this.requests.get(parsed.requestId).origin
      const origin=this.registry.list(authority.workspaceId).find(s=>s.id===originId)
      if(!origin?.active && !nodes.some(n=>n.nodeId===originId && n.type==='file'))throw new Error('target_unavailable')
      return this.binding(agent.id)
    }})
    const targets = new Set([parsed.binding.agentId])
    if (parsed.action === 'resend') targets.add(parsed.expectedTarget.agentId)
    const cardId = this.names?.(authority.workspaceId).find(n => n.nodeId === parsed.binding.nodeId && n.type === 'terminal')?.sessionId
    const card = cardId ? this.registry.list(authority.workspaceId).find(s => s.id === cardId) : undefined
    const current = card ? this.registry.agentForCard(card.id) : undefined
    if (current) targets.add(current.id)
    for (const target of targets) {
      if (this.registry.list(authority.workspaceId).some(s => s.id === target && s.active)) void this.pump(target)
    }
    return result
  }
  // The agent cards linked to the caller's card, with the state of their agent in the engine: idle, working,
  // waiting (for the user), missing (not in the engine), stopped (the engine does not run: an ask or a send starts it).
  // id is the node, a target as good as the title. To an agent card, relay is the name its relay server knows the other by: the title alone (renamed at will) leads nowhere there.
  private async agentCards(session: ManagedSession) {
    const cards = (this.names?.(session.workspaceId) ?? []).filter(n => n.type === 'agent' && n.nodeId !== session.engineNode && this.requests.connected(session.id, n.nodeId))
    if (!cards.length) return []
    const engine = this.engine
    let timer: ReturnType<typeof setTimeout> | undefined
    const running = engine ? await Promise.race([engine.connect(false).catch(() => false), new Promise<false>(resolve => { timer = setTimeout(resolve, 3000, false) })]) : false
    clearTimeout(timer)
    return cards.map(n => {
      const record = running && n.engineAgent ? engine!.mirror.agents.get(n.engineAgent) : undefined, model = record?.model ?? record?.status?.model
      return { id: n.nodeId, nodeId: n.nodeId, title: n.title, type: 'agent', state: running ? agentState(engine!.mirror, n.engineAgent) : 'stopped',
        ...(record && !record.removed ? { engine: { adapter: record.adapter, ...(model ? { model } : {}) } } : {}), ...(session.engineConversation && n.engineAgent ? { relay: n.engineAgent } : {}) }
    })
  }
  private async listing(session: ManagedSession) {
    const nodes = this.names?.(session.workspaceId) ?? []
    const sessions = this.registry.list(session.workspaceId)
    const agentCards = await this.agentCards(session)
    // Only the cards connected to the caller's (5.34), plus itself: a connection is the whole permission. An agent card
    // of the engine sees itself, and the other agent cards with the name its relay server reaches them by.
    return [
      ...(session.engineConversation ? [{ id: session.id, self: true, title: this.cardName(session, session.id), type: 'agent', state: 'ready' }] : []),
      ...sessions.filter(s=>!s.shellId).flatMap(s => {
        const invocation = this.registry.activeInvocation(s.id), effective = invocation ?? s
        const self = effective.id===session.id || s.id===session.id
        if (!self && !this.requests.connected(session.id, s.id)) return []
        const agent = invocation ? { provider: invocation.rawPreset ?? invocation.provider, invocationId: invocation.id, state: this.registry.invocationEligible(invocation.id) ? 'active' : 'starting' } : null
        return [{ id: s.id, ...(self ? {self:true} : {}), ...(s.provider==='pwsh'?{ program:'pwsh', agent }:{}), title: nodes.find(n=>n.type==='terminal' && n.sessionId===s.id)?.title ?? s.id, type: 'terminal',
          state: !s.active?'exited':s.paused||effective.paused?'paused':this.registry.invocationEligible(effective.id)?'ready':'starting' }]
      }),
      ...agentCards,
      ...nodes.filter(n=>n.type==='portal').flatMap(n=>{
        if (this.unloaded?.has(n.nodeId)) return this.requests.connected(session.id,n.nodeId) ? [{id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'portal',state:'unloaded'}] : []
        try {
          const snapshot = this.portal?.lifecycle.snapshot({workspaceId:session.workspaceId,portalId:n.nodeId})
          if (!snapshot || snapshot.destroyed) return []
          const permitted = this.portal?.broker.permits({workspaceId:session.workspaceId,agentId:session.id,generation:session.generation,name:''},snapshot.binding) === true
          return permitted ? [{id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'portal',state:'available',binding:snapshot.binding}] : []
        } catch { return [] }
      }),
      ...nodes.filter(n=>n.type==='note' && this.requests.connected(session.id,n.nodeId)).map(n=>({id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'note',state:'available'})),
      // The same rule as component.list (decision 5): only for a live actor, only the nodes connected to it.
      ...(this.components?.summary(this.componentActor(session)) ?? [])
    ]
  }
  start() { if (!this.timer) { this.timer = setInterval(() => { for (const s of this.registry.list()) if (s.active) void this.pump(s.id) }, 500); this.timer.unref() } }
  async close() { this.abort.abort('shutdown'); this.portal?.broker.close(); clearInterval(this.timer); this.timer = undefined; await Promise.allSettled([...this.tasks]) }
  pause(id: string, paused: boolean) { this.registry.get(id).paused = paused; if (!paused) void this.pump(id) }
  pauseCard(cardId:string, expectedAgentId:string, paused:boolean) { this.pause(this.registry.requireAgent(cardId,expectedAgentId).id,paused) }
  pump(id: string): Promise<void> {
    const task=this.runPump(id)
    this.tasks.add(task)
    void task.then(()=>this.tasks.delete(task),()=>this.tasks.delete(task))
    return task
  }
  private async runPump(id: string) {
    if (this.abort.signal.aborted) return
    this.requests.expireScreenReplies()
    const s = this.registry.get(id)
    // An agent card of the engine has no screen to deliver to (contrato 6.7): it is only an origin here.
    if (s.engineConversation) return
    for (const row of this.requests.pendingTarget(id)) {
      if (row.delivery_phase !== 'confirmed' || row.outcome !== 'pending') continue
      if (!s.active || s.providerChanged || !this.registry.invocationEligible(id)) this.requests.stopScreenReply(row.id, 'target_exited')
      else if (!this.requests.connected(row.origin, id)) this.requests.stopScreenReply(row.id, 'edge_revoked')
    }
    if (this.busy.has(id)) return
    if (!s.active || s.paused) return
    if (s.provider === 'pwsh' && !s.rawPreset) {
      // A shell with no agent runs the request itself (5.35); with an agent, the agent's own pump handles it.
      if (this.tui?.shell && !s.shellId && !this.registry.activeInvocation(s.id)) await this.pumpShell(s)
      return
    }
    if (!this.registry.invocationEligible(id)) {
      this.setDeliveryReason(s, notRunning(s))
      return
    }
    const generation = s.generation
    const binding=this.binding(id)
    // Without the TUI delivery host (useTuiDelivery) nothing is written to any screen.
    if (!this.host || !this.tui) return
    // Unknown attempts remain warnings. They are never retried automatically.
    const all = this.requests.pendingTarget(id)
    const confirmed = all.find(r => r.outcome === 'pending' && r.delivery_phase === 'confirmed')
    if (confirmed && binding) {
      const launch = s.launchBaseline ?? this.tui.deliveryLaunchBaseline(id)
      const preset = this.tui.preset(s)
      if (!sameBinding(readJson<DeliveryBinding>(confirmed.target_binding), binding)) { this.requests.stopScreenReply(confirmed.id, 'target_exited'); return }
      if (!preset?.detector) return
      this.busy.add(id)
      try {
        const result = await this.host.observeReply({ requestId: confirmed.id, binding, launch: launch ?? NO_BASELINE, shellPromptGuard: !!launch && (!!s.shellId || s.provider === 'pwsh'), preset: preset.detector, signal: this.abort.signal,
          // D59: an observer recreated after the app restarted still finds the prompt's echo in the scrollback.
          envelope: this.planned(s, confirmed),
          waiting: reason => { if (reason) this.replyWaiting.set(confirmed.id, reason); else this.replyWaiting.delete(confirmed.id) },
          stopped: reason => this.requests.stopScreenReply(confirmed.id, reason),
          eligible: () => {
            if (!s.active || s.providerChanged || s.generation !== generation || !this.registry.invocationEligible(id) || !sameBinding(this.binding(id) ?? null, binding)) this.requests.stopScreenReply(confirmed.id, 'target_exited')
            else if (!this.requests.connected(confirmed.origin, id)) this.requests.stopScreenReply(confirmed.id, 'edge_revoked')
            return !s.paused && this.requests.get(confirmed.id).outcome === 'pending'
          }
        })
        if (result !== null) this.requests.screenReply(confirmed.id, result)
      } catch { /* Inspection failure is no proof of completion. Never retry a write. */ }
      finally {
        this.busy.delete(id)
        // A request that closed (replied, stopped, cancelled) leaves no stale waiting hint behind.
        try { if (this.requests.get(confirmed.id).outcome !== 'pending') this.replyWaiting.delete(confirmed.id) } catch { this.replyWaiting.delete(confirmed.id) }
      }
      return
    }
    // A cleared composer proves submission, not completion of the agent's turn.
    // Only unknown is a non-blocking warning; pending writes still serialize turns.
    if (all.some(r => r.outcome === 'pending' && (r.attempted_at != null || ['attempting', 'attempted', 'confirmed'].includes(r.delivery_phase ?? '') || r.delivery_state === 'submitted'))) return
    const row = all.filter(r => r.delivery_phase === 'queued' && r.outcome === 'pending').sort((a,b) => a.created_at-b.created_at)[0]
    if (!row) return
    this.busy.add(id)
    let attempted = false
    try {
      const preset = this.tui.preset(s)
      const adapter = preset?.delivery === 'tui' && preset.detector ?
        (this.tui.adapters?.[preset.detector] ?? (preset.detector === 'claude' ? createClaudeAdapter() : preset.detector === 'codex' ? createCodexAdapter() : undefined)) : undefined
      const launch = s.launchBaseline ?? this.tui.deliveryLaunchBaseline(id)
      if (!binding || !adapter) {
        if (s.deliveryReason == null) this.setDeliveryReason(s, !binding ? 'binding_unavailable' : 'detector_unavailable')
        return
      }
      if (!row.target_binding) this.requests.delivery.bind(row.id, binding)
      else if (!sameBinding(readJson<DeliveryBinding>(row.target_binding), binding)) {
        this.setDeliveryReason(s, 'binding_changed')
        return
      }
      const eligible = () => {
        if (!s.active || s.generation !== generation || !this.registry.invocationEligible(id) || s.providerChanged) return 'agent_changed'
        if (s.paused) return 'paused'
        if (!this.requests.connected(row.origin, id)) return 'permission_revoked'
        const live = this.binding(id)
        if (!live || live.cardId !== binding.cardId || live.nodeId !== binding.nodeId || live.workspaceId !== binding.workspaceId || live.generation !== binding.generation) return 'binding_changed'
        const current = this.requests.get(row.id)
        if (current.resolution || current.operator_resolved_at || !['pending','unknown'].includes(current.outcome)) return 'request_closed'
        return null
      }
      const result = await this.host.attempt(adapter, {
        binding,
        requestId: row.id,
        envelope: this.planned(s, row),
        signal: this.abort.signal,
        launch: launch ?? NO_BASELINE,
        hooks: preset!.hooks,
        shellPromptGuard: !!launch && (!!s.shellId || s.provider === 'pwsh'),
        eligible,
        isConfirmed: () => this.requests.get(row.id).delivery_phase === 'confirmed',
        prepare: () => { this.requests.delivery.transition(row.id, 'prepare') },
        written: () => {
          this.requests.delivery.transition(row.id, 'write')
          attempted = true
        },
        confirmed: evidence => {
          if (evidence.kind === 'screen') this.requests.delivery.transition(row.id, 'confirm')
          // Exact hooks have already been persisted by Requests.submit, below.
        },
        unknown: reason => { this.requests.uncertain(row.id, reason) }
      })
      if (!s.providerChanged) {
        const changed = this.setDeliveryReason(s, result.reason ?? null)
        if (changed && result.state === 'not_ready' && result.reason) await this.captureNotReady(s, row.id, adapter.preset, result.reason)
      }
      const current = this.requests.get(row.id)
      if (result.state === 'failed') this.requests.failDelivery(row.id, result.reason ?? 'delivery_failed')
      if (result.state === 'not_ready' && current.delivery_phase === 'attempting' && current.attempted_at === null) this.requests.delivery.transition(row.id, 'defer', result.reason)
    } catch { if (attempted) this.requests.uncertain(row.id, 'delivery_error') }
    finally { this.busy.delete(id) }
  }
  // The prompt revision each shell request was entered at: its reply is the screen once the shell marks a new prompt.
  private shellRuns = new Map<string, { promptRevision: number; generation: number }>()
  private async pumpShell(s: ManagedSession) {
    const shell = this.tui!.shell!, id = s.id, generation = s.generation
    const all = this.requests.pendingTarget(id)
    const confirmed = all.find(r => r.outcome === 'pending' && r.delivery_phase === 'confirmed')
    if (confirmed) {
      const run = this.shellRuns.get(confirmed.id)
      // Entered in another run of the app: nothing more can be read for it.
      if (!run) { this.requests.stopScreenReply(confirmed.id, 'target_exited'); return }
      this.busy.add(id)
      try {
        const screen = await shell.inspect(id)
        if (screen.exited || screen.generation !== run.generation) { this.requests.stopScreenReply(confirmed.id, 'target_exited'); this.shellRuns.delete(confirmed.id); return }
        if (screen.promptRevision === run.promptRevision) return
        const lines = [...screen.lines]
        while (lines.length && !lines.at(-1)!.trim()) lines.pop()
        this.requests.screenReply(confirmed.id, lines.map(line => line.trimEnd()).join('\n'))
        this.shellRuns.delete(confirmed.id)
      } catch { /* Inspection failure is no proof of completion. */ }
      finally { this.busy.delete(id) }
      return
    }
    if (all.some(r => r.outcome === 'pending' && (r.attempted_at != null || ['attempting', 'attempted', 'confirmed'].includes(r.delivery_phase ?? '')))) return
    const row = all.filter(r => r.delivery_phase === 'queued' && r.outcome === 'pending').sort((a, b) => a.created_at - b.created_at)[0]
    if (!row) return
    const binding = this.binding(id)
    if (!binding) { if (s.deliveryReason == null) this.setDeliveryReason(s, 'binding_unavailable'); return }
    if (!row.target_binding) this.requests.delivery.bind(row.id, binding)
    else if (!sameBinding(readJson<DeliveryBinding>(row.target_binding), binding)) { this.setDeliveryReason(s, 'binding_changed'); return }
    const command = renderEnvelope(row)
    if (!shellCommandOk(command)) { this.requests.failDelivery(row.id, 'shell_command_unsupported'); return }
    this.busy.add(id)
    this.shellAttempts.add(id)
    let attempted = false
    try {
      this.requests.delivery.transition(row.id, 'prepare')
      const eligible = () => s.active && s.generation === generation && !s.paused && this.requests.connected(row.origin, id) && this.requests.get(row.id).outcome === 'pending'
      if (!eligible()) { this.requests.delivery.transition(row.id, 'defer', 'not_eligible'); return }
      const prefilled = await shell.prefill(id, command, { timeout: 2000 })
      if (!prefilled.ok) {
        // busy/timeout: the shell is running something or the human is on the line; asked again on the next pump.
        this.requests.delivery.transition(row.id, 'defer', `shell_${prefilled.reason}`)
        this.setDeliveryReason(s, `shell_${prefilled.reason}`)
        return
      }
      const beforeEnter = () => {
        if (!eligible()) throw new Error('not_eligible')
        this.requests.delivery.transition(row.id, 'write'); attempted = true
      }
      let result = shell.submit(id, command, prefilled.ticket, beforeEnter)
      for (const deadline = Date.now() + 3000; result.submitted === false && result.reason === 'changed' && Date.now() < deadline;) {
        await new Promise(resolve => setTimeout(resolve, 50))
        result = shell.submit(id, command, prefilled.ticket, beforeEnter)
      }
      if (result.submitted === true) {
        this.shellRuns.set(row.id, { promptRevision: prefilled.ticket.promptRevision, generation })
        this.requests.delivery.transition(row.id, 'confirm', 'shell_entered')
        this.setDeliveryReason(s, null)
      } else if (result.submitted === 'unknown') this.requests.uncertain(row.id, 'shell_enter_unknown')
      else {
        // The text may be sitting at the prompt without Enter: never retried by itself.
        if (!attempted) this.requests.delivery.transition(row.id, 'write')
        this.requests.uncertain(row.id, `shell_${result.reason}`)
        this.setDeliveryReason(s, `shell_${result.reason}`)
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'delivery_error'
      if (attempted) this.requests.uncertain(row.id, reason)
      else try { this.requests.delivery.transition(row.id, 'defer', reason) } catch { /* already closed */ }
    } finally { this.busy.delete(id); this.shellAttempts.delete(id) }
  }
  // stcore ask <alvo> --raw (plano-migracao R): keys written to the target card's PTY, outside the request queue.
  // Authorized as check (the target's Terminal in the caller's workspace, connected to it, or itself) and alive.
  // Every guard and the write run in one synchronous stretch: nothing can start an attempt or type in between.
  private async raw(session: ManagedSession, input: unknown) {
    const p = z.object({ target: z.string().min(1).max(200), keys: z.string().max(RAW_INPUT_MAX * 4) }).parse(input)
    const keys = decodeRawKeys(p.keys)
    const raw = this.tui?.raw
    if (!raw) throw new Error('Raw keys unavailable')
    const target = this.resolve(session, p.target, 'terminal'), peer = this.registry.get(target)
    if (peer.workspaceId !== session.workspaceId) throw new Error('Target unavailable')
    if (peer.engineConversation) throw new Error('An agent card has no terminal to type keys into; use stcore send or ask')
    if (peer.id !== session.id && !this.requests.connected(session.id, target)) throw this.missingAsk(session, target)
    if (!peer.active) throw new Error('Target unavailable')
    // R.4: no await from the resolution above to the write below; the binding (target = the card's current
    // invocation, agentTerminal refuses a replaced one) and the PTY's generation are read in this same stretch.
    const cardId = peer.shellId ?? peer.id
    const pty = raw.guard(cardId)
    if (!pty || pty.exited) throw new Error('Target unavailable')
    if (pty.generation !== this.registry.get(cardId).generation) throw new Error('agent_changed')
    // Every session the card had that the registry still knows (earlier invocations included), and, by the stable
    // node of the binding, requests to invocations or PTYs it no longer knows.
    const ids = [...new Set([peer.id, cardId, ...this.registry.list(session.workspaceId).filter(s => s.id === cardId || s.shellId === cardId).map(s => s.id)])]
    const rows = ids.flatMap(id => this.requests.pendingTarget(id))
    const nodeId = this.names?.(session.workspaceId).find(n => n.type === 'terminal' && n.sessionId === cardId)?.nodeId
    const unresolved = (nodeId !== undefined && this.requests.unresolvedForNode(session.workspaceId, nodeId).length > 0) || rows.some(r => (r.outcome === 'unknown' && !r.resolution && !r.operator_resolved_at) ||
      (r.outcome === 'pending' && r.delivery_phase !== 'confirmed' && (r.attempted_at != null || ['attempting', 'attempted'].includes(r.delivery_phase ?? ''))))
    if (this.host?.attempting(cardId) || ids.some(id => this.shellAttempts.has(id)) || pty.prefilling || unresolved) throw new Error('delivery_in_flight: a delivery to the target is in course or unresolved; nothing was written')
    if (pty.lastTypedAt !== null && (raw.now?.() ?? performance.now()) - pty.lastTypedAt < RAW_HUMAN_QUIET_MS) throw new Error('human_control: the user typed in the target card in the last 2 s; nothing was written')
    raw.write(peer.id, keys)
    this.requests.linkActivity?.(session.id, peer.id)
    const bytes = Buffer.byteLength(keys), confirmed = rows.find(r => r.outcome === 'pending' && r.delivery_phase === 'confirmed')
    console.log(`[raw] origin=${session.id} target=${peer.id} bytes=${bytes}${confirmed ? ` requestId=${confirmed.id}` : ''}`)
    if (confirmed) this.interventions.set(confirmed.id, [...(this.interventions.get(confirmed.id) ?? []), { origin: session.id, target: peer.id, bytes, at: Date.now() }])
    await new Promise(resolve => setTimeout(resolve, RAW_SCREEN_DELAY_MS))
    const screen = this.services ? await this.services(session, 'check', { target }) : null
    return { written: bytes, ...(confirmed ? { requestId: confirmed.id } : {}), screen }
  }
  // Contrato 6.7, Terminais e cards de agente. A request to an agent card is a row like any other (origin, the card's
  // session as target, the edge checked on the way in), handed to the engine instead of typed: an ask is an engine
  // task (task.start) whose result is the reply, a send a message.send with mode auto. The engine is started for it
  // when it does not run, but its agent comes only from the renderer: not in the engine is an error for the sender.
  // A session is one conversation (contrato 6.10): its agent never changes, the card it is on may.
  private engineCard(target: ManagedSession) {
    if (!target.engineAgent) return undefined
    const node = this.names?.(target.workspaceId).find(n => n.type === 'agent' && n.nodeId === target.engineNode)
    return { title: node?.title ?? 'sem card', name: target.engineAgent }
  }
  // What a component reads as the sender's provider: a Terminal's preset, and for an agent card its adapter in the
  // engine (claude, codex) while the engine's mirror has it, else 'engine'.
  private senderProvider(session: ManagedSession): string {
    if (!session.engineConversation) return session.rawPreset ?? session.provider
    const name = this.engineCard(session)?.name
    const record = name && this.engine?.connected ? this.engine.mirror.agents.get(name) : undefined
    return record && !record.removed ? record.adapter : session.provider
  }
  private async engineSend(session: ManagedSession, target: ManagedSession, p: { body: string; requestId: string; askBack?: boolean }) {
    const ask = p.askBack === true, engine = this.engine, card = this.engineCard(target)
    if (!engine) throw new Error('Agent cards cannot be reached in this run of staticCore')
    if (!card?.name) throw new Error('Target unavailable')
    // A replay of the same request id (a retry after a lost answer) never hands it over twice.
    let row: Request | undefined
    try { row = this.requests.get(p.requestId) } catch { /* A new request. */ }
    // The same id with another origin, target or text is a conflict, as Requests.send says; checked here because the
    // early return below would otherwise answer the earlier request for a different body.
    if (row && (row.origin !== session.id || row.target !== target.id || row.body_hash !== digest(p.body))) throw new Error('Conflito de requestId')
    if (row && (row.delivery_state !== 'queued' || row.outcome !== 'pending' || this.engineStarting.has(row.id))) return this.engineRow(row)
    try { await engine.connect(true) } catch (error) { throw new Error(`The agent engine did not start: ${error instanceof Error ? error.message : error}`) }
    const agent = engine.mirror.agents.get(card.name)
    if (!agent || agent.removed) throw new Error(`"${card.title}" has no agent in the agent engine yet (its card has not started it); ask the user to check the card in staticCore`)
    // An ask to the card whose own ask to this Terminal waits: the ask resolves it, as between Terminals (ask back).
    const reverse = ask ? this.requests.pendingTarget(session.id).find(r => r.origin === target.id && r.outcome === 'pending' && r.delivery_phase === 'confirmed') : undefined
    try { row = this.requests.send(session.id, target.id, p.body, p.requestId, ask) }
    catch (error) { if (error instanceof Error && error.message === 'Cards não conectados') throw this.missingAsk(session, target.id); throw error }
    const askBack = reverse && this.requests.get(reverse.id).reason === 'ask_back' && this.requests.get(reverse.id).outcome === 'replied' ? reverse.id : undefined
    if (row.delivery_state !== 'queued' || row.outcome !== 'pending' || this.engineStarting.has(row.id)) return this.engineRow(row)
    const id = row.id
    const from = this.cardName(session, session.id)
    await this.engineHandOver(id, card.name, ask, engineFrame(ask ? 'ask' : 'send', from, p.body), engineOrigin(from))
    this.requests.linkActivity?.(session.id, target.id)
    return { ...this.engineRow(this.requests.get(id)), ...(askBack ? { askBack } : {}) }
  }
  // The engine part of a request row already queued for an agent card: an ask becomes a task (watched until it ends),
  // a send a message.send. Throws what the sender reads; the row says the same.
  private async engineHandOver(id: string, name: string, ask: boolean, text: string, origin: string) {
    const engine = this.engine!
    this.engineStarting.add(id)
    try {
      if (ask) {
        const { taskId } = await engine.command({ type: 'task.start', to: name, text, origin }) as { taskId: number }
        // Cancelled while it was being started: the task goes too.
        // A failed task.cancel then leaves the task running: said in main.log and in the request's reason.
        if (this.requests.engineStarted(id, `engine-task:${taskId}`).outcome === 'cancelled') void engine.command({ type: 'task.cancel', taskId }).catch(error => this.engineCancelFailed(id, taskId, error))
        else engine.watchTask(taskId, task => this.engineSettled(id, task))
      } else {
        const { delivery } = await engine.command({ type: 'message.send', to: name, text, mode: 'auto', origin }) as { delivery: 'started' | 'queued' | 'steered' }
        this.requests.engineDelivered(id, delivery)
      }
    } catch (error) {
      // A refusal of the engine is final; a connection that dropped may have handed it over: uncertain, never resent.
      if (error instanceof EngineRefusal) { this.requests.failDelivery(id, 'engine_refused'); throw new Error(`The agent engine refused it: ${error.message}`) }
      this.requests.attempted(id); this.requests.uncertain(id, 'engine_unconfirmed')
      throw new Error(`The agent engine did not confirm it (${error instanceof Error ? error.message : error}); requestId=${id}; check stcore status before any retry`)
    } finally { this.engineStarting.delete(id) }
  }
  // An agent card as the target of a card that is not a session (a component's approved dispatch, a person's request
  // in a File card): the row is already there with the edge checked, and the engine part runs after it. What happens
  // is only in the row (failed: engine_unavailable, engine_agent_missing, edge_revoked or engine_refused; unknown:
  // engine_unconfirmed), which the component's dispatch and the File card read.
  private engineSession(workspaceId: string, id: string) {
    let session: ManagedSession
    try { session = this.registry.get(id) } catch { return undefined }
    return session.engineConversation && session.active && session.workspaceId === workspaceId ? session : undefined
  }
  private engineFromCard(row: Request, target: ManagedSession, origin: 'file' | 'component') {
    if (row.delivery_state !== 'queued' || row.outcome !== 'pending' || this.engineStarting.has(row.id)) return
    let from: string | undefined
    try { from = this.nodeTitle?.(target.workspaceId, row.origin) } catch { /* Its workspace is gone: the fallback. */ }
    from ||= this.names?.(target.workspaceId).find(n => n.nodeId === row.origin)?.title || (origin === 'file' ? 'Arquivo' : 'Componente')
    this.engineStarting.add(row.id)
    void (async () => {
      const card = this.engineCard(target), engine = this.engine
      let up = false
      try { up = !!engine && !!card?.name && await engine.connect(true) } catch { /* Not started: said below. */ }
      this.engineStarting.delete(row.id)
      if (!up) { this.requests.failDelivery(row.id, 'engine_unavailable'); return }
      // Starting the engine takes a while: the conversation may have been deleted or taken off the card since.
      if (!this.engineSession(target.workspaceId, target.id)) { this.requests.failDelivery(row.id, 'engine_agent_missing'); return }
      if (!this.requests.connected(row.origin, target.id)) { this.requests.failDelivery(row.id, 'edge_revoked'); return }
      const agent = engine!.mirror.agents.get(card!.name!)
      if (!agent || agent.removed) { this.requests.failDelivery(row.id, 'engine_agent_missing'); return }
      await this.engineHandOver(row.id, card!.name!, origin === 'file', engineFrame(origin === 'file' ? 'ask' : 'send', from, row.body, origin), engineOrigin(from))
      this.requests.linkActivity?.(row.origin, target.id)
    })().catch(error => console.warn('[engine] request from a card', row.id, error instanceof Error ? error.message : error))
  }
  private engineSettled(id: string, task: TaskRecord | undefined) {
    try {
      if (!task) this.requests.engineFailed(id, 'engine_task_lost', 'The agent engine no longer has this task (its state was replaced).')
      else if (task.status === 'completed') this.requests.engineReply(id, task.result ?? '')
      else this.requests.engineFailed(id, `engine_task_${task.status}`, task.result ?? '')
    } catch (error) { console.warn('[engine] request', id, error) }
  }
  // A request to an agent card that waits while the card waits for the user says so, as a Terminal's menu does.
  private engineRow(row: Request) {
    const view = this.waitingRow(row)
    if (row.outcome !== 'pending' || !this.engine?.connected) return view
    let target: ManagedSession
    try { target = this.registry.get(row.target) } catch { return view }
    const name = target.engineAgent
    return name && agentState(this.engine.mirror, name) === 'waiting' ? { ...view, waiting: 'user_permission' as const } : view
  }
  // check of an agent card: its state and the text of its current or last turn, as lines (a Terminal's is its screen).
  private async engineCheck(session: ManagedSession, target: ManagedSession) {
    const card = this.engineCard(target)
    if (!card) throw new Error('Target unavailable')
    const running = this.engine ? await this.engine.connect(false).catch(() => false) : false
    return { agentCard: true, title: card.title, lines: engineSummary(running ? this.engine!.mirror : undefined, card.name, card.title), exited: false }
  }
  // cancel of an ask to an agent card: the request ends now, and its engine task is cancelled (with what it delegated).
  private async engineCancel(session: ManagedSession, row: Request) {
    if (row.origin !== session.id) throw new Error('Somente a origem cancela')
    if (row.outcome !== 'pending') throw new Error('Request already settled')
    const cancelled = this.requests.cancel(session.id, row.id)
    const task = /^engine-task:(\d+)$/.exec(row.turn ?? '')?.[1]
    if (task && this.engine) {
      try { await this.engine.command({ type: 'task.cancel', taskId: Number(task) }) }
      catch (error) { return { ...this.engineCancelFailed(row.id, Number(task), error), note: `request cancelled; the engine task ${task} may still run (${error instanceof Error ? error.message : error})` } }
    }
    return cancelled
  }
  private engineCancelFailed(id: string, taskId: number, error: unknown) {
    console.warn('[engine] task.cancel failed; the task may still run', { request: id, taskId, error: error instanceof Error ? error.message : String(error) })
    try { return this.requests.engineCancelFailed(id) } catch (failure) { console.warn('[engine] request', id, failure); return undefined }
  }
  hook(session: ManagedSession, input: unknown) {
    const sessionStart = !!input && typeof input === 'object' && (input as { event?: unknown }).event === 'SessionStart'
    this.registry.hookReceived(session.id, sessionStart)
    try {
      const result = this.acceptHook(session, input)
      this.registry.hookResult(session.id, sessionStart, null)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const code: HookRejection = error instanceof z.ZodError ? 'invalid_payload' : message === 'Hook event mismatch' ? 'event_mismatch' : message === 'Subagent hook refused' ? 'subagent' : /Provider session/.test(message) ? 'provider_mismatch' : message === 'Session ended' ? 'session_ended' : 'internal'
      this.registry.hookResult(session.id, sessionStart, code)
      throw error
    }
  }
  private acceptHook(session: ManagedSession, input: unknown) {
    if(!session.active)throw new Error('Session ended')
    if(session.providerChanged) throw new Error('Provider session changed; start a new terminal')
    const { event, payload } = HookSchema.parse(input)
    if (payload.hook_event_name !== undefined && payload.hook_event_name !== event) throw new Error('Hook event mismatch')
    // Do not correlate hooks from forked/subagent contexts with the root terminal.
    if (payload.agent_id || payload.agent_type || payload.parent_session_id) throw new Error('Subagent hook refused')
    const providerId = z.string().uuid().parse(payload.session_id)
    if (event === 'SessionStart') {
      this.registry.bind(session.id, providerId)
    } else {
      if (!session.providerConfirmed) this.registry.bind(session.id, providerId)
      else if (session.providerId !== providerId) {session.providerChanged=true;this.setDeliveryReason(session,'provider_session_changed');throw new Error('Provider session mismatch')}
      const turn = session.provider === 'claude' ? payload.prompt_id : payload.turn_id
      if (event === 'UserPromptSubmit') {
        const prompt = z.string().max(196608).parse(payload.prompt)
        if (typeof turn === 'string' && this.requests.submit(session.id, session.provider, prompt, turn)) {
          this.host?.confirm({ kind: 'hook', event: 'UserPromptSubmit', agentId: session.id, generation: session.generation, providerId, turnId: turn, prompt })
        }
      } else {
        // D61: an optional accelerator; the screen settles the turn by itself without it.
        this.host?.stop(session.id)
        if (typeof turn === 'string' && typeof payload.last_assistant_message === 'string') this.requests.stop(session.id, turn, payload.last_assistant_message)
      }
    }
    void this.pump(session.id); return { accepted: true }
  }
  async rpc(session: ManagedSession, method: string, input: unknown): Promise<unknown> {
    // The pipe already refuses these; checked again for any other caller.
    if (session.engineConversation && !ENGINE_METHODS.has(method)) throw new Error('Unknown RPC method')
    // Contrato 6.10: which card a conversation is on is looked up at each call. On none it has no edges, so nothing to
    // reach; the person still hears of it (notify), and the agents it started are its own.
    if (session.engineConversation && !session.engineNode && method !== 'notify' && !method.startsWith('agent.'))
      throw new Error('This conversation is in no card of the staticCore canvas now, so it is connected to nothing: only notify and the agent_* tools work. Ask the user to open it in a card')
    // Raw children inherit shell credentials. Only the server derives their effective identity; lifecycle RPCs
    // still use the original shell in the pipe service. Another process in that same shell is indistinguishable.
    if (session.provider === 'pwsh' && !session.shellId && method !== 'hook.event') {
      const raw = this.registry.activeInvocation(session.id)
      if (raw?.rawPreset && this.registry.invocationEligible(raw.id)) session = raw
    }
    if (method === 'hook.event') return this.hook(session, input)
    if (method === 'list') return this.listing(session)
    if (session.engineConversation && method.startsWith('agent.')) {
      const card = this.engineCard(session)
      if (!this.engine || !card?.name) throw new Error('Your card has no agent in the agent engine')
      return this.engineChildren.run(this.engine, card.name, card.title, method, input)
    }
    if (method === 'file.list' || method === 'file.info' || method === 'file.read' || method === 'file.copy' ||
        method === 'file.propose' || method === 'file.comment.add' || method === 'file.comment.list') {
      const actor = { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation }
      return this.files?.run(actor, method, input) ?? fileCliError('file_failed')
    }
    await this.unloaded?.wake(session, method, input)
    if (method === 'portal.list') {
      return (this.names?.(session.workspaceId) ?? []).filter(node => node.type === 'portal').flatMap(node => {
        try {
          const snapshot = this.portal?.lifecycle.snapshot({ workspaceId: session.workspaceId, portalId: node.nodeId })
          if (!snapshot || snapshot.destroyed) return []
          const actor = { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation, name: '' }
          const permitted = this.portal?.broker.permits?.(actor, snapshot.binding) === true
          const dialog = permitted ? this.portal?.broker.dialog?.(snapshot.binding) : undefined
          return [{ binding: snapshot.binding, url: publicPortalUrl(snapshot.url), ...(permitted ? { title: snapshot.title } : {}), ...(dialog ? { dialog } : {}) }]
        } catch { return [] }
      })
    }
    if (method === 'portal.command') {
      if (!this.portal) throw new Error('portal_not_ready')
      const parsed = PortalCommandInput.parse(input)
      const node = this.names?.(session.workspaceId).find(node => node.nodeId === parsed.portalId && node.type === 'portal')
      if (!node) throw new Error('portal_not_found')
      const result = await this.portal.broker.execute({ workspaceId: session.workspaceId, agentId: session.id, generation: session.generation, name: this.cardName(session, session.id) }, {
        binding: { workspaceId: session.workspaceId, portalId: parsed.portalId, instance: parsed.instance, generation: parsed.generation },
        operation: parsed.operation
      })
      if (result.ok) this.requests.linkActivity?.(session.id, parsed.portalId)
      return result
    }
    if (method === 'component.list') {
      z.object({}).strict().parse(input ?? {})
      return this.components?.list(this.componentActor(session)) ?? []
    }
    if (method === 'component.read') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.read(this.componentActor(session), input)
    }
    // v1.3 (plan decision 2): the actor and its labels come from this authenticated session, never from the input.
    if (method === 'component.send') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.send(this.componentActor(session), { name: this.cardName(session, session.id), provider: this.senderProvider(session) }, input)
    }
    // v2 V2 (§6.4 §21): the actor (workspace, agent, generation) and its label come from this session, never the input.
    if (method === 'component.act') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.act(this.componentActor(session), this.cardName(session, session.id), input)
    }
    if (method === 'component.act-status') {
      if (!this.components) throw new Error('component_action_unknown')
      return this.components.actStatus(this.componentActor(session), input)
    }
    if (method === 'component.actions') {
      z.object({}).strict().parse(input ?? {})
      return this.components?.actions(this.componentActor(session)) ?? []
    }
    if(method==='queue:state') {
      const p=QueueStateInput.parse(input)
      if(p.workspaceId!==session.workspaceId)throw new Error('request_forbidden')
      return this.queueState(p)
    }
    if(method==='delivery.resolve')return this.resolveDelivery(input,{actor:session.id,workspaceId:session.workspaceId,source:'cli'})
    if (method === 'send') {
      const p = z.object({ target: z.string().min(1).max(200), body: z.string(), requestId: z.string(), askBack: z.boolean().optional() }).parse(input)
      p.target = this.resolve(session,p.target,'terminal')
      const target = this.registry.get(p.target)
      // A plain shell is a target when shell delivery is wired (5.35): the text is run as one command line.
      if (!target.active || (target.provider==='pwsh' && !target.rawPreset && !this.tui?.shell) || target.workspaceId !== session.workspaceId) throw new Error('Target unavailable')
      if (target.provider==='pwsh' && !target.rawPreset && !shellCommandOk(p.body)) throw new Error('A shell runs one command line: a single line, no control characters, up to 512 characters')
      // The delivery host pastes only plain text (D38): refused here, the sender sees it, rather than a send that fails later unseen.
      if (Buffer.byteLength(p.body) > 32768) throw new Error('Request body exceeds 32 KB; shorten it or split it into separate requests. Use stdin (-) for long text within this limit')
      if (!p.body || /[\x00-\x09\x0b-\x1f\x7f]/.test(p.body)) throw new Error('Text must be non-empty plain text up to 32 KB: no control characters other than line breaks (\\n)')
      if (!this.requests.connected(session.id, p.target)) throw this.missingAsk(session, p.target)
      if (target.engineConversation) return this.engineSend(session, target, p)
      const binding=this.binding(p.target)
      const reverse = p.askBack ? this.requests.pendingTarget(session.id).find(row => row.origin === p.target && row.outcome === 'pending' && row.delivery_phase === 'confirmed') : undefined
      let row
      try { row = binding?this.requests.delivery.send(session.id,binding,p.body,p.requestId,p.askBack):this.requests.send(session.id, p.target, p.body, p.requestId,p.askBack) }
      catch(error) { if(error instanceof Error && error.message==='Cards não conectados') throw this.missingAsk(session,p.target); throw error }
      const askBack = reverse && this.requests.get(reverse.id).reason === 'ask_back' && this.requests.get(reverse.id).outcome === 'replied' ? reverse.id : undefined
      if (askBack) this.requests.linkActivity?.(session.id, p.target)
      void this.pump(p.target); return { ...this.waitingRow(this.requests.get(row.id)), ...(askBack ? { askBack } : {}) }
    }
    if (method === 'status') {
      const p = z.object({ requestId: z.string() }).parse(input), row = this.requests.authorize(session.id, p.requestId)
      // Contrato 6.7: reading what an agent card answered needs the edge now, not only when it was asked (removing
      // the edge cuts the answer too). cancel stays open without it: it only stops what the origin itself started.
      let card = false
      try { card = !!this.registry.get(row.target).engineConversation } catch { /* A session of an earlier run: not a card's. */ }
      if (card && row.origin === session.id && !this.requests.connected(session.id, row.target)) throw this.missingAsk(session, row.target)
      return this.engineRow(row)
    }
    if(method==='check') {
      const p=z.object({target:z.string().min(1).max(200)}).parse(input),target=this.resolve(session,p.target,'terminal'),peer=this.registry.get(target)
      if(peer.workspaceId!==session.workspaceId)throw new Error('Target unavailable')
      if(peer.id!==session.id && !this.requests.connected(session.id,target))throw this.missingAsk(session,target)
      if (peer.engineConversation) { const result = await this.engineCheck(session, peer); this.requests.linkActivity?.(session.id, target); return result }
      if(!this.services) throw new Error('Terminal diagnostics unavailable')
      const result = await this.services(session,method,{target})
      if (peer.id !== session.id) this.requests.linkActivity?.(session.id, target)
      return result
    }
    if (method === 'raw') return this.raw(session, input)
    if (method === 'terminal.create') {
      const p = z.object({ preset: z.string().regex(/^[a-z0-9-]{1,32}$/), name: z.string().min(1).max(320).optional() }).strict().parse(input)
      if (!this.terminalCreate) throw new Error('Terminal creation unavailable')
      return this.terminalCreate({ workspaceId: session.workspaceId, cardSession: session.shellId ?? session.id }, p)
    }
    if (method === 'reply') {
      const p = z.object({ requestId: z.string(), result: z.string() }).parse(input); const row = this.requests.reply(session.id, p.requestId, p.result); void this.pump(session.id); return row
    }
    if (method === 'expire') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.origin !== session.id) throw new Error('Only origin expires'); return this.waitingRow(this.requests.expire(row.id)) }
    if (method === 'pause') {
      const p = z.object({ paused:z.boolean(), expectedAgentId:z.string().optional() }).parse(input)
      if(session.shellId || session.provider==='pwsh' || p.expectedAgentId!==undefined) this.pauseCard(session.shellId??session.id,p.expectedAgentId??'',p.paused)
      else this.pause(session.id,p.paused)
      return {paused:p.paused}
    }
    if (method === 'cancel') {
      const p=z.object({requestId:z.string(),expectedAgentId:z.string().optional()}).parse(input)
      const row=this.requests.authorize(session.id,p.requestId), target=this.registry.get(row.target)
      if (target.engineConversation) return this.engineCancel(session, row)
      if(p.expectedAgentId!==undefined) {
        if(p.expectedAgentId!==row.target)throw new Error('agent_changed')
        this.registry.requireAgent(target.shellId??target.id,p.expectedAgentId)
      }
      if(row.delivery_state!=='queued' || row.outcome!=='pending')throw new Error('Request already attempted')
      return this.requests.cancel(session.id,row.id)
    }
    if (['note.read','note.write','note.edit','note.delete'].includes(method)) {
      const p=z.object({noteId:z.string().min(1).max(200)}).passthrough().parse(input)
      let noteId: string
      // 5.62: a name that is no note of the workspace is 404 by the name asked; an ambiguous one says so.
      try { noteId=this.resolve(session,p.noteId,'note') } catch(error) { if(error instanceof Error && error.message.startsWith('Ambiguous')) throw error; throw new Error(`Note "${p.noteId}" not found`) }
      if(!this.requests.connected(session.id,noteId)) throw new Error(`No connection to note "${p.noteId}". Connect to it first in the canvas.`)
      if (!this.services) throw new Error('Unknown RPC method')
      const result = await this.services(session, method, { ...p, noteId })
      if (method !== 'note.delete') this.requests.linkActivity?.(session.id, noteId)
      return result
    }
    if (['note.create','notify','role.show','role.set'].includes(method) && this.services) return this.services(session,method,input)
    throw new Error('Unknown RPC method')
  }
}
