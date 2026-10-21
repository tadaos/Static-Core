import { z } from 'zod'
import { renderEnvelope, type Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
export type DeliveryResult = { state: 'not_ready'|'attempted'|'unknown'|'failed'; reason?: string }
export type Deliver = (input: { sessionId: string; generation: number; envelope: string; signal: AbortSignal; onAttempt: () => void }) => Promise<DeliveryResult>
const HookSchema = z.object({ event: z.enum(['SessionStart','UserPromptSubmit','Stop']), payload: z.record(z.string(), z.unknown()) })
export class Dispatcher {
  private busy = new Set<string>()
  private timer?: ReturnType<typeof setInterval>
  private abort = new AbortController()
  private tasks = new Set<Promise<void>>()
  constructor(readonly registry: SessionRegistry, readonly requests: Requests, private delivery: Partial<Record<'claude'|'codex', Deliver>> = {}, private services?: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>) {}
  start() { if (!this.timer) { this.timer = setInterval(() => { for (const s of this.registry.list()) if (s.active) void this.pump(s.id) }, 500); this.timer.unref() } }
  async close() { this.abort.abort(); clearInterval(this.timer); this.timer = undefined; await Promise.allSettled([...this.tasks]) }
  pause(id: string, paused: boolean) { this.registry.get(id).paused = paused; if (!paused) void this.pump(id) }
  pump(id: string): Promise<void> {
    const task=this.runPump(id)
    this.tasks.add(task)
    void task.then(()=>this.tasks.delete(task),()=>this.tasks.delete(task))
    return task
  }
  private async runPump(id: string) {
    if (this.busy.has(id) || this.abort.signal.aborted) return
    const s = this.registry.get(id)
    if (!s.active || s.paused || !s.bootstrapped || s.provider === 'pwsh') return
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
        if (!s.active || s.paused || s.providerChanged || !s.bootstrapped || this.abort.signal.aborted || current.outcome !== 'pending' || current.delivery_state !== 'queued') throw new Error('Delivery no longer eligible')
        this.requests.attempted(row.id); attempted = true
      } })
      if(!s.providerChanged)s.deliveryReason=result.reason??null
      if(result.state==='failed')this.requests.failDelivery(row.id,result.reason??'delivery_failed')
      if (result.state === 'unknown' || (attempted && result.state === 'not_ready')) this.requests.uncertain(row.id, result.reason ?? 'delivery_uncertain')
    } catch { if (attempted) this.requests.uncertain(row.id, 'delivery_error') }
    finally { this.busy.delete(id) }
  }
  hook(session: ManagedSession, input: unknown) {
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
    if (method === 'list') return this.registry.list(session.workspaceId)
    if (method === 'send') {
      const p = z.object({ target: z.string().uuid(), body: z.string(), requestId: z.string() }).parse(input)
      const target = this.registry.get(p.target)
      if (!target.active || target.workspaceId !== session.workspaceId) throw new Error('Target unavailable')
      const row = this.requests.send(session.id, p.target, p.body, p.requestId); void this.pump(p.target); return row
    }
    if (method === 'status') {
      const p = z.object({ requestId: z.string() }).parse(input); return this.requests.authorize(session.id, p.requestId)
    }
    if(method==='check') {
      const {target}=z.object({target:z.string().uuid()}).parse(input),peer=this.registry.get(target)
      if(peer.workspaceId!==session.workspaceId || (peer.id!==session.id && !this.requests.permits(session.id,target,'ask'))) throw new Error('Peer capability required')
      if(!this.services) throw new Error('Terminal diagnostics unavailable')
      return this.services(session,method,{target})
    }
    if (method === 'reply') {
      const p = z.object({ requestId: z.string(), result: z.string() }).parse(input); const row = this.requests.reply(session.id, p.requestId, p.result); void this.pump(session.id); return row
    }
    if (method === 'expire') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.origin !== session.id) throw new Error('Only origin expires'); return this.requests.expire(row.id) }
    if (method === 'pause') { const p = z.object({ paused: z.boolean() }).parse(input); this.pause(session.id, p.paused); return { paused: p.paused } }
    if (method === 'cancel') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.delivery_state !== 'queued' || row.outcome !== 'pending') throw new Error('Request already attempted'); return this.requests.cancel(session.id, row.id) }
    if (['note.read','note.write','role.show','role.set'].includes(method) && this.services) return this.services(session,method,input)
    throw new Error('Unknown RPC method')
  }
}
