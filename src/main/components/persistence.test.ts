import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { migrate } from '../database'
import { ComponentDecisions } from './decisions'
import { ComponentStorage } from './storage'
import { ComponentBinding } from '../../../packages/protocol/components'
import { ComponentAgents } from './agents'
import { ComponentReadApi } from './api'
import { ComponentRouter } from './router'

function setup() {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(binding.workspaceId, 'Test', '.', '{}')
  return { db, binding, decisions: new ComponentDecisions(db), storage: new ComponentStorage(db) }
}
describe('component persistence', () => {
  it('routes storage only with a declared exact persisted grant and emits host decision changes', async () => {
    const s = setup()
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Test', cwd: '.' }), decision: key => s.decisions.permits(key), agents: new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, cards: () => [] }), theme: () => ({}), storage: s.storage })
    const router = new ComponentRouter(api)
    const messages: any[] = []
    const manifest = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'storage' as const, defaultSize: { width: 200, height: 200 }, requests: { storage: true } }
    router.attach(s.binding, manifest, message => messages.push(message), () => true)
    const call = async (method: string, params: unknown) => {
      await router.receive(s.binding.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
      return messages.at(-1).result
    }
    expect(await call('storage.set', { key: 'x', value: 1 })).toEqual({ ok: false, code: 'component_permission_denied', mayHaveActed: false })
    const notified: string[] = []
    const off = s.decisions.onChange(key => {
      notified.push(key.workspaceId)
      router.decisionChanged(key)
    })
    const key = { componentId: 'demo', manifestHash: s.binding.manifestHash, workspaceId: s.binding.workspaceId, capability: 'storage' }
    s.decisions.decide(key, true)
    expect(await call('storage.set', { key: 'x', value: { n: 1 } })).toEqual({ ok: true, value: null, mayHaveActed: true })
    expect(await call('storage.get', { key: 'x' })).toEqual({ ok: true, value: { n: 1 } })
    s.decisions.revoke(key)
    expect(await call('storage.remove', { key: 'x' })).toEqual({ ok: false, code: 'component_permission_denied', mayHaveActed: false })
    expect(s.storage.get(s.binding, 'x')).toEqual({ n: 1 })
    expect(notified).toEqual([s.binding.workspaceId, s.binding.workspaceId])
    off()
    router.close()
    s.db.close()
  })
  it('defaults closed, persists exact decisions, isolates hashes and revokes with events', () => {
    const s = setup()
    const key = { componentId: s.binding.componentId, manifestHash: s.binding.manifestHash, workspaceId: s.binding.workspaceId, capability: 'agents' }
    const events: unknown[] = []
    const off = s.decisions.onChange(event => events.push(event))
    expect(s.decisions.permits(key)).toBe(false)
    s.decisions.decide(key, true)
    expect(new ComponentDecisions(s.db).permits(key)).toBe(true)
    expect(s.decisions.permits({ ...key, manifestHash: 'b'.repeat(64) })).toBe(false)
    expect(s.decisions.list(s.binding)).toEqual([{ capability: 'agents', allowed: true }])
    s.decisions.revoke(key)
    expect(s.decisions.permits(key)).toBe(false)
    expect(events).toHaveLength(2)
    off()
    s.db.close()
  })
  it('isolates storage and replaces JSON atomically across instances and hashes', () => {
    const s = setup()
    expect(s.storage.get(s.binding, 'key')).toBe(null)
    s.storage.set(s.binding, 'key', { nested: [1, true, null] })
    expect(s.storage.get({ ...s.binding, instance: randomUUID(), manifestHash: 'b'.repeat(64) }, 'key')).toEqual({ nested: [1, true, null] })
    expect(s.storage.get({ ...s.binding, componentId: 'other' }, 'key')).toBe(null)
    expect(() => s.storage.set(s.binding, 'key', 'x'.repeat(65536))).toThrow('component_storage_quota')
    expect(s.storage.get(s.binding, 'key')).toEqual({ nested: [1, true, null] })
    expect(() => s.storage.set(s.binding, 'bad/key', 1)).toThrow('component_storage_key')
    expect(() => s.storage.set(s.binding, 'key', NaN)).toThrow('component_protocol_invalid')
    s.storage.remove(s.binding, 'key')
    expect(s.storage.get(s.binding, 'key')).toBe(null)
    s.db.close()
  })
  it('enforces byte and key quotas without partial writes and cascades workspace removal', () => {
    const s = setup()
    for (let i = 0; i < 16; i++) s.storage.set(s.binding, `k${i}`, 'x'.repeat(65534))
    expect(() => s.storage.set(s.binding, 'overflow', 0)).toThrow('component_storage_quota')
    expect(s.storage.get(s.binding, 'overflow')).toBe(null)
    for (let i = 0; i < 16; i++) s.storage.remove(s.binding, `k${i}`)
    for (let i = 0; i < 256; i++) s.storage.set(s.binding, `k${i}`, i)
    s.storage.set(s.binding, 'k0', 'replacement')
    expect(() => s.storage.set(s.binding, 'k256', 1)).toThrow('component_storage_quota')
    s.decisions.decide({ componentId: 'demo', manifestHash: s.binding.manifestHash, workspaceId: s.binding.workspaceId, capability: 'storage' }, true)
    s.db.prepare('DELETE FROM workspaces WHERE id=?').run(s.binding.workspaceId)
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM component_storage').get()?.n).toBe(0)
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM component_decisions').get()?.n).toBe(0)
    s.db.close()
  })
})
