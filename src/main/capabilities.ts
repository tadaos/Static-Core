// Capabilities granted through canvas connections (Plano §4.4, changed in L4.2): connecting in the UI authorizes every
// capability that applies to the pair, and the edge label narrows or revokes it. Only this renderer IPC path applies
// them; layout saves, the CLI and role frontmatter never do. Grants bind the live sessions of this run; removing the
// edge revokes.
import type { Store } from './store'
import type { Requests } from './requests'
import type { SessionRegistry } from './session-registry'

export const CAPABILITIES = ['ask', 'read-note', 'edit-note'] as const
export type Capability = typeof CAPABILITIES[number]
export type EdgeStatus = { granted: Capability[]; allowed: Capability[]; problem: string | null; binding: { originId:string; targetId:string } | null }
type Ends = { origin: string; target: string; allowed: Capability[] }

export function edgeCapabilities(store: Store, registry: SessionRegistry, requests: Requests) {
  const bindings = new Map<string, Ends>()
  registry.onRevoke(id => {
    // Never let a database cleanup error escape a registry/socket exit callback.
    try { requests.revokeSession(id) } catch { /* Shutdown may have already closed storage. */ }
    for (const [key,binding] of bindings) if(binding.origin===id || binding.target===id) bindings.delete(key)
  })
  const key = (workspace: string, edge: string) => `${workspace}:${edge}`
  const effective = (id: string) => registry.activeInvocation(id)?.id ?? id
  const live = (workspaceId: string, sessionId: unknown, role: string) => {
    let session
    try { session = registry.get(String(sessionId)) } catch { throw new Error(`Sessão de ${role} não existe nesta execução`) }
    if (!session.active) throw new Error(`Sessão de ${role} encerrada`)
    if (session.workspaceId !== workspaceId) throw new Error(`Sessão de ${role} pertence a outro workspace`)
    return registry.activeInvocation(session.id) ?? session
  }
  // requireLive=false still finds the ids to revoke after a session ended.
  function ends(workspaceId: string, edgeId: string, requireLive: boolean): Ends {
    const { layout } = store.workspace(workspaceId)
    const edge = layout.edges.find(edge => edge.id === edgeId)
    if (!edge) throw new Error('Conexão inexistente')
    if (layout.edges.some(other => other.id !== edgeId && other.source === edge.source && other.target === edge.target)) throw new Error('Há outra conexão entre os mesmos cards; remova a duplicata')
    const source = layout.nodes.find(node => node.id === edge.source), target = layout.nodes.find(node => node.id === edge.target)
    if (source?.type !== 'terminal' || !source.data.sessionId) throw new Error('A origem precisa ser um terminal')
    const origin = requireLive ? live(workspaceId, source.data.sessionId, 'origem').id : effective(String(source.data.sessionId))
    if (target?.type === 'note') return { origin, target: target.id, allowed: ['read-note', 'edit-note'] }
    if (target?.type === 'terminal' && target.data.sessionId) {
      if (!requireLive) return { origin, target: effective(String(target.data.sessionId)), allowed: ['ask'] }
      const session = live(workspaceId, target.data.sessionId, 'destino')
      // A plain shell never receives LLM requests.
      return { origin, target: session.id, allowed: session.provider === 'pwsh' && !session.rawPreset ? [] : ['ask'] }
    }
    throw new Error('O destino não aceita capabilities')
  }
  return {
    authorize(workspaceId: string, edgeId: string, selection: Capability[]): Capability[] {
      const { origin, target, allowed } = ends(workspaceId, edgeId, true)
      if (origin === target) throw new Error('Conexão para a própria sessão recusada')
      for (const capability of selection) if (!allowed.includes(capability)) throw new Error(`Capability ${capability} não se aplica a este destino`)
      const previous = bindings.get(key(workspaceId,edgeId))
      if(previous)requests.revoke(previous.origin,previous.target)
      requests.revoke(origin, target)
      for (const capability of new Set(selection)) requests.grant(origin, target, capability)
      bindings.set(key(workspaceId,edgeId),{origin,target,allowed})
      return CAPABILITIES.filter(capability => requests.permits(origin, target, capability))
    },
    revoke(workspaceId: string, edgeId: string) {
      const { origin, target } = bindings.get(key(workspaceId,edgeId)) ?? ends(workspaceId, edgeId, false)
      requests.revoke(origin, target)
      bindings.delete(key(workspaceId,edgeId))
    },
    status(workspaceId: string): Record<string, EdgeStatus> {
      return Object.fromEntries(store.workspace(workspaceId).layout.edges.map(edge => {
        try {
          const { origin, target, allowed } = ends(workspaceId, edge.id, true)
          const previous=bindings.get(key(workspaceId,edge.id))
          const binding=previous?.origin===origin && previous.target===target?{originId:origin,targetId:target}:null
          return [edge.id, { granted: CAPABILITIES.filter(capability => requests.permits(origin, target, capability)), allowed, binding, problem: allowed.length ? null : 'Shell comum não recebe pedidos' }]
        } catch (error) { return [edge.id, { granted: [], allowed: [], binding:null, problem: error instanceof Error ? error.message : String(error) }] }
      }))
    }
  }
}
