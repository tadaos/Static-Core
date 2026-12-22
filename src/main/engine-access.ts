import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { EngineMcpServer, Layout } from '../../packages/protocol'
import type { SessionRegistry } from './session-registry'
import { transportEnvironment } from './transport'

// Contrato 6.7, Servidor MCP stcore: each agent card of the engine gets an MCP server named `stcore` (the stcore CLI
// run as `stcore mcp`), with a credential of its own on this instance's pipe. The engine writes a server's env in
// clear text into its state.db, so the credential is made to be worth little anywhere else:
// - it is a session of this app's registry only, checked by the pipe of this instance (its userData has the secret);
// - it names one card (workspace + node): connections.ts reads that node's edges in the saved layout on every check,
//   exactly as for a Terminal, so it never reaches more than the card's edges do, and nothing once the node is gone;
// - a card left out of a call is revoked (inactive, its token replaced) until a later call names it again;
// - its methods are an allowlist (ENGINE_METHODS, enforced by the pipe): no hooks, no invocation lifecycle, no raw keys,
//   no delivery resolution, no terminal creation, no note deletion;
// - agent.* (engine-children.ts) reaches only the agents this card's own agent started.
// The id and token are an HMAC of the card by a secret kept in userData, so the same card gets the same definition on
// every call and across restarts (a different one would make the renderer send agent.update and reopen the agent).
// Whoever can read userData (the secret, or the engine's state.db) can act as the card: that is the user's own account.
export const ENGINE_METHODS: ReadonlySet<string> = new Set([
  'list', 'send', 'status', 'check', 'notify',
  'note.read', 'note.write', 'note.edit', 'note.create',
  'component.list', 'component.read', 'component.send', 'component.act', 'component.act-status', 'component.actions',
  'file.list', 'file.info', 'file.read', 'file.comment.add', 'file.comment.list',
  'portal.list', 'portal.command',
  'agent.spawn', 'agent.ask', 'agent.status', 'agent.cancel'
])
export const EngineAccessInput = z.object({ agents: z.array(z.object({ name: z.string().regex(/^[\w-]{1,64}$/), workspace: z.string().uuid(), node: z.string().uuid() }).strict()).max(1000) }).strict()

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
// The card's session id (UUID-shaped, as STCORE_SESSION must be) and its token (64 hex, as the registry takes).
export function engineCredential(secret: Buffer, workspaceId: string, nodeId: string) {
  const mac = (purpose: string) => createHmac('sha256', secret).update(`stcore-engine-card\0${purpose}\0${workspaceId}\0${nodeId}`).digest()
  const raw = mac('session')
  raw[6] = (raw[6] & 0x0f) | 0x40; raw[8] = (raw[8] & 0x3f) | 0x80
  const hex = raw.subarray(0, 16).toString('hex')
  return { id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, token: mac('token').toString('hex') }
}

export type EngineAccessDeps = {
  registry: SessionRegistry
  secret: Buffer
  // An open workspace of this store (a closed or unknown one gets no server).
  workspaceOpen(workspaceId: string): boolean
  // How to run `stcore mcp` (the external Node and the CLI's script), or undefined when either is missing.
  server(): { command: string; args: string[] } | undefined
}
export class EngineAccess {
  // Session id → card key, of the cards granted by the last call.
  private granted = new Map<string, string>()
  constructor(private deps: EngineAccessDeps) {}
  grant(input: unknown): Record<string, EngineMcpServer> {
    const { agents } = EngineAccessInput.parse(input)
    const server = this.deps.server()
    const result: Record<string, EngineMcpServer> = {}
    const kept = new Map<string, string>(), keys = new Set<string>()
    for (const agent of server ? agents : []) {
      const key = `${agent.workspace}:${agent.node}`
      // A name or a card given twice: the first one only.
      if (Object.hasOwn(result, agent.name) || keys.has(key)) continue
      let open = false
      try { open = this.deps.workspaceOpen(agent.workspace) } catch { /* Unknown workspace. */ }
      if (!open) continue
      const { id, token } = engineCredential(this.deps.secret, agent.workspace, agent.node)
      this.deps.registry.engineCard(agent.workspace, agent.node, id, token)
      const credentials = this.deps.registry.credentials(id)
      result[agent.name] = { type: 'stdio', command: server!.command, args: [...server!.args], env: transportEnvironment({ pipe: credentials.pipe, cliDirectory: '' }, credentials) }
      kept.set(id, key); keys.add(key)
    }
    for (const id of this.granted.keys()) if (!kept.has(id)) this.revoke(id)
    this.granted = kept
    return result
  }
  close() { for (const id of this.granted.keys()) this.revoke(id); this.granted.clear() }
  private revoke(id: string) { try { this.deps.registry.revoke(id) } catch { /* Already gone. */ } }
}

// Contrato 6.7: the agent cards linked by an edge to a component card's node, as dispatch targets next to the Terminals
// (components/exposed-view.ts dispatchTargets, same opaque id per instance and node), agentId being the card's session
// (session: registry.engineSession). Their state is not known there: unknown.
export function engineDispatchTargets(layout: Pick<Layout, 'nodes' | 'edges'>, binding: { instance: string; nodeId: string }, session: (nodeId: string) => { id: string } | undefined) {
  const linked = new Set(layout.edges.flatMap(edge => edge.source === binding.nodeId ? [edge.target] : edge.target === binding.nodeId ? [edge.source] : []))
  return layout.nodes.flatMap(node => {
    const card = node.type === 'agent' && linked.has(node.id) ? session(node.id) : undefined
    if (!card) return []
    const label = (typeof node.data.title === 'string' && node.data.title ? node.data.title : 'Agente').slice(0, 80)
    return [{ id: createHash('sha256').update(`${binding.instance}:${node.id}`).digest('hex').slice(0, 24), nodeId: node.id, label, agentId: card.id, state: 'unknown' as const }]
  })
}
