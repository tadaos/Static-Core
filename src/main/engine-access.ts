import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import type { EngineMcpServer, Layout } from '../../packages/protocol'
import type { SessionRegistry } from './session-registry'
import { transportEnvironment } from './transport'

// Contratos 6.7 (Servidor MCP stcore) and 6.10 (Credencial): each conversation of the engine's agents gets an MCP server
// named `stcore` (the stcore CLI run as `stcore mcp`), with a credential of its own on this instance's pipe. The engine
// writes a server's env in clear text into its state.db, so the credential is made to be worth little anywhere else:
// - it is a session of this app's registry only, checked by the pipe of this instance (its userData has the secret);
// - it names one conversation (workspace + id), never a card: main looks up the card it is on at each check, and
//   connections.ts reads that node's edges in the saved layout, exactly as for a Terminal. So it never reaches more than
//   the edges of the card it is on now, and nothing while it is on none (but notify and agent.*);
// - it is revoked (inactive, its token replaced) at once when the conversation is deleted, for good, and when its project
//   is closed (until it opens again) or removed;
// - its methods are an allowlist (ENGINE_METHODS, enforced by the pipe): no hooks, no invocation lifecycle, no raw keys,
//   no delivery resolution, no terminal creation, no note deletion;
// - agent.* (engine-children.ts) reaches only the agents this conversation's own agent started.
// Which conversations exist is main's own record (conversations.ts), never said by the renderer.
// The id and token are an HMAC of the conversation by a secret kept in userData, so the same one gets the same definition
// on every call and across restarts and moves (a different one would make the renderer send agent.update and reopen the
// agent). Whoever can read userData (the secret, or the engine's state.db) can act as it: that is the user's own account.
export const ENGINE_METHODS: ReadonlySet<string> = new Set([
  'list', 'send', 'status', 'check', 'notify',
  'note.read', 'note.write', 'note.edit', 'note.create',
  'component.list', 'component.read', 'component.send', 'component.act', 'component.act-status', 'component.actions',
  'file.list', 'file.info', 'file.read', 'file.comment.add', 'file.comment.list',
  'portal.list', 'portal.command',
  'agent.spawn', 'agent.ask', 'agent.status', 'agent.cancel'
])

// The installation's secret: 32 random bytes in hex, created once. An unreadable or malformed file is replaced (the
// agents then get new definitions once, as on a first run).
export function installationSecret(file: string): Buffer {
  try {
    const saved = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(saved)) return Buffer.from(saved, 'hex')
  } catch { /* First run. */ }
  const secret = randomBytes(32)
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 })
  return secret
}
// The conversation's session id (UUID-shaped, as STCORE_SESSION must be) and its token (64 hex, as the registry takes).
export function engineCredential(secret: Buffer, workspaceId: string, conversationId: string) {
  const mac = (purpose: string) => createHmac('sha256', secret).update(`stcore-engine-conversation\0${purpose}\0${workspaceId}\0${conversationId}`).digest()
  const raw = mac('session')
  raw[6] = (raw[6] & 0x0f) | 0x40; raw[8] = (raw[8] & 0x3f) | 0x80
  const hex = raw.subarray(0, 16).toString('hex')
  return { id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, token: mac('token').toString('hex') }
}

export type EngineAccessDeps = {
  registry: SessionRegistry
  secret: Buffer
  // Every conversation that may act now: not deleted, of an open project.
  conversations(): { id: string; workspaceId: string; engineAgent: string }[]
  // How to run `stcore mcp` (the external Node and the CLI's script), or undefined when either is missing.
  server(): { command: string; args: string[] } | undefined
}
export class EngineAccess {
  // Session id by conversation, of those granted by the last call.
  private granted = new Map<string, string>()
  constructor(private deps: EngineAccessDeps) {}
  // The servers, by the agent's name in the engine; what was granted before and is not now is revoked.
  grant(): Record<string, EngineMcpServer> {
    const server = this.deps.server()
    const result: Record<string, EngineMcpServer> = {}
    const kept = new Map<string, string>()
    for (const conversation of server ? this.deps.conversations() : []) {
      const { id, token } = engineCredential(this.deps.secret, conversation.workspaceId, conversation.id)
      this.deps.registry.engineCard(conversation.workspaceId, conversation, id, token)
      const credentials = this.deps.registry.credentials(id)
      result[conversation.engineAgent] = { type: 'stdio', command: server!.command, args: [...server!.args], env: transportEnvironment({ pipe: credentials.pipe, cliDirectory: '' }, credentials) }
      kept.set(conversation.id, id)
    }
    for (const [conversation, id] of this.granted) if (!kept.has(conversation)) this.revoke(id)
    this.granted = kept
    return result
  }
  // A deleted conversation: its credential ends now, not at the next grant.
  forget(conversation: string) {
    const id = this.granted.get(conversation)
    if (!id) return
    this.granted.delete(conversation)
    this.revoke(id)
  }
  // A project closed or removed: the credentials of its conversations end now, not when the renderer asks again.
  prune() {
    const live = new Set(this.deps.conversations().map(each => each.id))
    for (const conversation of [...this.granted.keys()]) if (!live.has(conversation)) this.forget(conversation)
  }
  close() { for (const id of this.granted.values()) this.revoke(id); this.granted.clear() }
  private revoke(id: string) { try { this.deps.registry.revoke(id) } catch { /* Already gone. */ } }
}

// Contrato 6.7: the agent cards linked by an edge to a component card's node, as dispatch targets next to the Terminals
// (components/exposed-view.ts dispatchTargets, same opaque id per instance and node), agentId being the session of the
// conversation the card shows (registry.engineSession). Their state is not known there: unknown.
export function engineDispatchTargets(layout: Pick<Layout, 'nodes' | 'edges'>, binding: { instance: string; nodeId: string }, session: (nodeId: string) => { id: string } | undefined) {
  const linked = new Set(layout.edges.flatMap(edge => edge.source === binding.nodeId ? [edge.target] : edge.target === binding.nodeId ? [edge.source] : []))
  return layout.nodes.flatMap(node => {
    const card = node.type === 'agent' && linked.has(node.id) ? session(node.id) : undefined
    if (!card) return []
    const label = (typeof node.data.title === 'string' && node.data.title ? node.data.title : 'Agente').slice(0, 80)
    return [{ id: createHash('sha256').update(`${binding.instance}:${node.id}`).digest('hex').slice(0, 24), nodeId: node.id, label, agentId: card.id, state: 'unknown' as const }]
  })
}
