import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Credentials } from '../cli/client'

// The sessions of this run. provider 'pwsh': a Terminal card's shell. It has no credential: nothing typed in a terminal
// speaks for its card. provider 'engine': a conversation of the agent engine (contrato 6.10), the only kind the pipe
// authenticates, never in list() (no live count). engineConversation, always set, is what says a session is one;
// engineAgent is its agent's name in the engine; engineNode is the agent card it is on NOW, read at each use, undefined
// while it is on none.
export type ManagedSession = { id: string; generation: number; token: string; workspaceId: string; provider: 'pwsh' | 'engine'; engineConversation?: string; engineAgent?: string; readonly engineNode?: string; active: boolean }
export class SessionRegistry {
  private sessions = new Map<string, ManagedSession>()
  private revoked = new Set<(id: string) => void>()
  constructor(readonly pipe: string) {}
  onRevoke(listener: (id: string) => void) { this.revoked.add(listener); return () => { this.revoked.delete(listener) } }
  // A Terminal card's shell, registered before its PTY starts.
  createTerminal(workspaceId: string, id: string = randomUUID()): ManagedSession {
    if (this.sessions.has(id)) throw new Error('Session id already used')
    const session: ManagedSession = { id, generation: 1, token: '', workspaceId, provider: 'pwsh', active: true }
    this.sessions.set(id, session)
    return session
  }
  get(id: string) { const session = this.sessions.get(id); if (!session) throw new Error('Unknown session'); return session }
  // The terminals.
  list(workspaceId?: string) { return [...this.sessions.values()].filter(s => !s.engineConversation && (!workspaceId || s.workspaceId === workspaceId)).map(({ token: _, ...s }) => ({ ...s })) }
  // Where a conversation is and which one a card shows (main/conversations.ts).
  conversations?: { nodeOf(conversationId: string): string | undefined; current(workspaceId: string, nodeId: string): { id: string } | undefined }
  // A conversation's session (engine-access.ts): its id and token come from main's derivation, so the same one keeps the
  // same credential. One that comes back after a revoke is the same again: active, its token, generation 1.
  engineCard(workspaceId: string, conversation: { id: string; engineAgent: string }, id: string, token: string) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid token')
    const existing = this.sessions.get(id)
    if (existing && (existing.engineConversation !== conversation.id || existing.workspaceId !== workspaceId)) throw new Error('Session id already used')
    if (existing) {
      if (!existing.active) Object.assign(existing, { active: true, token, generation: 1 })
      return existing
    }
    const node = () => this.conversations?.nodeOf(conversation.id)
    const session: ManagedSession = { id, generation: 1, token, workspaceId, provider: 'engine', engineConversation: conversation.id, engineAgent: conversation.engineAgent, get engineNode() { return node() }, active: true }
    this.sessions.set(id, session); return session
  }
  // The active session of the conversation an agent card shows: what is sent to that card is addressed to it.
  engineSession(workspaceId: string, nodeId: string) {
    const current = this.conversations?.current(workspaceId, nodeId)?.id
    if (current) for (const session of this.sessions.values()) if (session.engineConversation === current && session.workspaceId === workspaceId && session.active) return session
  }
  credentials(id: string): Credentials {
    const s = this.get(id)
    if (!s.engineConversation) throw new Error('A terminal has no credential')
    return { pipe: this.pipe, sessionId: s.id, generation: s.generation, token: s.token }
  }
  authenticate(auth: unknown) {
    if (!auth || typeof auth !== 'object') throw new Error('Unauthorized')
    const a = auth as Partial<Credentials>, s = typeof a.sessionId === 'string' ? this.sessions.get(a.sessionId) : undefined
    if (!s || !s.engineConversation || !s.active || a.generation !== s.generation || typeof a.token !== 'string' || !/^[0-9a-f]{64}$/.test(a.token) || !timingSafeEqual(Buffer.from(a.token, 'hex'), Buffer.from(s.token, 'hex'))) throw new Error('Unauthorized')
    return s
  }
  revoke(id: string) {
    const s = this.get(id)
    if (!s.active) return
    s.active = false; s.token = s.engineConversation ? randomBytes(32).toString('hex') : ''; s.generation++
    for (const listener of this.revoked) listener(id)
  }
  close() { for (const s of this.sessions.values()) if (s.active) this.revoke(s.id) }
}
