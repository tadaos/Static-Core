import { z } from 'zod'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Credentials } from '../cli/client'
export type ManagedSession = { id: string; generation: number; token: string; workspaceId: string; provider: 'claude'|'codex'|'pwsh'; providerId: string|null; providerConfirmed?: boolean; version: string|null; active: boolean; paused: boolean; bootstrapped: boolean; role?: {name:string;hash:string;source:string;path:string}; bootstrapPrompt?: string; bootstrapTurn?: string; deliveryReason?: string|null; providerChanged?:boolean }
export class SessionRegistry {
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
  revoke(id: string) { const s = this.get(id); s.active = false; s.token = randomBytes(32).toString('hex'); s.generation++ }
  close() { for (const s of this.sessions.values()) if (s.active) this.revoke(s.id) }
}
