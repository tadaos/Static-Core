import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import {
  actionScopes, type ComponentActionScope, COMPONENT_DISPATCH_BYTES, COMPONENT_NOTE_APPEND_BYTES, ComponentActionId, componentActionPlaceholders, type ComponentAction, type ComponentActionProposal, type ComponentActionState, type ComponentActResult, type ComponentBinding
} from '../../../packages/protocol/components'
import { ActionGrants, ownField } from './action-grants'
import type { ComponentFetch } from './http'

// v2 V2/V3 (§6.4 §21 §22, Trello v2 plan, decision 1): proposals of declared actions, the user's single-use approval
// and the execution. The host types the params against the live manifest, builds the path from the template and keeps
// an immutable proposal (canonical params, digest) pending for 5 minutes. A journal row (no token, no text param) is
// written at the proposal and moved to sending, in the same synchronous stretch as the last revalidation and the
// consumption of the approval, before the first await (the network). At boot sending becomes uncertain and pending
// expired. No automatic retry ever.
export const COMPONENT_ACTION_TTL = 5 * 60 * 1000
export const COMPONENT_ACTION_PENDING = 64
// Pending per card (the band is FIFO, one at a time): a component cannot flood its card with bands.
export const COMPONENT_ACTION_CARD_PENDING = 8
export const COMPONENT_ACTION_TIMEOUT = 15000
// v2 V5: how long a dispatch may wait in the agent's queue before its receipt says uncertain.
export const COMPONENT_DISPATCH_WAIT = 10 * 60 * 1000
// Journal retention: at most this many rows per workspace, none older than 7 days (final ones only are pruned).
export const COMPONENT_ACTION_JOURNAL_ROWS = 500
export const COMPONENT_ACTION_JOURNAL_AGE = 7 * 24 * 3600 * 1000
export type ComponentActionActor = { kind: 'agent', workspaceId: string, agentId: string, generation: number, name: string } | { kind: 'user', workspaceId: string }
const isoDate = z.union([z.iso.date(), z.iso.datetime({ offset: true })])
const INVALID = 'component_action_invalid'
// No C0/C1 control (besides \n) and no format character (bidi overrides, zero width): the band shows the exact text.
const textOk = (value: string, max: number) => !/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && Buffer.byteLength(value) <= max
// The declared params in declaration order, each typed; an unknown, missing or ill-typed one is component_action_invalid.
export function canonicalParams(action: ComponentAction, input: ComponentActionProposal['params']) {
  const declared = Object.keys(action.params)
  if (Object.keys(input).some(key => !Object.hasOwn(action.params, key))) throw new Error(INVALID)
  const params: ComponentActionProposal['params'] = {}
  for (const key of declared) {
    const spec = action.params[key]
    if (!Object.hasOwn(input, key)) {
      if (spec.optional) continue
      throw new Error(INVALID)
    }
    const raw = input[key]
    if (spec.type === 'bool') {
      if (typeof raw === 'boolean') params[key] = raw
      else if (raw === 'true' || raw === 'false') params[key] = raw === 'true'
      else throw new Error(INVALID)
      continue
    }
    if (spec.type === 'position') {
      if (raw === 'top' || raw === 'bottom') params[key] = raw
      else {
        if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw))) throw new Error(INVALID)
        const position = Number(raw)
        if (!Number.isFinite(position) || position < 0) throw new Error(INVALID)
        params[key] = position
      }
      continue
    }
    if (typeof raw !== 'string') throw new Error(INVALID)
    if (spec.type === 'date' && raw !== '' && !isoDate.safeParse(raw).success) throw new Error(INVALID)
    if (spec.type === 'id' && !ComponentActionId.safeParse(raw).success) throw new Error(INVALID)
    if (spec.type === 'enum' && !spec.options.includes(raw)) throw new Error(INVALID)
    if (spec.type === 'text' && ((!raw.trim() && !(spec.allowEmpty && raw === '')) || !textOk(raw, spec.max))) throw new Error(INVALID)
    params[key] = raw
  }
  return params
}
// The template filled with id params only; the result must parse back to the same origin and exactly this path (no
// normalization, query or fragment), or the action is refused.
export function actionPath(action: ComponentAction, params: ComponentActionProposal['params'], template = action.path) {
  const names = new Set(componentActionPlaceholders(template))
  const path = template.replace(/\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}/g, (_whole, key: string) => {
    const value = params[key]
    if (!names.has(key) || typeof value !== 'string' || !ComponentActionId.safeParse(value).success) throw new Error(INVALID)
    return value
  })
  let url: URL
  try { url = new URL(path, action.origin) } catch { throw new Error(INVALID) }
  if (url.origin !== action.origin || url.pathname !== path || url.search || url.hash || url.username || url.password) throw new Error(INVALID)
  return path
}
// Only present body parameters are serialized. Explicit empty and false values survive.
export function actionBody(action: ComponentAction, params: ComponentActionProposal['params']) {
  const inPath = new Set(componentActionPlaceholders(action.path))
  return Object.fromEntries(Object.entries(params)
    .filter(([key]) => !inPath.has(key) && action.params[key].in !== 'query')
    .map(([key, value]) => [action.params[key].name ?? key, value]))
}
function actionQuery(action: ComponentAction, params: ComponentActionProposal['params']) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (action.params[key].in === 'query') query.set(action.params[key].name ?? key, String(value))
  }
  return query.toString()
}
async function readJsonBody(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit || signal.aborted) { await reader.cancel(); throw new Error() }
      chunks.push(chunk.value)
    }
  } finally { reader.releaseLock() }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const actorKey = (actor: ComponentActionActor, nodeId: string) => actor.kind === 'agent' ? `agent:${actor.agentId}` : `user:${nodeId}`
const FINAL: ReadonlySet<ComponentActionState> = new Set(['denied', 'expired', 'confirmed', 'rejected', 'failed_unsent', 'uncertain'])
type Row = { id: string, workspace_id: string, node_id: string, actor: string, request_id: string, digest: string, action_key: string, state: ComponentActionState, status: number | null, code: string | null, updated_at: number }
// A pending proposal in memory: the only place its params live (the journal never has them), with the binding and the
// context (credential, settings and storage versions) it was made against.
type Kind = 'http' | 'dispatch' | 'note'
type Entry = { direct: boolean, preflight: boolean, controller?: AbortController, proposal: ComponentActionProposal, binding: ComponentBinding, action: ComponentAction, actor: ComponentActionActor, context: string, kind: Kind, recipient?: string }
export type ComponentDispatchOutcome = 'delivered' | 'not_sent' | 'uncertain'
export type ComponentActionsDeps = {
  db: DatabaseSync
  now?: () => number
  // A pending one appeared or ended, or a receipt changed (the renderer's bands, the component's on('actions')).
  changed?: (workspaceId: string, nodeId: string) => void
  // Synchronous, right before the send: null when the proposal still holds (the live instance is this very binding,
  // the grants, and for an agent the live actor of this generation with its edge); else a closed code.
  check?: (entry: { binding: ComponentBinding, action: ComponentAction, actor: ComponentActionActor, kind: Kind, recipient?: string }) => string | null
  // v2 V6: appends text to the end of the recipient note, synchronously (read, then the note's revision CAS; a
  // conflict re-reads and appends to the newest content: never replaces). 'full' when it would pass the note limit.
  appendNote?: (binding: ComponentBinding, recipient: string, text: string) => 'appended' | 'full' | 'gone'
  // v2 V5: the host's message delivery to the agent of the recipient node, deduplicated by requestId. Its synchronous
  // part enqueues (after the journal's 'sending'); it resolves when the delivery is known.
  dispatch?: (binding: ComponentBinding, recipient: string, text: string, requestId: string, signal: AbortSignal) => Promise<ComponentDispatchOutcome>
  // The versions of what the proposal depends on (the write credential, the settings and the storage of the
  // component in the workspace). Any change between proposal and send refuses it.
  context?: (binding: ComponentBinding, action: ComponentAction) => string
  // The write secret's header for this action's origin, or undefined when there is none (failed_unsent).
  secret?: (binding: ComponentBinding, action: ComponentAction) => { header: string, value: string } | undefined
  storageValue?: (binding: ComponentBinding, key: string) => unknown
  fetch?: ComponentFetch
  dispatchWait?: number
  // http.request's destination policy (ComponentHttp.destination): rejects with a closed code. Absent: nothing is sent.
  destination?: (binding: ComponentBinding, url: string, signal: AbortSignal) => Promise<unknown>
  timeout?: number
}
export class ComponentActions {
  private entries = new Map<string, Entry>()
  // Approvals in progress (between Aprovar and the send: the destination check awaits DNS).
  private approving = new Set<string>()
  // Returned data is transient. Only a replay by the same live caller can retrieve it after a manual approval.
  private bodies = new Map<string, { body: unknown, entry: Entry, expires: number }>()
  readonly grants: ActionGrants
  constructor(private deps: ComponentActionsDeps) {
    this.grants = new ActionGrants(deps.db, deps.storageValue, deps.context)
    const now = this.now()
    // Boot: a send that never got its answer recorded is uncertain; an unapproved proposal is gone with its params.
    deps.db.prepare("UPDATE component_action_journal SET state='uncertain',code='component_action_interrupted',updated_at=? WHERE state='sending'").run(now)
    // A direct run is journaled 'pending' (not on the band) until the last revalidation, right before the send: a restart
    // before that point means nothing was sent.
    deps.db.prepare("UPDATE component_action_journal SET state='failed_unsent',code='component_action_interrupted',updated_at=? WHERE state='pending' AND direct=1").run(now)
    deps.db.prepare("UPDATE component_action_journal SET state='expired',updated_at=? WHERE state='pending'").run(now)
    this.prune()
  }
  // The wiring adds what exists only later (the bridge's live instances, the agents' edges, the renderer's push).
  configure(more: Pick<ComponentActionsDeps, 'check' | 'changed' | 'dispatch' | 'appendNote'>) { Object.assign(this.deps, more) }
  private now() { return (this.deps.now ?? Date.now)() }
  private prune() {
    const now = this.now()
    const final = [...FINAL].map(state => `'${state}'`).join(',')
    this.deps.db.prepare(`DELETE FROM component_action_journal WHERE state IN (${final}) AND updated_at < ?`).run(now - COMPONENT_ACTION_JOURNAL_AGE)
    this.deps.db.prepare(`DELETE FROM component_action_journal WHERE state IN (${final}) AND (direct=0 OR created_at <= ?) AND id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY updated_at DESC) AS n FROM component_action_journal) WHERE n > ?)`).run(now - 60000, COMPONENT_ACTION_JOURNAL_ROWS)
  }
  private row(workspaceId: string, actor: string, requestId: string) {
    return this.deps.db.prepare('SELECT * FROM component_action_journal WHERE workspace_id=? AND actor=? AND request_id=?').get(workspaceId, actor, requestId) as Row | undefined
  }
  private receipt(row: Row, duplicate = false): ComponentActResult {
    // A direct run still checking scope and destination reads as 'sending', never as awaiting approval.
    const state = row.state === 'pending' && Number((row as { direct?: number }).direct) === 1 ? 'sending' : row.state
    return { id: row.id, requestId: row.request_id, action: row.action_key, actorKind: row.actor.startsWith('agent:') ? 'agent' : 'component', state, digest: row.digest, duplicate, status: row.status, code: row.code }
  }
  private set(entry: Entry, state: ComponentActionState, status: number | null = null, code: string | null = null) {
    const proposal = entry.proposal
    if (entry.preflight && FINAL.has(state)) entry.controller?.abort()
    entry.preflight = false
    proposal.state = state
    proposal.status = status
    proposal.code = code
    this.deps.db.prepare('UPDATE component_action_journal SET state=?,status=?,code=?,updated_at=? WHERE id=?').run(state, status, code, this.now(), proposal.id)
    if (FINAL.has(state)) this.entries.delete(proposal.id)
    this.deps.changed?.(proposal.target.workspaceId, proposal.target.nodeId)
  }
  private sweep() {
    const now = this.now()
    for (const entry of [...this.entries.values()]) if (entry.proposal.state === 'pending' && entry.proposal.expiresAt <= now) this.set(entry, 'expired')
  }
  // binding is the live card instance the caller already authorized (edge, actor, generation, grant).
  propose(actor: ComponentActionActor, binding: ComponentBinding, action: ComponentAction, requestId: string, input: ComponentActionProposal['params']) {
    const result = this.record(actor, binding, action, requestId, input, 'http')
    const live = this.entries.get(result.id)
    if (!result.duplicate && live?.direct) return this.execute(live)
    return result
  }
  private record(actor: ComponentActionActor, binding: ComponentBinding, action: ComponentAction, requestId: string, input: ComponentActionProposal['params'], kind: Kind, recipient?: { nodeId: string, label: string }): ComponentActResult {
    this.sweep()
    const params = canonicalParams(action, input)
    const path = actionPath(action, params)
    const target = { workspaceId: binding.workspaceId, nodeId: binding.nodeId, componentId: binding.componentId, manifestHash: binding.manifestHash, instance: binding.instance, generation: binding.generation }
    const described = { method: action.method, origin: action.origin, path, key: action.key }
    const query = actionQuery(action, params)
    const requestPath = query ? path + '?' + query : path
    const body = action.method === 'DELETE' ? null : actionBody(action, params)
    const identity = { workspaceId: target.workspaceId, nodeId: target.nodeId, componentId: target.componentId, manifestHash: target.manifestHash, action: described, params, kind }
    const digest = sha({ ...identity, query, body })
    const who = actorKey(actor, binding.nodeId)
    // Idempotency: (workspace, actor, requestId). The same digest is the same receipt in any state, also after the send
    // or a restart; another digest under the same requestId is refused.
    const known = this.row(binding.workspaceId, who, requestId)
    if (known) {
      if (known.digest !== digest) {
        // Receipts persisted before W1 used the same manifest hash and canonical params.
        if (known.digest !== sha(identity)) throw new Error('component_action_conflict')
      }
      this.sweep()
      const repeated = this.receipt(this.row(binding.workspaceId, who, requestId)!, true)
      const cached = this.bodies.get(known.id)
      if (cached && cached.expires > this.now() && cached.entry.binding.instance === binding.instance
        && cached.entry.actor.kind === actor.kind && (actor.kind !== 'agent' || cached.entry.actor.kind === 'agent' && actor.generation === cached.entry.actor.generation)
        && this.canReturnBody(cached.entry)) repeated.body = cached.body
      return repeated
    }
    const direct = kind === 'http' && this.grants.permits(binding, action, actor.kind === 'agent' ? 'agent' : 'component')
    if (direct) {
      const counts = this.deps.db.prepare('SELECT COUNT(*) FILTER (WHERE actor=?) AS by_actor, COUNT(*) FILTER (WHERE node_id=?) AS by_node FROM component_action_journal WHERE workspace_id=? AND direct=1 AND created_at>?')
        .get(who, binding.nodeId, binding.workspaceId, this.now() - 60000)!
      if (Number(counts.by_actor) >= 30 || Number(counts.by_node) >= 60) throw new Error('component_limit_exceeded')
    }
    const pending = [...this.entries.values()].filter(each => !each.direct && each.proposal.state === 'pending' && each.proposal.target.workspaceId === binding.workspaceId)
    if (!direct && (pending.length >= COMPONENT_ACTION_PENDING || pending.filter(each => each.proposal.target.nodeId === binding.nodeId).length >= COMPONENT_ACTION_CARD_PENDING)) throw new Error('component_limit_exceeded')
    const context = this.deps.context?.(binding, action) ?? ''
    const now = this.now()
    const proposal: ComponentActionProposal = {
      id: randomUUID(), requestId, state: 'pending', createdAt: now, expiresAt: now + COMPONENT_ACTION_TTL,
      actor: Object.freeze(actor.kind === 'agent' ? { kind: 'agent' as const, agentId: actor.agentId, generation: actor.generation, name: actor.name } : { kind: 'user' as const }),
      target: Object.freeze(target), action: Object.freeze({ key: action.key, label: action.label, method: action.method, origin: action.origin, path: requestPath }),
      params: Object.freeze(params), labels: Object.freeze(Object.fromEntries(Object.entries(action.params).map(([key, spec]) => [key, { label: spec.label, type: spec.type }]))),
      digest, status: null, code: null, kind, ...(recipient ? { recipient: recipient.label } : {})
    }
    this.deps.db.prepare('INSERT INTO component_action_journal(id,workspace_id,component_id,node_id,actor,request_id,digest,action_key,method,origin,path,state,status,code,created_at,updated_at,direct) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,?)')
      .run(proposal.id, target.workspaceId, target.componentId, target.nodeId, who, requestId, digest, action.key, action.method, action.origin, path, proposal.state, now, now, Number(direct))
    this.entries.set(proposal.id, { direct, preflight: true, proposal, binding, action, actor, context, kind, recipient: recipient?.nodeId })
    this.prune()
    this.deps.changed?.(target.workspaceId, target.nodeId)
    return this.receipt(this.row(target.workspaceId, who, requestId)!)
  }
  // v2 V5 (§23): a component's text for the agent of a linked card. The same band, journal, idempotency, single-use
  // approval and checks; the executor is the host's message delivery (deps.dispatch), never http. The text is checked
  // here: plain, no control or format character, at most COMPONENT_DISPATCH_BYTES.
  proposeDispatch(binding: ComponentBinding, recipient: { nodeId: string, label: string }, requestId: string, text: string): ComponentActResult {
    if (!text.trim() || Buffer.byteLength(text) > COMPONENT_DISPATCH_BYTES || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) throw new Error('component_action_invalid')
    if (!/^[0-9a-f-]{36}$/.test(recipient.nodeId)) throw new Error('component_action_invalid')
    const action: ComponentAction = { key: 'dispatch', label: `Entregar a ${recipient.label}`.slice(0, 80), method: 'POST', origin: 'https://dispatch.stcore', path: `/${recipient.nodeId}`, params: { text: { type: 'text', label: 'Texto', max: COMPONENT_DISPATCH_BYTES } } }
    return this.record({ kind: 'user', workspaceId: binding.workspaceId }, binding, action, requestId, { text }, 'dispatch', recipient)
  }
  // v2 V6 (§24): a component's text to append to the end of a linked note: at most COMPONENT_NOTE_APPEND_BYTES, no
  // control (besides LF) nor format character. Same band, journal (never the text), idempotency and single use.
  proposeNote(binding: ComponentBinding, recipient: { nodeId: string, label: string }, requestId: string, text: string): ComponentActResult {
    if (!text.trim() || Buffer.byteLength(text) > COMPONENT_NOTE_APPEND_BYTES || /[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) throw new Error('component_action_invalid')
    if (!/^[0-9a-f-]{36}$/.test(recipient.nodeId)) throw new Error('component_action_invalid')
    const action: ComponentAction = { key: 'note', label: `Anexar à nota ${recipient.label}`.slice(0, 80), method: 'POST', origin: 'https://notes.stcore', path: `/${recipient.nodeId}`, params: { text: { type: 'text', label: 'Texto anexado', max: COMPONENT_NOTE_APPEND_BYTES } } }
    return this.record({ kind: 'user', workspaceId: binding.workspaceId }, binding, action, requestId, { text }, 'note', recipient)
  }
  // The host's renderer: the pending proposals of a workspace, oldest first (each card shows its first: FIFO).
  pending(workspaceId: string): ComponentActionProposal[] {
    this.sweep()
    return [...this.entries.values()].filter(each => !each.direct && each.proposal.state === 'pending' && each.proposal.target.workspaceId === workspaceId)
      .sort((a, b) => a.proposal.createdAt - b.proposal.createdAt).map(each => ({ ...each.proposal }))
  }
  // Whether a card has an action waiting for the user or being sent.
  acting(workspaceId: string, nodeId: string) {
    this.sweep()
    return [...this.entries.values()].some(({ proposal }) => proposal.target.workspaceId === workspaceId && proposal.target.nodeId === nodeId && (proposal.state === 'pending' || proposal.state === 'sending'))
  }
  // Receipts by actor (an agent's own, component_act_status and component_actions) or by card (the component's own).
  status(workspaceId: string, actor: ComponentActionActor, nodeId: string, requestId: string) {
    this.sweep()
    const row = this.row(workspaceId, actorKey(actor, nodeId), requestId)
    if (!row) throw new Error('component_action_unknown')
    return this.receipt(row)
  }
  receipts(workspaceId: string, filter: { agentId?: string, nodeId?: string }, limit = 50): ComponentActResult[] {
    this.sweep()
    const rows = (filter.agentId !== undefined
      ? this.deps.db.prepare('SELECT * FROM component_action_journal WHERE workspace_id=? AND actor=? ORDER BY created_at DESC LIMIT ?').all(workspaceId, `agent:${filter.agentId}`, limit)
      : this.deps.db.prepare('SELECT * FROM component_action_journal WHERE workspace_id=? AND node_id=? ORDER BY created_at DESC LIMIT ?').all(workspaceId, filter.nodeId ?? '', limit)) as Row[]
    return rows.map(row => this.receipt(row))
  }
  // The user's Negar (host IPC, Esc in the band). Only a pending one of that workspace with that digest.
  deny(workspaceId: string, id: string, digest?: string) {
    this.sweep()
    const entry = this.entries.get(id)
    if (!entry || entry.direct || entry.proposal.target.workspaceId !== workspaceId || entry.proposal.state !== 'pending' || digest !== undefined && entry.proposal.digest !== digest) throw new Error('component_action_unknown')
    this.set(entry, 'denied', null, 'component_action_denied')
    return { id, state: entry.proposal.state }
  }
  // The pending proposals that no longer hold (an event: grant, secret, settings, storage, layout, instance) end denied
  // with the reason. The same check runs again, synchronously, right before any send: this is for the bands only.
  recheck(workspaceId?: string) {
    for (const entry of [...this.entries.values()]) {
      if (!entry.preflight || workspaceId !== undefined && entry.proposal.target.workspaceId !== workspaceId) continue
      const code = this.invalid(entry)
      if (code) this.set(entry, entry.direct ? 'failed_unsent' : 'denied', null, code)
    }
  }
  private invalid(entry: Entry) {
    if (entry.direct && !this.deps.check) return 'component_permission_denied'
    const code = this.deps.check?.({ binding: entry.binding, action: entry.action, actor: entry.actor, kind: entry.kind, recipient: entry.recipient }) ?? null
    if (code) return code
    if (entry.direct && !this.grants.permits(entry.binding, entry.action, entry.actor.kind === 'agent' ? 'agent' : 'component')) return 'component_permission_denied'
    if ((this.deps.context?.(entry.binding, entry.action) ?? '') !== entry.context) return 'component_action_stale'
    return null
  }
  private canReturnBody(entry: Entry) {
    try { return !this.invalid(entry) && !!this.deps.secret?.(entry.binding, entry.action) }
    catch { return false }
  }
  // The user's Aprovar uma vez: single use, bound to the digest the band showed. Everything up to the journal's
  // 'sending' is synchronous (expiry, digest, revalidation, the context versions, the write secret); only then the
  // network. 2xx confirmed, 4xx rejected, anything else after the handoff (3xx not followed, 5xx, error, timeout)
  // uncertain. Never retried.
  async approve(workspaceId: string, id: string, digest: string): Promise<ComponentActResult> {
    this.sweep()
    const entry = this.entries.get(id)
    if (!entry || entry.direct || entry.proposal.target.workspaceId !== workspaceId || entry.proposal.state !== 'pending' || entry.proposal.digest !== digest || this.approving.has(id)) throw new Error('component_action_unknown')
    return this.execute(entry)
  }
  private async execute(entry: Entry) {
    const { id, requestId } = entry.proposal
    const workspaceId = entry.binding.workspaceId, who = actorKey(entry.actor, entry.binding.nodeId)
    const receipt = () => this.receipt(this.row(workspaceId, who, requestId)!)
    // The approval is taken now (a second Aprovar is refused) but not yet consumed: Negar still works while the
    // destination is checked, and the final check below sees it.
    this.approving.add(id)
    const controller = new AbortController()
    entry.controller = controller
    const timer = setTimeout(() => controller.abort(), this.deps.timeout ?? COMPONENT_ACTION_TIMEOUT)
    try {
      const first = this.invalid(entry)
      if (first) { this.set(entry, 'failed_unsent', null, first); return receipt() }
      if (entry.kind === 'dispatch') return await this.deliver(entry, controller, receipt)
      if (entry.kind === 'note') return this.append(entry, receipt)
      const { action, params } = { action: entry.action, params: entry.proposal.params }
      const url = action.origin + entry.proposal.action.path
      // http.request's destination policy (granted origin, DNS: every address public, no .local). Refused: nothing sent.
      try {
        if (!this.deps.destination) throw new Error('component_http_denied')
        for (const scope of actionScopes(action)) await this.verifyScope(entry, scope, controller.signal)
        await this.deps.destination(entry.binding, url, controller.signal)
      } catch (error) {
        if (entry.preflight) this.set(entry, 'failed_unsent', null, String((error as Error)?.message).match(/\bcomponent_[a-z_]+/)?.[0] ?? 'component_http_denied')
        return receipt()
      }
      // The final check, synchronous from here to the journal's 'sending': still pending (not denied or expired while the
      // DNS ran), actor, binding, grants, context and the write credential.
      this.sweep()
      if (!entry.preflight) return receipt()
      const code = this.invalid(entry)
      if (code) { this.set(entry, 'failed_unsent', null, code); return receipt() }
      let secret: { header: string, value: string } | undefined
      try { secret = this.deps.secret?.(entry.binding, entry.action) } catch { secret = undefined }
      if (!secret || !this.deps.fetch) { this.set(entry, 'failed_unsent', null, 'component_credential_unavailable'); return receipt() }
      // Consumed: from here on this proposal can never be approved again, and a restart reads it as uncertain.
      this.set(entry, 'sending')
      return await this.send(entry, url, action, params, secret, controller, receipt)
    } finally {
      clearTimeout(timer)
      this.approving.delete(id)
    }
  }
  private async verifyScope(entry: Entry, scope: ComponentActionScope, signal: AbortSignal) {
    const { binding, action, proposal } = entry
    const url = action.origin + actionPath(action, proposal.params, scope.path)
    await this.deps.destination!(binding, url, signal)
    this.sweep()
    if (!entry.preflight || this.invalid(entry)) throw new Error('component_action_stale')
    try {
      const expected = this.grants.expected(binding, scope)
      if (typeof expected !== 'string' || !expected.length) throw new Error()
      const secret = this.deps.secret?.(binding, action)
      if (!secret || !this.deps.fetch) throw new Error()
      const response = await this.deps.fetch(url, {
        method: 'GET', credentials: 'omit', redirect: 'manual', signal,
        headers: { [secret.header]: secret.value, accept: 'application/json' }
      })
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error() }
      const data = await readJsonBody(response, 1048576, signal)
      if (ownField(data, scope.field) !== expected) throw new Error()
    } catch { throw new Error('component_action_scope_denied') }
  }
  // v2 V5: the check above ran in this same synchronous stretch; 'sending' is journaled before the enqueue. delivered →
  // confirmed (entregue, never "accepted"); not_sent → failed_unsent; unknown or timeout → uncertain.
  // v2 V6: no await between the check above and the append: 'sending' is journaled, the note is read and written under
  // its revision CAS in the same synchronous stretch (a racing editor save makes the store re-read; see appendNote).
  private append(entry: Entry, receipt: () => ComponentActResult) {
    if (!this.deps.appendNote || !entry.recipient) { this.set(entry, 'failed_unsent', null, 'component_permission_denied'); return receipt() }
    this.set(entry, 'sending')
    let outcome: 'appended' | 'full' | 'gone'
    try { outcome = this.deps.appendNote(entry.binding, entry.recipient, String(entry.proposal.params.text)) } catch { outcome = 'gone' }
    if (outcome === 'appended') this.set(entry, 'confirmed', null, 'component_appended')
    else this.set(entry, 'failed_unsent', null, outcome === 'full' ? 'component_note_full' : 'component_not_connected')
    return receipt()
  }
  // A queued message may wait for a busy agent: the receipt stays 'sending' (na fila) until the delivery is known or
  // COMPONENT_DISPATCH_WAIT passes (then uncertain); approve answers right after the enqueue.
  private deliver(entry: Entry, _controller: AbortController, receipt: () => ComponentActResult) {
    if (!this.deps.dispatch || !entry.recipient) { this.set(entry, 'failed_unsent', null, 'component_permission_denied'); return receipt() }
    this.set(entry, 'sending')
    const own = new AbortController()
    const timer = setTimeout(() => own.abort(), this.deps.dispatchWait ?? COMPONENT_DISPATCH_WAIT)
    let started: Promise<ComponentDispatchOutcome>
    try { started = this.deps.dispatch(entry.binding, entry.recipient, String(entry.proposal.params.text), entry.proposal.requestId, own.signal) } catch { started = Promise.resolve('not_sent') }
    const finish = (outcome: ComponentDispatchOutcome) => {
      clearTimeout(timer)
      if (outcome === 'delivered') this.set(entry, 'confirmed', null, 'component_delivered')
      else if (outcome === 'not_sent') this.set(entry, 'failed_unsent', null, 'component_not_delivered')
      else this.set(entry, 'uncertain', null, own.signal.aborted ? 'component_timeout' : 'component_action_uncertain')
    }
    void started.then(finish, () => finish(own.signal.aborted ? 'uncertain' : 'not_sent'))
    return receipt()
  }
  // 2xx confirmed. 408, 429, 3xx (never followed), 5xx and no answer are uncertain. Any other 4xx is rejected: the
  // service answered that error; the host promises nothing about its effect.
  private async send(entry: Entry, url: string, action: ComponentAction, params: ComponentActionProposal['params'], secret: { header: string, value: string }, controller: AbortController, receipt: () => ComponentActResult) {
    try {
      const response = await this.deps.fetch!(url, {
        method: action.method, credentials: 'omit', redirect: 'manual', signal: controller.signal,
        headers: { [secret.header]: secret.value, accept: 'application/json', ...(action.method === 'DELETE' ? {} : { 'content-type': 'application/json' }) },
        ...(action.method === 'DELETE' ? {} : { body: JSON.stringify(actionBody(action, params)) })
      })
      const status = response.status
      if (response.ok && action.returns === 'json') {
        let body: unknown
        try {
          body = await readJsonBody(response, 65536, controller.signal)
          const encoded = JSON.stringify(body)
          if (Buffer.byteLength(encoded) > 65536 || encoded.includes(JSON.stringify(secret.value).slice(1, -1))) body = undefined
        } catch { body = undefined }
        if (body !== undefined && this.canReturnBody(entry)) {
          for (const [id, cached] of this.bodies) if (cached.expires <= this.now()) this.bodies.delete(id)
          if (this.bodies.size >= 64) this.bodies.delete(this.bodies.keys().next().value!)
          this.bodies.set(entry.proposal.id, { entry, body, expires: this.now() + COMPONENT_ACTION_TTL })
          this.set(entry, 'confirmed', status)
          return { ...receipt(), body }
        }
        this.set(entry, 'confirmed', status, 'component_action_body_unavailable')
        return receipt()
      }
      try { await response.body?.cancel() } catch { /* receipt only */ }
      if (status >= 200 && status < 300) this.set(entry, 'confirmed', status)
      else if (status >= 400 && status < 500 && status !== 408 && status !== 429) this.set(entry, 'rejected', status, 'component_action_rejected')
      else this.set(entry, 'uncertain', status, 'component_action_uncertain')
    } catch {
      this.set(entry, 'uncertain', null, controller.signal.aborted ? 'component_timeout' : 'component_action_uncertain')
    }
    return receipt()
  }
}
