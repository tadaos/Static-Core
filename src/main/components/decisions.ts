import type { DatabaseSync } from 'node:sqlite'
import { ComponentDecisionKey, type ComponentBinding } from '../../../packages/protocol/components'

export class ComponentDecisions {
  private listeners = new Set<(key: ComponentDecisionKey) => void>()
  constructor(private db: DatabaseSync) {}
  permits(input: ComponentDecisionKey) {
    const key = ComponentDecisionKey.parse(input)
    const row = this.db.prepare('SELECT allowed FROM component_decisions WHERE component_id=? AND manifest_hash=? AND workspace_id=? AND capability=?').get(key.componentId, key.manifestHash, key.workspaceId, key.capability) as { allowed: number } | undefined
    return row?.allowed === 1
  }
  decide(input: ComponentDecisionKey, allowed: boolean) {
    const key = ComponentDecisionKey.parse(input)
    if (typeof allowed !== 'boolean') throw new Error('component_protocol_invalid')
    this.db.prepare('INSERT INTO component_decisions VALUES(?,?,?,?,?) ON CONFLICT(component_id,manifest_hash,workspace_id,capability) DO UPDATE SET allowed=excluded.allowed').run(key.componentId, key.manifestHash, key.workspaceId, key.capability, Number(allowed))
    for (const listener of this.listeners) {
      try { listener(key) } catch { /* A host observer cannot undo a persisted decision. */ }
    }
  }
  revoke(input: ComponentDecisionKey) {
    this.decide(input, false)
  }
  list(binding: Pick<ComponentBinding, 'componentId' | 'manifestHash' | 'workspaceId'>) {
    ComponentDecisionKey.parse({ componentId: binding.componentId, manifestHash: binding.manifestHash, workspaceId: binding.workspaceId, capability: 'storage' })
    return this.db.prepare('SELECT capability,allowed FROM component_decisions WHERE component_id=? AND manifest_hash=? AND workspace_id=? ORDER BY capability').all(binding.componentId, binding.manifestHash, binding.workspaceId).map(row => ({ capability: String(row.capability), allowed: row.allowed === 1 }))
  }
  onChange(listener: (key: ComponentDecisionKey) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}
