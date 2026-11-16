import { createHash, randomUUID } from 'node:crypto'
import {
  ComponentActionId, componentActionPlaceholders, type ComponentAction, type ComponentActionProposal, type ComponentActResult, type ComponentBinding
} from '../../../packages/protocol/components'

// v2 V2 (§6.4 §21, Trello v2 plan, decision 1): an agent's proposal of a declared action, recorded and nothing more.
// The host types the params against the live manifest, builds the path from the template and keeps an immutable
// proposal (canonical params, digest, idempotency key) as pending for 5 minutes. No request ever leaves here: approval
// and execution are V3. Memory only (the on-disk journal is V3, with execution); a restart drops the pending ones.
export const COMPONENT_ACTION_TTL = 5 * 60 * 1000
export const COMPONENT_ACTION_PENDING = 64
export type ComponentActionActor = { workspaceId: string, agentId: string, generation: number, name: string }
const INVALID = 'component_action_invalid'
const textOk = (value: string, max: number) => !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(value) && Buffer.byteLength(value) <= max
// The declared params in declaration order, each typed; an unknown, missing or ill-typed one is component_action_invalid.
export function canonicalParams(action: ComponentAction, input: Record<string, string | boolean>) {
  const declared = Object.keys(action.params)
  if (Object.keys(input).some(key => !Object.hasOwn(action.params, key))) throw new Error(INVALID)
  const params: Record<string, string | boolean> = {}
  for (const key of declared) {
    const spec = action.params[key]
    if (!Object.hasOwn(input, key)) throw new Error(INVALID)
    const raw = input[key]
    if (spec.type === 'bool') {
      if (typeof raw === 'boolean') params[key] = raw
      else if (raw === 'true' || raw === 'false') params[key] = raw === 'true'
      else throw new Error(INVALID)
      continue
    }
    if (typeof raw !== 'string') throw new Error(INVALID)
    if (spec.type === 'id' && !ComponentActionId.safeParse(raw).success) throw new Error(INVALID)
    if (spec.type === 'enum' && !spec.options.includes(raw)) throw new Error(INVALID)
    if (spec.type === 'text' && (!raw.trim() || !textOk(raw, spec.max))) throw new Error(INVALID)
    params[key] = raw
  }
  return params
}
// The template filled with id params only; the result must parse back to the same origin and exactly this path (no
// normalization, query or fragment), or the action is refused.
export function actionPath(action: ComponentAction, params: Record<string, string | boolean>) {
  const names = new Set(componentActionPlaceholders(action.path))
  const path = action.path.replace(/\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}/g, (_whole, key: string) => {
    const value = params[key]
    if (!names.has(key) || typeof value !== 'string' || !ComponentActionId.safeParse(value).success) throw new Error(INVALID)
    return value
  })
  let url: URL
  try { url = new URL(path, action.origin) } catch { throw new Error(INVALID) }
  if (url.origin !== action.origin || url.pathname !== path || url.search || url.hash || url.username || url.password) throw new Error(INVALID)
  return path
}
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export class ComponentActions {
  private proposals = new Map<string, ComponentActionProposal>()
  private byKey = new Map<string, string>()
  constructor(private deps: { now?: () => number, changed?: (workspaceId: string) => void } = {}) {}
  private now() { return (this.deps.now ?? Date.now)() }
  private sweep() {
    const now = this.now()
    for (const proposal of this.proposals.values()) if (proposal.state === 'pending' && proposal.expiresAt <= now) this.end(proposal, 'expired')
    // Ended ones are kept for listing until there are too many (oldest first).
    for (const [id, proposal] of this.proposals) {
      if (this.proposals.size <= COMPONENT_ACTION_PENDING * 4) break
      if (proposal.state !== 'pending') this.proposals.delete(id)
    }
  }
  private end(proposal: ComponentActionProposal, state: 'denied' | 'expired') {
    proposal.state = state
    if (this.byKey.get(proposal.idempotencyKey) === proposal.id) this.byKey.delete(proposal.idempotencyKey)
    this.deps.changed?.(proposal.target.workspaceId)
  }
  // binding is the live card instance the caller already authorized (edge, actor, generation, grant).
  propose(actor: ComponentActionActor, binding: ComponentBinding, action: ComponentAction, input: Record<string, string | boolean>): ComponentActResult {
    this.sweep()
    const params = canonicalParams(action, input)
    const path = actionPath(action, params)
    const target = { workspaceId: binding.workspaceId, nodeId: binding.nodeId, componentId: binding.componentId, manifestHash: binding.manifestHash, instance: binding.instance, generation: binding.generation }
    const described = { action: { key: action.key, label: action.label, method: action.method, origin: action.origin, path }, params }
    const digest = sha({ target: { ...target, instance: undefined, generation: undefined }, ...described })
    const idempotencyKey = sha({ digest, agentId: actor.agentId, generation: actor.generation, instance: binding.instance, instanceGeneration: binding.generation })
    const known = this.byKey.get(idempotencyKey)
    const existing = known ? this.proposals.get(known) : undefined
    if (existing?.state === 'pending') return { id: existing.id, state: existing.state, digest, duplicate: true, sent: false }
    if ([...this.proposals.values()].filter(each => each.state === 'pending' && each.target.workspaceId === binding.workspaceId).length >= COMPONENT_ACTION_PENDING) throw new Error('component_limit_exceeded')
    const now = this.now()
    const proposal: ComponentActionProposal = Object.freeze({
      id: randomUUID(), createdAt: now, expiresAt: now + COMPONENT_ACTION_TTL,
      actor: Object.freeze({ agentId: actor.agentId, generation: actor.generation, name: actor.name }), target: Object.freeze(target),
      action: Object.freeze(described.action), params: Object.freeze(params), digest, idempotencyKey
    }) as ComponentActionProposal
    // Only state changes: a shallow copy with a writable state over the frozen parts.
    const stored = { ...proposal, state: 'pending' as const } as ComponentActionProposal
    this.proposals.set(stored.id, stored)
    this.byKey.set(idempotencyKey, stored.id)
    this.deps.changed?.(binding.workspaceId)
    return { id: stored.id, state: stored.state, digest, duplicate: false, sent: false }
  }
  // The user's view (host IPC) of one workspace; an agent sees only its own (by agentId).
  list(workspaceId: string, agentId?: string): ComponentActionProposal[] {
    this.sweep()
    return [...this.proposals.values()].filter(each => each.target.workspaceId === workspaceId && (agentId === undefined || each.actor.agentId === agentId)).map(each => ({ ...each }))
  }
  // The user's Negar (host IPC). Only a pending one of that workspace; anything else is component_action_unknown.
  deny(workspaceId: string, id: string) {
    this.sweep()
    const proposal = this.proposals.get(id)
    if (!proposal || proposal.target.workspaceId !== workspaceId || proposal.state !== 'pending') throw new Error('component_action_unknown')
    this.end(proposal, 'denied')
    return { id, state: proposal.state }
  }
  // A grant revoked, a package changed or an instance gone: the matching pending proposals end as denied.
  invalidate(match: (proposal: ComponentActionProposal) => boolean) {
    for (const proposal of this.proposals.values()) if (proposal.state === 'pending' && match(proposal)) this.end(proposal, 'denied')
  }
}
