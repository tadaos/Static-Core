// Capabilities granted through canvas connections (Plano §4.4, changed in L4.2): connecting in the UI authorizes every
// capability that applies to the pair, and the edge label narrows or revokes it. Main rebinds remembered selections
// when agents or Portal generations change, without a new dialogue (5.30b). The CLI and role frontmatter cannot
// change the selection. Grants bind current identities; removing the edge revokes.
import type { Store } from './store'
import type { Requests } from './requests'
import type { SessionRegistry } from './session-registry'
import { PortalGrantConfirmation, type PortalBinding, type PortalNode } from '../../packages/protocol/portal'
import type { PortalInvalidation } from './portal/lifecycle'
import { LayoutSchema, type Layout } from '../../packages/protocol'

export const CAPABILITIES = ['ask', 'read-note', 'edit-note', 'portal'] as const
export type Capability = typeof CAPABILITIES[number]
export type EdgeStatus = { granted: Capability[]; allowed: Capability[]; problem: string | null; binding: { originId:string; targetId:string } | null; portal?: { originId: string; originGeneration: number; binding: PortalBinding } }
type Ends = { origin: string; target: string; allowed: Capability[]; portal?: PortalBinding; originGeneration?: number }
export type PortalCapabilitiesHost = {
  binding(node: PortalNode): PortalBinding | undefined
  onInvalidate(listener: (binding: PortalBinding, context: PortalInvalidation) => void): () => void
  onChange?(listener: (node: PortalNode) => void): () => void
  grantChanged?(node: PortalNode, hasGrant: boolean): void
}
const samePortal = (a: PortalBinding | undefined, b: PortalBinding | undefined) => !!a && !!b && a.workspaceId === b.workspaceId && a.portalId === b.portalId && a.instance === b.instance && a.generation === b.generation

export function edgeCapabilities(store: Store, registry: SessionRegistry, requests: Requests, portals?: PortalCapabilitiesHost) {
  const bindings = new Map<string, Ends>()
  const seenPortals = new Map<string, PortalBinding>()
  const portalRevokeListeners = new Set<(node: PortalNode, owner?: object) => void>()
  const portalLayouts = new Map<string, { serialized: string; layout: Layout }>()
  // Read the persisted revision on every guard; only parsing/index resolution is cached.
  // A layout save/removal must take effect during an in-flight command too.
  const portalLayout = (workspaceId: string): Layout => {
    const row = store.db.prepare('SELECT layout,closed FROM workspaces WHERE id=?').get(workspaceId) as { layout: string; closed: number } | undefined
    if (!row || row.closed) {
      portalLayouts.delete(workspaceId)
      throw new Error('portal_forbidden')
    }
    const cached = portalLayouts.get(workspaceId)
    if (cached?.serialized === row.layout) return cached.layout
    const layout = LayoutSchema.parse(JSON.parse(row.layout))
    portalLayouts.set(workspaceId, { serialized: row.layout, layout })
    return layout
  }
  const notify = (binding: Ends, owner?: object) => {
    if (!binding.portal) return
    const node = { workspaceId: binding.portal.workspaceId, portalId: binding.portal.portalId }
    for (const listener of portalRevokeListeners) {
      try { listener(node, owner) } catch { /* Revocation cannot escape a registry callback. */ }
    }
    try { portals?.grantChanged?.(node, [...bindings.values()].some(value => samePortal(value.portal, portals.binding(node)) && requests.permits(value.origin, value.target, 'portal'))) } catch { /* UI observer only. */ }
  }
  portals?.onInvalidate((portal, context) => {
    for (const [key, binding] of bindings) {
      if (!samePortal(binding.portal, portal)) continue
      bindings.delete(key)
      try { requests.revoke(binding.origin, binding.target) } finally { notify(binding, context.owner) }
    }
  })
  registry.onRevoke(id => {
    // Never let a database cleanup error escape a registry/socket exit callback.
    try { requests.revokeSession(id) } catch { /* Shutdown may have already closed storage. */ }
    for (const [key,binding] of bindings) if(binding.origin===id || binding.target===id) {
      bindings.delete(key)
      notify(binding)
    }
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
  function ends(workspaceId: string, edgeId: string, requireLive: boolean, layout = store.workspace(workspaceId).layout): Ends {
    const edge = layout.edges.find(edge => edge.id === edgeId)
    if (!edge) throw new Error('Conexão inexistente')
    if (layout.edges.some(other => other.id !== edgeId && other.source === edge.source && other.target === edge.target)) throw new Error('Há outra conexão entre os mesmos cards; remova a duplicata')
    const source = layout.nodes.find(node => node.id === edge.source), target = layout.nodes.find(node => node.id === edge.target)
    if (source?.type !== 'terminal' || !source.data.sessionId) throw new Error('A origem precisa ser um terminal')
    const origin = requireLive ? live(workspaceId, source.data.sessionId, 'origem').id : effective(String(source.data.sessionId))
    if (target?.type === 'portal') {
      const portal = portals?.binding({ workspaceId, portalId: target.id })
      if (!portal) throw new Error('portal_not_ready')
      return { origin, target: target.id, allowed: ['portal'], portal: { ...portal }, originGeneration: registry.get(origin).generation }
    }
    if (target?.type === 'note') return { origin, target: target.id, allowed: ['read-note', 'edit-note'] }
    if (target?.type === 'terminal' && target.data.sessionId) {
      if (!requireLive) return { origin, target: effective(String(target.data.sessionId)), allowed: ['ask'] }
      const session = live(workspaceId, target.data.sessionId, 'destino')
      // A plain shell never receives LLM requests.
      return { origin, target: session.id, allowed: session.provider === 'pwsh' && !session.rawPreset ? [] : ['ask'] }
    }
    throw new Error('O destino não aceita capabilities')
  }
  const api = {
    authorize(workspaceId: string, edgeId: string, selection: Capability[], confirmation?: PortalGrantConfirmation): Capability[] {
      const resolved = ends(workspaceId, edgeId, true)
      const { origin, target, allowed } = resolved
      // Optional legacy identity proof remains checked when supplied, but never
      // gates the user's remembered edge or automatic rebinding.
      if (selection.includes('portal') && confirmation !== undefined) {
        const proof = PortalGrantConfirmation.safeParse(confirmation)
        if (!proof.success) throw new Error('portal_confirmation_required')
        if (proof.data.originId !== origin || proof.data.originGeneration !== resolved.originGeneration) throw new Error('agent_changed')
        if (!samePortal(proof.data.binding, resolved.portal)) throw new Error('portal_generation_changed')
      }
      if (origin === target) throw new Error('Conexão para a própria sessão recusada')
      for (const capability of selection) if (!allowed.includes(capability)) throw new Error(`Capability ${capability} não se aplica a este destino`)
      const previous = bindings.get(key(workspaceId,edgeId))
      if(previous) {
        requests.revoke(previous.origin,previous.target)
        notify(previous)
      }
      requests.revoke(origin, target)
      for (const capability of new Set(selection)) requests.grant(origin, target, capability)
      bindings.set(key(workspaceId,edgeId),resolved)
      if (resolved.portal) seenPortals.set(`${workspaceId}:${target}`, {...resolved.portal})
      if (resolved.portal) portals?.grantChanged?.({ workspaceId, portalId: target }, selection.includes('portal') || [...bindings.values()].some(value => value.portal?.portalId === target && requests.permits(value.origin, target, 'portal')))
      return CAPABILITIES.filter(capability => requests.permits(origin, target, capability))
    },
    revoke(workspaceId: string, edgeId: string) {
      const resolved = bindings.get(key(workspaceId,edgeId)) ?? ends(workspaceId, edgeId, false)
      const { origin, target } = resolved
      requests.revoke(origin, target)
      bindings.delete(key(workspaceId,edgeId))
      notify(resolved)
    },
    onPortalRevoke(listener: (node: PortalNode, owner?: object) => void) {
      portalRevokeListeners.add(listener)
      return () => { portalRevokeListeners.delete(listener) }
    },
    permitsPortal(actor: { workspaceId: string; agentId: string; generation: number }, portal: PortalBinding): boolean {
      const session = registry.list(actor.workspaceId).find(session => session.id === actor.agentId)
      if (!session?.active || session.generation !== actor.generation || actor.workspaceId !== portal.workspaceId) return false
      if (!samePortal(portals?.binding({ workspaceId: portal.workspaceId, portalId: portal.portalId }), portal)) return false
      let layout: Layout
      try {
        layout = portalLayout(actor.workspaceId)
      } catch {
        return false
      }
      return [...bindings].some(([edgeKey, binding]) => {
        if (binding.origin !== actor.agentId || binding.originGeneration !== actor.generation || !samePortal(binding.portal, portal) || !requests.permits(actor.agentId, portal.portalId, 'portal')) return false
        try {
          const current = ends(actor.workspaceId, edgeKey.slice(actor.workspaceId.length + 1), true, layout)
          return current.origin === actor.agentId && samePortal(current.portal, portal)
        } catch { return false }
      })
    },
    revokePortalNode(node: PortalNode): void {
      let failed = false
      for (const [key, binding] of bindings) {
        if (binding.portal?.workspaceId !== node.workspaceId || binding.portal.portalId !== node.portalId) continue
        bindings.delete(key)
        try { requests.revoke(binding.origin, binding.target) } catch { failed = true }
        notify(binding)
      }
      if (failed) throw new Error('portal_transport_failed')
    },
    status(workspaceId: string): Record<string, EdgeStatus> {
      return Object.fromEntries(store.workspace(workspaceId).layout.edges.map(edge => {
        try {
          const resolved = ends(workspaceId, edge.id, true)
          const { origin, target, allowed } = resolved
          const previous=bindings.get(key(workspaceId,edge.id))
          const matches = previous?.origin === origin && previous.target === target && (!resolved.portal || samePortal(previous.portal, resolved.portal) && previous.originGeneration === resolved.originGeneration)
          const binding=matches?{originId:origin,targetId:target}:null
          return [edge.id, { granted: CAPABILITIES.filter(capability => (!resolved.portal || matches) && requests.permits(origin, target, capability)), allowed, binding, ...(resolved.portal ? { portal: { originId: origin, originGeneration: resolved.originGeneration!, binding: resolved.portal } } : {}), problem: allowed.length ? null : 'Shell comum não recebe pedidos' }]
        } catch (error) { return [edge.id, { granted: [], allowed: [], binding:null, problem: error instanceof Error ? error.message : String(error) }] }
      }))
    }
  }
  portals?.onChange?.(node => {
    const current = portals.binding(node)
    if (!current) return
    const nodeKey = `${node.workspaceId}:${node.portalId}`
    if (samePortal(seenPortals.get(nodeKey), current)) return
    seenPortals.set(nodeKey, {...current})
    // Only a new instance/generation rebinds. An explicit revoke/interrupt in
    // this generation is never undone by an unrelated progress event.
    try {
      const layout = portalLayout(node.workspaceId)
      for (const edge of layout.edges) {
        if (edge.target !== node.portalId || !edge.data?.capabilities.includes('portal')) continue
        try { api.authorize(node.workspaceId, edge.id, ['portal']) } catch { /* Source not alive yet; startup regrants it. */ }
      }
    } catch { /* Closed/removed workspace has no grant. */ }
  })
  return api
}
