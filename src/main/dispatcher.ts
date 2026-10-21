import { z } from 'zod'
import { renderEnvelope, type Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
export type DeliveryResult = { state: 'not_ready'|'attempted'|'unknown'; reason?: string }
export type Deliver = (input: { sessionId: string; generation: number; envelope: string; signal: AbortSignal; onAttempt: () => void }) => Promise<DeliveryResult>
const HookSchema = z.object({ event: z.enum(['SessionStart','UserPromptSubmit','Stop']), payload: z.record(z.string(), z.unknown()) })
export class Dispatcher {
  private busy = new Set<string>()
  private timer?: ReturnType<typeof setInterval>
  private abort = new AbortController()
  constructor(readonly registry: SessionRegistry, readonly requests: Requests, private delivery: Partial<Record<'claude'|'codex', Deliver>> = {}) {}
  start() { if (!this.timer) { this.timer = setInterval(() => { for (const s of this.registry.list()) if (s.active) void this.pump(s.id) }, 500); this.timer.unref() } }
  close() { this.abort.abort(); clearInterval(this.timer); this.timer = undefined }
  pause(id: string, paused: boolean) { this.registry.get(id).paused = paused; if (!paused) void this.pump(id) }
  async pump(id: string) {
    if (this.busy.has(id) || this.abort.signal.aborted) return
    const s = this.registry.get(id)
    if (!s.active || s.paused || !s.bootstrapped || s.provider === 'pwsh') return
    const deliver = this.delivery[s.provider]; if (!deliver) return
    // An uncertain attempt blocks subsequent writes until explicit operator resolution.
    const all = this.requests.list(id).filter(r => r.target === id)
    if (all.some(r => r.delivery_state !== 'queued' && (r.outcome === 'pending' || r.outcome === 'unknown'))) return
    const row = all.filter(r => r.delivery_state === 'queued' && r.outcome === 'pending').sort((a,b) => a.created_at-b.created_at)[0]
    if (!row) return
    this.busy.add(id)
    let attempted = false
    try {
      const result = await deliver({ sessionId: id, generation: s.generation, envelope: renderEnvelope(row), signal: this.abort.signal, onAttempt: () => {
        const current = this.requests.get(row.id)
        if (!s.active || s.paused || this.abort.signal.aborted || current.outcome !== 'pending' || current.delivery_state !== 'queued') throw new Error('Delivery no longer eligible')
        this.requests.attempted(row.id); attempted = true
      } })
      if (result.state === 'unknown' || (attempted && result.state === 'not_ready')) this.requests.uncertain(row.id, result.reason ?? 'delivery_uncertain')
    } catch { if (attempted) this.requests.uncertain(row.id, 'delivery_error') }
    finally { this.busy.delete(id) }
  }
  hook(session: ManagedSession, input: unknown) {
    const { event, payload } = HookSchema.parse(input)
    if (payload.hook_event_name !== undefined && payload.hook_event_name !== event) throw new Error('Hook event mismatch')
    // Do not correlate hooks from forked/subagent contexts with the root terminal.
    if (payload.agent_id || payload.agent_type || payload.parent_session_id) throw new Error('Subagent hook refused')
    const providerId = z.string().uuid().parse(payload.session_id)
    if (event === 'SessionStart') {
      this.registry.bind(session.id, providerId)
      if (session.provider === 'claude') session.bootstrapped = true
    } else {
      if (session.providerId !== providerId) throw new Error('Provider session mismatch')
      const turn = session.provider === 'claude' ? payload.prompt_id : payload.turn_id
      if (event === 'UserPromptSubmit') {
        const prompt = z.string().max(196608).parse(payload.prompt)
        if (typeof turn === 'string') this.requests.submit(session.id, session.provider, prompt, turn)
        // Codex queue is enabled only after a real first prompt bound this provider id.
        if (session.provider === 'codex') session.bootstrapped = true
      } else if (typeof turn === 'string' && typeof payload.last_assistant_message === 'string') this.requests.stop(session.id, turn, payload.last_assistant_message)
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
    if (method === 'status' || method === 'check') {
      const p = z.object({ requestId: z.string() }).parse(input); return this.requests.authorize(session.id, p.requestId)
    }
    if (method === 'reply') {
      const p = z.object({ requestId: z.string(), result: z.string() }).parse(input); const row = this.requests.reply(session.id, p.requestId, p.result); void this.pump(session.id); return row
    }
    if (method === 'expire') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.origin !== session.id) throw new Error('Only origin expires'); return this.requests.expire(row.id) }
    if (method === 'pause') { const p = z.object({ paused: z.boolean() }).parse(input); this.pause(session.id, p.paused); return { paused: p.paused } }
    if (method === 'cancel') { const p = z.object({ requestId: z.string() }).parse(input); const row = this.requests.authorize(session.id, p.requestId); if (row.delivery_state !== 'queued' || row.outcome !== 'pending') throw new Error('Request already attempted'); return this.requests.cancel(session.id, row.id) }
    throw new Error('Unknown RPC method')
  }
}
