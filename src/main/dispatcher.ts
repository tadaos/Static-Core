import { z } from 'zod'
import { renderEnvelope, type Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
import { DeliveryBinding, QueueStateInput, ResolveDelivery } from '../../packages/protocol/delivery'
import { deliveryQueueState } from './agent-queue'
export type WorkspaceName = { nodeId: string; title: string; type: 'terminal'|'note'; sessionId?: string }
export type DeliveryResult = { state: 'not_ready'|'attempted'|'unknown'|'failed'; reason?: string }
export type Deliver = (input: { sessionId: string; generation: number; envelope: string; signal: AbortSignal; onAttempt: () => void }) => Promise<DeliveryResult>
const HookSchema = z.object({ event: z.enum(['SessionStart','UserPromptSubmit','Stop']), payload: z.record(z.string(), z.unknown()) })
export class Dispatcher {
  private busy = new Set<string>()
  private timer?: ReturnType<typeof setInterval>
  private abort = new AbortController()
  private tasks = new Set<Promise<void>>()
  constructor(readonly registry: SessionRegistry, readonly requests: Requests, private delivery: Partial<Record<'claude'|'codex', Deliver>> = {}, private services?: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>, private names?: (workspaceId: string) => WorkspaceName[]) {}
  private resolve(session: ManagedSession, value: string, type: WorkspaceName['type']): string {
    const nodes = this.names?.(session.workspaceId) ?? []
    const byId = nodes.filter(n => n.nodeId === value || n.sessionId === value)
    const matches = byId.length ? byId : nodes.filter(n => n.title === value)
    if (matches.length > 1) throw new Error('Ambiguous name; use an id')
    if (matches.length === 1) {
      const node = matches[0]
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
  private cardName(session: ManagedSession, target: string) {
    target = this.registry.list(session.workspaceId).find(s=>s.id===target)?.shellId ?? target
    return this.names?.(session.workspaceId).find(n=>n.nodeId===target || n.sessionId===target)?.title ?? target
  }
  private missingAsk(session: ManagedSession, target: string) {
    return new Error(`Sem permissão ask de ${this.cardName(session,session.id)} para ${this.cardName(session,target)}. Peça ao usuário para ligar os dois cards no canvas e marcar Enviar pedidos (ask).`)
  }
  private binding(targetId:string): DeliveryBinding | undefined {
    const agent = this.registry.get(targetId)
    const cardId = agent.shellId ?? agent.id
    const node = this.names?.(agent.workspaceId).find(n => n.type === 'terminal' && n.sessionId === cardId)
    if (!node) return undefined
    const parsed = DeliveryBinding.safeParse({ workspaceId: agent.workspaceId, nodeId: node.nodeId, cardId, agentId: agent.id, generation: agent.generation })
    return parsed.success ? parsed.data : undefined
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
    return deliveryQueueState(this.requests, workspaceId, nodeId, agent && agent.provider !== 'pwsh' && binding ? { agent, binding } : undefined)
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
      if(!agent || agent.provider==='pwsh')return undefined
      const origin=this.registry.list(authority.workspaceId).find(s=>s.id===this.requests.get(parsed.requestId).origin)
      if(!origin?.active)throw new Error('target_unavailable')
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
  private listing(session: ManagedSession) {
    const nodes = this.names?.(session.workspaceId) ?? []
    const sessions = this.registry.list(session.workspaceId)
    return [
      ...sessions.filter(s=>!s.shellId).map(s => {
        const invocation = this.registry.activeInvocation(s.id), effective = invocation ?? s
        const agent = invocation ? { provider: invocation.provider, invocationId: invocation.id, state: this.registry.invocationEligible(invocation.id) ? 'active' : 'starting' } : null
        return { id: s.id, ...(s.provider==='pwsh'?{ program:'pwsh', agent }:{}), title: nodes.find(n=>n.type==='terminal' && n.sessionId===s.id)?.title ?? s.id, type: 'terminal',
          state: !s.active?'exited':s.paused||effective.paused?'paused':effective.bootstrapped&&this.registry.invocationEligible(effective.id)?'ready':effective.provider==='codex'&&!effective.shellId?'awaiting_human_turn':'starting',
          capabilities: effective.provider!=='pwsh'&&effective.active&&this.requests.permits(session.id,effective.id,'ask')?['ask']:[] }
      }),
      ...nodes.filter(n=>n.type==='note').flatMap(n=>{
        const capabilities = ['read-note','edit-note'].filter(c=>this.requests.permits(session.id,n.nodeId,c as 'read-note'|'edit-note'))
        return capabilities.length ? [{id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'note',state:'available',capabilities}] : []
      })
    ]
  }
  start() { if (!this.timer) { this.timer = setInterval(() => { for (const s of this.registry.list()) if (s.active) void this.pump(s.id) }, 500); this.timer.unref() } }
  async close() { this.abort.abort(); clearInterval(this.timer); this.timer = undefined; await Promise.allSettled([...this.tasks]) }
  pause(id: string, paused: boolean) { this.registry.get(id).paused = paused; if (!paused) void this.pump(id) }
  pauseCard(cardId:string, expectedAgentId:string, paused:boolean) { this.pause(this.registry.requireAgent(cardId,expectedAgentId).id,paused) }
  pump(id: string): Promise<void> {
    const task=this.runPump(id)
    this.tasks.add(task)
    void task.then(()=>this.tasks.delete(task),()=>this.tasks.delete(task))
    return task
  }
  private async runPump(id: string) {
    if (this.busy.has(id) || this.abort.signal.aborted) return
    const s = this.registry.get(id)
    if (!s.active || s.paused || !s.bootstrapped || s.provider === 'pwsh' || !this.registry.invocationEligible(id)) return
    const generation = s.generation
    const binding=this.binding(id)
    if(binding && this.requests.delivery.blockedBy(binding.workspaceId,binding.nodeId).length)return
    const deliver = this.delivery[s.provider]; if (!deliver) return
    // An uncertain attempt blocks subsequent writes until explicit operator resolution.
    const all = this.requests.pendingTarget(id)
    if (all.some(r => r.delivery_state !== 'queued' && (r.outcome === 'pending' || (r.outcome === 'unknown' && !r.operator_resolved_at)))) return
    const row = all.filter(r => r.delivery_state === 'queued' && r.outcome === 'pending').sort((a,b) => a.created_at-b.created_at)[0]
    if (!row) return
    this.busy.add(id)
    let attempted = false
    try {
      const result = await deliver({ sessionId: id, generation: s.generation, envelope: renderEnvelope(row), signal: this.abort.signal, onAttempt: () => {
        const current = this.requests.get(row.id)
        if (!s.active || s.generation!==generation || !this.registry.invocationEligible(id) || s.paused || s.providerChanged || !s.bootstrapped || this.abort.signal.aborted || current.outcome !== 'pending' || current.delivery_state !== 'queued') throw new Error('Delivery no longer eligible')
        if(binding && (this.requests.delivery.blockedBy(binding.workspaceId,binding.nodeId).length || !this.requests.permits(row.origin,id,'ask')))throw new Error('Delivery no longer eligible')
        this.requests.attempted(row.id); attempted = true
      } })
      if(!s.active || s.generation!==generation || !this.registry.invocationEligible(id))return
      if(!s.providerChanged)s.deliveryReason=result.reason??null
      if (result.state === 'failed') {
        if (attempted) this.requests.uncertain(row.id, result.reason ?? 'delivery_failed_after_attempt')
        else this.requests.failDelivery(row.id, result.reason ?? 'delivery_failed')
      }
      if (result.state === 'unknown' || (attempted && result.state === 'not_ready')) this.requests.uncertain(row.id, result.reason ?? 'delivery_uncertain')
    } catch { if (attempted) this.requests.uncertain(row.id, 'delivery_error') }
    finally { this.busy.delete(id) }
  }
  hook(session: ManagedSession, input: unknown) {
    if(!session.active)throw new Error('Session ended')
    if(session.providerChanged) throw new Error('Provider session changed; start a new terminal')
    const { event, payload } = HookSchema.parse(input)
    if (payload.hook_event_name !== undefined && payload.hook_event_name !== event) throw new Error('Hook event mismatch')
    // Do not correlate hooks from forked/subagent contexts with the root terminal.
    if (payload.agent_id || payload.agent_type || payload.parent_session_id) throw new Error('Subagent hook refused')
    const providerId = z.string().uuid().parse(payload.session_id)
    if (event === 'SessionStart') {
      this.registry.bind(session.id, providerId)
      if (session.provider === 'claude') session.bootstrapped = true
    } else {
      if (session.providerId !== providerId) {session.bootstrapped=false;session.providerChanged=true;session.deliveryReason='provider_session_changed';throw new Error('Provider session mismatch')}
      if (!session.providerConfirmed) throw new Error('SessionStart confirmation required')
      const turn = session.provider === 'claude' ? payload.prompt_id : payload.turn_id
      if (event === 'UserPromptSubmit') {
        const prompt = z.string().max(196608).parse(payload.prompt)
        if (typeof turn === 'string') this.requests.submit(session.id, session.provider, prompt, turn)
        if (session.provider === 'codex' && typeof turn === 'string' && (session.bootstrapPrompt === undefined || prompt === session.bootstrapPrompt)) session.bootstrapTurn = turn
      } else if (typeof turn === 'string') {
        if (typeof payload.last_assistant_message === 'string') this.requests.stop(session.id, turn, payload.last_assistant_message)
        // A bound first turn must finish before queueing. If a launcher supplied a nonce prompt, only that turn qualifies.
        if (session.provider === 'codex' && session.bootstrapTurn === turn) session.bootstrapped = true
      }
    }
    void this.pump(session.id); return { accepted: true }
  }
  async rpc(session: ManagedSession, method: string, input: unknown): Promise<unknown> {
    if (method === 'hook.event') return this.hook(session, input)
    if (method === 'list') return this.listing(session)
    if(method==='queue:state') {
      const p=QueueStateInput.parse(input)
      if(p.workspaceId!==session.workspaceId)throw new Error('request_forbidden')
      return this.queueState(p)
    }
    if(method==='delivery.resolve')return this.resolveDelivery(input,{actor:session.id,workspaceId:session.workspaceId,source:'cli'})
    if (method === 'send') {
      const p = z.object({ target: z.string().min(1).max(200), body: z.string(), requestId: z.string() }).parse(input)
      p.target = this.resolve(session,p.target,'terminal')
      const target = this.registry.get(p.target)
      if (!target.active || target.provider==='pwsh' || target.workspaceId !== session.workspaceId) throw new Error('Target unavailable')
      if (!this.requests.permits(session.id, p.target, 'ask')) throw this.missingAsk(session, p.target)
      const binding=this.binding(p.target)
      let row
      try { row = binding?this.requests.delivery.send(session.id,binding,p.body,p.requestId):this.requests.send(session.id, p.target, p.body, p.requestId) }
      catch(error) { if(error instanceof Error && error.message==='Edge não concede ask') throw this.missingAsk(session,p.target); throw error }
      void this.pump(p.target); return this.requests.get(row.id)
    }
    if (method === 'status') {
      const p = z.object({ requestId: z.string() }).parse(input); return this.requests.authorize(session.id, p.requestId)
    }
    if(method==='check') {
      const p=z.object({target:z.string().min(1).max(200)}).parse(input),target=this.resolve(session,p.target,'terminal'),peer=this.registry.get(target)
      if(peer.workspaceId!==session.workspaceId)throw new Error('Target unavailable')
      if(peer.id!==session.id && !this.requests.permits(session.id,target,'ask'))throw this.missingAsk(session,target)
      if(!this.services) throw new Error('Terminal diagnostics unavailable')
      return this.services(session,method,{target})
    }
    if (method === 'reply') {
      const p = z.object({ requestId: z.string(), result: z.string() }).parse(input); const row = this.requests.reply(session.id, p.requestId, p.result); void this.pump(session.id); return row
    }
    if (method === 'expire') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.origin !== session.id) throw new Error('Only origin expires'); return this.requests.expire(row.id) }
    if (method === 'pause') {
      const p = z.object({ paused:z.boolean(), expectedAgentId:z.string().optional() }).parse(input)
      if(session.shellId || session.provider==='pwsh' || p.expectedAgentId!==undefined) this.pauseCard(session.shellId??session.id,p.expectedAgentId??'',p.paused)
      else this.pause(session.id,p.paused)
      return {paused:p.paused}
    }
    if (method === 'cancel') {
      const p=z.object({requestId:z.string(),expectedAgentId:z.string().optional()}).parse(input)
      const row=this.requests.authorize(session.id,p.requestId), target=this.registry.get(row.target)
      if(target.shellId || target.provider==='pwsh' || p.expectedAgentId!==undefined) {
        if(p.expectedAgentId!==row.target)throw new Error('agent_changed')
        this.registry.requireAgent(target.shellId??target.id,p.expectedAgentId)
      }
      if(row.delivery_state!=='queued' || row.outcome!=='pending')throw new Error('Request already attempted')
      return this.requests.cancel(session.id,row.id)
    }
    if (method==='note.read' || method==='note.write') {
      const p=z.object({noteId:z.string().min(1).max(200)}).passthrough().parse(input)
      input={...p,noteId:this.resolve(session,p.noteId,'note')}
    }
    if (['note.read','note.write','role.show','role.set'].includes(method) && this.services) return this.services(session,method,input)
    throw new Error('Unknown RPC method')
  }
}
