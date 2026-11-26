import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { actionScopes, type ActionGrantEdit, type ActionGrantView, type ComponentAction, type ComponentActionScope, type ComponentBinding, type ComponentDecisionKey } from '../../../packages/protocol/components'

export function ownField(value: unknown, field: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, field)) return undefined
  return (value as Record<string, unknown>)[field]
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const actorKinds = ['component', 'agent'] as const
const tuple = (b: ComponentBinding) => [b.workspaceId, b.nodeId, b.componentId, b.manifestHash]
const whereNode = 'workspace_id=? AND node_id=? AND component_id=? AND manifest_hash=?'
const riskOf = (a: ComponentAction) => a.risk ?? (a.method === 'DELETE' ? 'destructive' : 'write')

export class ActionGrants {
  constructor(private db: DatabaseSync, private read?: (binding: ComponentBinding, key: string) => unknown,
    private context?: (binding: ComponentBinding, action: ComponentAction) => string) {}
  expected(binding: ComponentBinding, scope: ComponentActionScope) {
    const value = this.read?.(binding, scope.storageKey)
    const selected = scope.storageField ? ownField(value, scope.storageField) : value
    return typeof selected === 'string' && selected.length ? selected : null
  }
  private signature(b: ComponentBinding, action: ComponentAction) {
    const values = actionScopes(action).map(scope => this.expected(b, scope))
    return values.length && values.every(value => value !== null) ? hash([action, values]) : null
  }
  bindManifest(b: ComponentBinding) {
    this.db.prepare('DELETE FROM component_action_intents WHERE workspace_id=? AND node_id=? AND (component_id<>? OR manifest_hash<>?)').run(...tuple(b))
  }
  revokeCapability(key: ComponentDecisionKey) {
    const args = [key.workspaceId, key.componentId, key.manifestHash]
    const scope = 'workspace_id=? AND component_id=? AND manifest_hash=?'
    if (key.capability.startsWith('action:')) {
      args.push(key.capability.slice(7))
      this.db.prepare(`DELETE FROM component_action_intents WHERE ${scope} AND action_key=?`).run(...args)
      this.db.prepare(`DELETE FROM component_action_grants WHERE ${scope} AND action_key=?`).run(...args)
    } else if (key.capability === 'storage' || /^(secret|http):/.test(key.capability)) {
      this.db.prepare(`DELETE FROM component_action_intents WHERE ${scope}`).run(...args)
    }
  }
  private has(b: ComponentBinding, actor: ActionGrantEdit['actor'], key: string, signature: string | null) {
    return signature !== null && !!this.db.prepare(`SELECT 1 FROM component_action_grants WHERE ${whereNode} AND actor_kind=? AND action_key=? AND scope_hash=?`).get(...tuple(b), actor, key, signature)
  }
  allowsProposal(b: ComponentBinding, action: ComponentAction, actor: ActionGrantEdit['actor']) {
    return this.has(b, actor, action.key, this.signature(b, action))
  }
  permits(b: ComponentBinding, action: ComponentAction, actor: ActionGrantEdit['actor']) {
    return this.allowsProposal(b, action, actor) && (riskOf(action) !== 'destructive' || this.has(b, actor, '!destructive', b.manifestHash))
  }
  // W3 (decision 7): the factory preset's intent, kept per (node, action, actor) for the scoped, non destructive actions;
  // settle turns each into a permanent grant the first time its scope is ready (no new click), and deletes it. A board
  // changed later never reapplies: the intent is gone. Returns how many intents exist after, and how many were granted.
  intend(b: ComponentBinding, declarations: readonly ComponentAction[]) {
    for (const action of declarations) {
      if (riskOf(action) === 'destructive' || !actionScopes(action).length) continue
      for (const actor of actorKinds) this.db.prepare('INSERT OR IGNORE INTO component_action_intents VALUES(?,?,?,?,?,?)').run(...tuple(b), actor, action.key)
    }
    return this.settle(b, declarations)
  }
  settle(b: ComponentBinding, declarations: readonly ComponentAction[]) {
    const rows = this.db.prepare(`SELECT actor_kind,action_key FROM component_action_intents WHERE ${whereNode}`).all(...tuple(b)) as { actor_kind: ActionGrantEdit['actor'], action_key: string }[]
    let granted = 0
    if (!rows.length) return { granted, intended: 0 }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of rows) {
        const action = declarations.find(each => each.key === row.action_key)
        const args = [...tuple(b), row.actor_kind, row.action_key]
        if (!action || riskOf(action) === 'destructive') { this.db.prepare(`DELETE FROM component_action_intents WHERE ${whereNode} AND actor_kind=? AND action_key=?`).run(...args); continue }
        const signature = this.signature(b, action)
        if (!signature) continue
        this.db.prepare('INSERT OR REPLACE INTO component_action_grants VALUES(?,?,?,?,?,?,?)').run(...args, signature)
        this.db.prepare(`DELETE FROM component_action_intents WHERE ${whereNode} AND actor_kind=? AND action_key=?`).run(...args)
        granted++
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    return { granted, intended: (this.db.prepare(`SELECT COUNT(*) AS n FROM component_action_intents WHERE ${whereNode}`).get(...tuple(b)) as { n: number }).n }
  }
  list(b: ComponentBinding, declarations: readonly ComponentAction[]): ActionGrantView {
    const signatures = declarations.map(a => this.signature(b, a))
    const destructive = { component: false, agent: false }
    const actions = declarations.map((a, i) => ({
      key: a.key, label: a.label, method: a.method, risk: riskOf(a), scopeReady: signatures[i] !== null,
      allowed: { component: this.has(b, 'component', a.key, signatures[i]), agent: this.has(b, 'agent', a.key, signatures[i]) }
    }))
    for (const actor of actorKinds) destructive[actor] = this.has(b, actor, '!destructive', b.manifestHash)
    const context = declarations.map(action => this.context?.(b, action))
    return { revision: hash([b, signatures, context, actions, destructive]), actions, destructive }
  }
  edit(b: ComponentBinding, declarations: readonly ComponentAction[], edit: ActionGrantEdit) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (this.list(b, declarations).revision !== edit.revision) throw new Error('component_action_stale')
      const switchOnly = edit.change.kind === 'destructive'
      const keys = edit.change.kind === 'actions' ? edit.change.keys : ['!destructive']
      for (const key of keys) {
        const action = declarations.find(a => a.key === key)
        if (!switchOnly && !action) throw new Error('component_action_unknown')
        if (switchOnly && edit.allowed && !declarations.some(a => riskOf(a) === 'destructive')) throw new Error('component_action_unknown')
        const args = [...tuple(b), edit.actor, key]
        if (!edit.allowed) {
          this.db.prepare(`DELETE FROM component_action_intents WHERE ${whereNode} AND actor_kind=? AND action_key=?`).run(...args)
          this.db.prepare(`DELETE FROM component_action_grants WHERE ${whereNode} AND actor_kind=? AND action_key=?`).run(...args)
        }
        else {
          const signature = switchOnly ? b.manifestHash : this.signature(b, action!)
          if (!signature) throw new Error('component_action_scope_denied')
          this.db.prepare('INSERT OR REPLACE INTO component_action_grants VALUES(?,?,?,?,?,?,?)').run(...args, signature)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    return this.list(b, declarations)
  }
}
