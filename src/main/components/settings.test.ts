import { describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { migrate } from '../database'
import { ComponentBinding, ComponentManifest, ComponentRequest, componentSettingsMissing, componentSettingsResolved } from '../../../packages/protocol/components'
import { ComponentSettings, componentSettingsHandlers } from './settings'
import { ComponentAgents } from './agents'
import { ComponentReadApi } from './api'
import { ComponentRouter } from './router'
import { componentSdk } from './protocol'

const base = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'component' as const, defaultSize: { width: 200, height: 200 }, requests: {} }
const manifest = ComponentManifest.parse({
  ...base,
  settings: [
    { key: 'title', label: 'Título', type: 'text', default: 'Olá' },
    { key: 'limit', label: 'Limite', type: 'number' },
    { key: 'compact', label: 'Compacto', type: 'boolean', default: false },
    { key: 'mode', label: 'Modo', type: 'select', options: ['a', 'b'], default: 'a' }
  ]
})
function setup() {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  const workspaceId = randomUUID()
  db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(workspaceId, 'Test', '.', '{}')
  return { db, workspaceId, settings: new ComponentSettings(db) }
}

describe('component settings: manifest v1.1', () => {
  it('keeps v1 manifests (no settings) and the factory packages valid', async () => {
    expect(ComponentManifest.safeParse(base).success).toBe(true)
    for (const id of ['hello', 'status', 'tasks']) {
      const text = await readFile(path.join(__dirname, '..', '..', '..', 'components', id, 'component.json'), 'utf8')
      expect(ComponentManifest.safeParse(JSON.parse(text)).success).toBe(true)
    }
  })
  it('accepts up to 16 typed fields with unique keys and refuses the rest', () => {
    const field = (key: string) => ({ key, label: key, type: 'text' })
    expect(ComponentManifest.safeParse({ ...base, settings: Array.from({ length: 16 }, (_, i) => field(`k${i}`)) }).success).toBe(true)
    expect(ComponentManifest.safeParse({ ...base, settings: Array.from({ length: 17 }, (_, i) => field(`k${i}`)) }).success).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, settings: [field('a'), field('a')] }).success).toBe(false)
    for (const bad of [
      { key: '1a', label: 'x', type: 'text' },
      { key: 'a', label: '', type: 'text' },
      { key: 'a', label: 'x', type: 'color' },
      { key: 'a', label: 'x', type: 'text', default: 3 },
      { key: 'a', label: 'x', type: 'text', options: ['a'] },
      { key: 'a', label: 'x', type: 'number', default: 'x' },
      { key: 'a', label: 'x', type: 'select' },
      { key: 'a', label: 'x', type: 'select', options: [] },
      { key: 'a', label: 'x', type: 'select', options: ['a', 'a'] },
      { key: 'a', label: 'x', type: 'select', options: ['a'], default: 'b' },
      { key: 'a', label: 'x', type: 'boolean', secret: true }
    ]) expect(ComponentManifest.safeParse({ ...base, settings: [bad] }).success, JSON.stringify(bad)).toBe(false)
  })
  it('resolves saved, default and null, and hides values no longer valid', () => {
    expect(componentSettingsResolved(manifest.settings, { limit: 3, mode: 'z', extra: 1, title: 5 })).toEqual({ title: 'Olá', limit: 3, compact: false, mode: 'a' })
    expect(componentSettingsResolved(undefined, { a: 1 })).toEqual({})
  })
  it('T1: required is optional, and missing is a required key resolving to null or blank text', () => {
    const settings = ComponentManifest.parse({ ...base, settings: [
      { key: 'board', label: 'Quadro', type: 'text', required: true }, { key: 'mode', label: 'Modo', type: 'select', options: ['a'], required: true },
      { key: 'on', label: 'Ligado', type: 'boolean', required: true, default: false }, { key: 'free', label: 'Livre', type: 'text' }] }).settings
    expect(componentSettingsMissing(settings, componentSettingsResolved(settings, {}))).toEqual(['board', 'mode'])
    expect(componentSettingsMissing(settings, componentSettingsResolved(settings, { board: '  ', mode: 'a' }))).toEqual(['board'])
    expect(componentSettingsMissing(settings, componentSettingsResolved(settings, { board: 'x', mode: 'a' }))).toEqual([])
    expect(ComponentManifest.safeParse({ ...base, settings: [{ key: 'a', label: 'x', type: 'text', required: 'yes' }] }).success).toBe(false)
  })
})

describe('component settings: storage', () => {
  it('migrates v9 to v10 with the table and cascades workspace removal', () => {
    const s = setup()
    s.db.exec('DROP TABLE component_settings; PRAGMA user_version=9')
    migrate(s.db)
    // The latest version (v11 component_secrets, v12 component_action_journal after this table).
    expect(s.db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 19 })
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM workspaces').get()?.n).toBe(1)
    s.settings.set(manifest, s.workspaceId, { limit: 1 })
    s.db.prepare('DELETE FROM workspaces WHERE id=?').run(s.workspaceId)
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM component_settings').get()?.n).toBe(0)
    s.db.close()
  })
  it('validates against the manifest, replaces the whole set and isolates component/workspace', () => {
    const s = setup()
    expect(s.settings.values(manifest, s.workspaceId)).toEqual({})
    expect(s.settings.resolved(manifest, s.workspaceId)).toEqual({ title: 'Olá', limit: null, compact: false, mode: 'a' })
    expect(s.settings.set(manifest, s.workspaceId, { limit: 7, mode: 'b' })).toEqual({ limit: 7, mode: 'b' })
    expect(s.settings.resolved(manifest, s.workspaceId)).toEqual({ title: 'Olá', limit: 7, compact: false, mode: 'b' })
    for (const bad of [{ unknown: 1 }, { limit: '7' }, { mode: 'c' }, { compact: 1 }, { title: 'a\u0000b' }, { limit: Infinity }, { title: { nested: 1 } }]) {
      expect(() => s.settings.set(manifest, s.workspaceId, bad), JSON.stringify(bad)).toThrow('component_settings_invalid')
    }
    expect(s.settings.values(manifest, s.workspaceId)).toEqual({ limit: 7, mode: 'b' })
    s.settings.set(manifest, s.workspaceId, { compact: true })
    expect(s.settings.values(manifest, s.workspaceId)).toEqual({ compact: true })
    const other = randomUUID()
    s.db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(other, 'Other', '.', '{}')
    expect(s.settings.values(manifest, other)).toEqual({})
    expect(s.settings.values({ ...manifest, id: 'other' }, s.workspaceId)).toEqual({})
    s.settings.set(manifest, s.workspaceId, {})
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM component_settings').get()?.n).toBe(0)
    s.db.close()
  })
  it('caps the stored JSON at 4 KiB without a partial write', () => {
    const s = setup()
    const wide = ComponentManifest.parse({ ...base, settings: Array.from({ length: 5 }, (_, i) => ({ key: `t${i}`, label: 't', type: 'text' })) })
    s.settings.set(wide, s.workspaceId, { t0: 'ok' })
    expect(() => s.settings.set(wide, s.workspaceId, { t0: 'x'.repeat(1024), t1: 'x'.repeat(1024), t2: 'x'.repeat(1024), t3: 'x'.repeat(1024) })).toThrow('component_settings_quota')
    expect(s.settings.values(wide, s.workspaceId)).toEqual({ t0: 'ok' })
    expect(() => s.settings.set(wide, s.workspaceId, { t0: 'x'.repeat(1025) })).toThrow('component_settings_invalid')
    s.db.close()
  })
  it('filters saved values by the manifest that reads them (type changed or key removed)', () => {
    const s = setup()
    s.settings.set(manifest, s.workspaceId, { limit: 7, mode: 'b', title: 'Oi' })
    const changed = ComponentManifest.parse({ ...base, settings: [{ key: 'limit', label: 'Limite', type: 'text', default: 'n' }, { key: 'mode', label: 'Modo', type: 'select', options: ['a', 'c'] }] })
    expect(s.settings.values(changed, s.workspaceId)).toEqual({})
    expect(s.settings.resolved(changed, s.workspaceId)).toEqual({ limit: 'n', mode: null })
    s.db.close()
  })
})

describe('component settings: host IPC', () => {
  function ipc() {
    const s = setup()
    const workspaces = new Map<string, { closed: boolean }>([[s.workspaceId, { closed: false }]])
    let release!: () => void
    let pending: Promise<void> | undefined
    const changed = vi.fn()
    const handlers = componentSettingsHandlers({
      settings: s.settings,
      workspace: id => { const value = workspaces.get(id); if (!value) throw new Error('Workspace inexistente'); return value },
      load: async id => { if (pending) await pending; if (id !== 'demo') throw new Error('ENOENT'); return manifest },
      changed
    })
    const hold = () => { pending = new Promise(resolve => { release = () => { pending = undefined; resolve() } }) }
    return { ...s, workspaces, handlers, changed, hold, release: () => release() }
  }
  it('gets and sets by component and workspace, notifies, and maps bad values to component_settings_invalid', async () => {
    const s = ipc()
    expect(await s.handlers.get({ workspaceId: s.workspaceId, componentId: 'demo' })).toEqual({ componentId: 'demo', settings: manifest.settings, values: {}, missing: [] })
    expect((await s.handlers.set({ workspaceId: s.workspaceId, componentId: 'demo', values: { limit: 4 } })).values).toEqual({ limit: 4 })
    expect(s.changed).toHaveBeenCalledWith(s.workspaceId, 'demo')
    for (const values of [{ limit: null }, { title: 'x'.repeat(1025) }, { title: Array.from({ length: 1234 }, () => ({})) }, 'x', null, [], { unknown: 1 }]) {
      await expect(s.handlers.set({ workspaceId: s.workspaceId, componentId: 'demo', values }), JSON.stringify(values)).rejects.toThrow('component_settings_invalid')
    }
    await expect(s.handlers.set(null)).rejects.toThrow('component_settings_invalid')
    await expect(s.handlers.set({ workspaceId: s.workspaceId, componentId: 'demo', values: {}, extra: 1 })).rejects.toThrow('component_settings_invalid')
    await expect(s.handlers.get({ workspaceId: s.workspaceId, componentId: 'missing' })).rejects.toThrow('component_manifest_invalid')
    await expect(s.handlers.get({ workspaceId: randomUUID(), componentId: 'demo' })).rejects.toThrow('component_not_found')
    expect(s.settings.values(manifest, s.workspaceId)).toEqual({ limit: 4 })
    expect(s.changed).toHaveBeenCalledOnce()
    s.db.close()
  })
  it('refuses a workspace closed or removed while the package is read, without writing', async () => {
    const s = ipc()
    s.hold()
    const writing = s.handlers.set({ workspaceId: s.workspaceId, componentId: 'demo', values: { limit: 1 } })
    s.workspaces.get(s.workspaceId)!.closed = true
    s.release()
    await expect(writing).rejects.toThrow('component_not_found')
    s.hold()
    const reading = s.handlers.get({ workspaceId: s.workspaceId, componentId: 'demo' })
    s.release()
    await expect(reading).rejects.toThrow('component_not_found')
    s.workspaces.get(s.workspaceId)!.closed = false
    s.hold()
    const removed = s.handlers.set({ workspaceId: s.workspaceId, componentId: 'demo', values: { limit: 2 } })
    s.workspaces.delete(s.workspaceId)
    s.release()
    await expect(removed).rejects.toThrow('component_not_found')
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM component_settings').get()?.n).toBe(0)
    expect(s.changed).not.toHaveBeenCalled()
    s.db.close()
  })
})

describe('component settings: router and SDK', () => {
  function route() {
    const s = setup()
    const theme = { '--stcore-bg': '#090c10', '--stcore-accent': '#e6d94c' }
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Test', cwd: '.' }), decision: () => false, agents: new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, cards: () => [] }), theme: () => theme, settings: s.settings })
    const router = new ComponentRouter(api)
    const binding = (componentId = 'demo') => ComponentBinding.parse({ workspaceId: s.workspaceId, nodeId: randomUUID(), componentId, manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const connect = (value: ComponentBinding, own = manifest) => {
      const messages: any[] = []
      router.attach(value, own, message => messages.push(message), () => true)
      const call = async (method: string, params: unknown = {}) => {
        await router.receive(value.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
        return messages.filter(each => each.kind === 'response').at(-1).result
      }
      return { messages, call }
    }
    return { ...s, theme, router, binding, connect }
  }
  it('answers settings.get and theme.get without any grant', async () => {
    const s = route()
    const card = s.connect(s.binding())
    expect(await card.call('settings.get')).toEqual({ ok: true, value: { title: 'Olá', limit: null, compact: false, mode: 'a' } })
    s.settings.set(manifest, s.workspaceId, { limit: 2 })
    expect(await card.call('settings.get')).toEqual({ ok: true, value: { title: 'Olá', limit: 2, compact: false, mode: 'a' } })
    expect(await card.call('theme.get')).toEqual({ ok: true, value: s.theme })
    expect(ComponentRequest.safeParse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'settings.get', params: { componentId: 'other' } }).success).toBe(false)
    s.router.close(); s.db.close()
  })
  it('sends a settings snapshot on subscribe and on save, only to that component in that workspace', async () => {
    vi.useFakeTimers()
    try {
      const s = route()
      const mine = s.connect(s.binding()), other = s.connect(s.binding('other'), { ...manifest, id: 'other' })
      await mine.call('on', { event: 'settings' })
      await other.call('on', { event: 'settings' })
      await vi.advanceTimersByTimeAsync(150)
      const events = (connection: { messages: any[] }) => connection.messages.filter(each => each.kind === 'event')
      expect(events(mine).map(each => each.value.limit)).toEqual([null])
      const before = events(other).length
      s.settings.set(manifest, s.workspaceId, { limit: 9 })
      s.router.settingsChanged(s.workspaceId, 'demo')
      s.router.settingsChanged(randomUUID(), 'demo')
      await vi.advanceTimersByTimeAsync(150)
      expect(events(mine).at(-1)).toMatchObject({ event: 'settings', value: { limit: 9 } })
      expect(events(mine)).toHaveLength(2)
      expect(events(other)).toHaveLength(before)
      s.router.close(); s.db.close()
    } finally {
      vi.useRealTimers()
    }
  })
  it('SDK exposes settings.get, theme.get and on(settings)', async () => {
    let windowMessage!: (event: { source: unknown, data: unknown, ports: unknown[] }) => void
    const parent = { postMessage: vi.fn() }
    const window: any = {}
    const port: any = { postMessage: vi.fn(), start: vi.fn() }
    runInNewContext(componentSdk, { parent, window, crypto: { randomUUID }, document: { documentElement: { style: { setProperty: () => {} } } }, addEventListener: (_name: string, callback: typeof windowMessage) => { windowMessage = callback }, setTimeout, clearTimeout })
    windowMessage({ source: parent, data: { version: 1, kind: 'hello', instance: 'instance', nonce: 'nonce' }, ports: [] })
    windowMessage({ source: parent, data: { version: 1, kind: 'component:port', instance: 'instance' }, ports: [port] })
    const answer = (method: string, value: unknown) => {
      const request = port.postMessage.mock.calls.map(([message]: any[]) => message).filter((message: any) => message.method === method).at(-1)
      port.onmessage({ data: { version: 1, kind: 'response', requestId: request.requestId, result: { ok: true, value } } })
      return request
    }
    const settings = window.staticcore.settings.get()
    expect(answer('settings.get', { limit: 1 }).params).toEqual({})
    expect(await settings).toEqual({ limit: 1 })
    const theme = window.staticcore.theme.get()
    answer('theme.get', { '--stcore-bg': '#000000' })
    expect(await theme).toEqual({ '--stcore-bg': '#000000' })
    const seen: unknown[] = []
    window.staticcore.on('settings', (value: unknown) => seen.push(value))
    expect(port.postMessage.mock.calls.some(([message]: any[]) => message.method === 'on' && message.params.event === 'settings')).toBe(true)
    port.onmessage({ data: { version: 1, kind: 'event', seq: 1, event: 'settings', value: { limit: 2 } } })
    expect(seen).toEqual([{ limit: 2 }])
    expect(() => window.staticcore.on('secrets', () => {})).toThrow('component_protocol_invalid')
  })
})
