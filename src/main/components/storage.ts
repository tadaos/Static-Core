import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ComponentId, ComponentStorageKey, type ComponentBinding } from '../../../packages/protocol/components'

export class ComponentStorage {
  constructor(private db: DatabaseSync) {}
  private scope(binding: ComponentBinding, key: string) {
    if (!ComponentStorageKey.safeParse(key).success) throw new Error('component_storage_key')
    ComponentId.parse(binding.componentId)
    z.string().uuid().parse(binding.workspaceId)
  }
  get(binding: ComponentBinding, key: string): unknown {
    this.scope(binding, key)
    const row = this.db.prepare('SELECT value FROM component_storage WHERE component_id=? AND workspace_id=? AND key=?').get(binding.componentId, binding.workspaceId, key) as { value: string } | undefined
    return row ? JSON.parse(row.value) : null
  }
  set(binding: ComponentBinding, key: string, value: unknown) {
    this.scope(binding, key)
    let text: string
    try { text = JSON.stringify(z.json().parse(value)) } catch { throw new Error('component_protocol_invalid') }
    const bytes = Buffer.byteLength(text)
    if (bytes > 65536) throw new Error('component_storage_quota')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const total = this.db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes,COUNT(*) AS count FROM component_storage WHERE component_id=? AND workspace_id=? AND key<>?').get(binding.componentId, binding.workspaceId, key) as { bytes: number, count: number }
      if (total.bytes + bytes > 1048576 || total.count >= 256) throw new Error('component_storage_quota')
      this.db.prepare('INSERT INTO component_storage VALUES(?,?,?,?,?) ON CONFLICT(component_id,workspace_id,key) DO UPDATE SET value=excluded.value,bytes=excluded.bytes').run(binding.componentId, binding.workspaceId, key, text, bytes)
      this.db.exec('COMMIT')
      return null
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  remove(binding: ComponentBinding, key: string) {
    this.scope(binding, key)
    this.db.prepare('DELETE FROM component_storage WHERE component_id=? AND workspace_id=? AND key=?').run(binding.componentId, binding.workspaceId, key)
    return null
  }
}
export type ComponentStorageLike = Pick<ComponentStorage, 'get' | 'set' | 'remove'>
// The studio preview's storage (§6.4 §12): the same keys, values and quotas as ComponentStorage (64 KiB a value, 1 MiB
// and 256 keys in all), in memory for one preview session and gone with it; never the persisted namespace.
export class ComponentMemoryStorage implements ComponentStorageLike {
  private values = new Map<string, { text: string, bytes: number }>()
  private scope(key: string) {
    if (!ComponentStorageKey.safeParse(key).success) throw new Error('component_storage_key')
  }
  get(_binding: ComponentBinding, key: string): unknown {
    this.scope(key)
    const row = this.values.get(key)
    return row ? JSON.parse(row.text) : null
  }
  set(_binding: ComponentBinding, key: string, value: unknown) {
    this.scope(key)
    let text: string
    try { text = JSON.stringify(z.json().parse(value)) } catch { throw new Error('component_protocol_invalid') }
    const bytes = Buffer.byteLength(text)
    if (bytes > 65536) throw new Error('component_storage_quota')
    let total = 0, count = 0
    for (const [each, row] of this.values) if (each !== key) { total += row.bytes; count++ }
    if (total + bytes > 1048576 || count >= 256) throw new Error('component_storage_quota')
    this.values.set(key, { text, bytes })
    return null
  }
  remove(_binding: ComponentBinding, key: string) {
    this.scope(key)
    this.values.delete(key)
    return null
  }
  clear() {
    this.values.clear()
  }
}
