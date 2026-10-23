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
