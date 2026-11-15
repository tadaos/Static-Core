import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ComponentDecisionKey, ComponentManifest, ComponentRequest, ComponentUsageState, type ComponentBinding } from '../../../packages/protocol/components'
import { ComponentReadApi, type ComponentUsageSource } from './api'
import { ComponentAgents } from './agents'
import { ComponentRouter } from './router'
import { SessionRegistry } from '../session-registry'
import { asked } from '../wiring/component-grants'
import type { UsageState } from '../usage/types'

afterEach(() => vi.useRealTimers())

const state = (used: number): UsageState => ({
  scannedAt: '2026-11-15T10:00:00.000Z',
  providers: [{ id: 'claude', name: 'Claude Code', state: 'ready', version: '2.1.322', plan: 'Max', limitsApply: true, sampledAt: '2026-11-15T10:00:00.000Z',
    windows: [{ id: 'five_hour', kind: 'session', usedPercent: used, resetsAt: '2026-11-15T13:00:00.000Z', durationSeconds: 18000 }, { id: 'model:Fable', kind: 'extra', label: 'Fable', usedPercent: 5, resetsAt: null, durationSeconds: null }] }],
})
const manifest = (requests: Record<string, unknown>) => ComponentManifest.parse({ schemaVersion: 1, id: 'usage', name: 'Uso das IAs', icon: 'component', defaultSize: { width: 300, height: 200 }, requests })

function setup(options: { usage?: ComponentUsageSource | null; requests?: Record<string, unknown>; kind?: 'card' | 'preview' } = {}) {
  let current = state(10)
  const refresh = vi.fn(async () => { current = state(20); return current })
  const source: ComponentUsageSource = { get: () => current, refresh }
  const granted = new Set<string>()
  const api = new ComponentReadApi({
    workspace: id => ({ id, name: 'W', cwd: '/p' }),
    decision: key => granted.has(key.capability),
    agents: new ComponentAgents({ registry: new SessionRegistry('pipe'), cards: () => [] }),
    theme: () => ({}),
    ...(options.usage === null ? {} : { usage: options.usage ?? source }),
  })
  const router = new ComponentRouter(api)
  const binding: ComponentBinding = { workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'usage', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 }
  const sent: { kind: string; event?: string; value?: unknown; result?: { ok: boolean; value?: unknown; code?: string } }[] = []
  router.attach(binding, manifest(options.requests ?? { usage: true }), message => sent.push(message as typeof sent[number]), () => true, options.kind ?? 'card')
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const requestId = randomUUID()
    await router.receive(binding.instance, { version: 1, kind: 'request', requestId, method, params })
    return sent.find(message => message.kind === 'response' && (message as { requestId?: string }).requestId === requestId)!.result!
  }
  const events = () => sent.filter(message => message.kind === 'event' && message.event === 'usage')
  const key = { componentId: 'usage', manifestHash: 'a'.repeat(64), workspaceId: binding.workspaceId, capability: 'usage' }
  return { router, call, events, granted, refresh, key, instance: binding.instance, set: (used: number) => { current = state(used) } }
}

describe('usage capability (v1.5, U2)', () => {
  it('manifest, request and decision schemas accept usage; the grants dialog asks for it', () => {
    expect(manifest({ usage: true }).requests.usage).toBe(true)
    expect(ComponentManifest.safeParse({ ...manifest({}), requests: { usage: 'yes' } }).success).toBe(false)
    for (const method of ['usage.get', 'usage.refresh']) {
      expect(ComponentRequest.safeParse({ version: 1, kind: 'request', requestId: randomUUID(), method, params: {} }).success).toBe(true)
      expect(ComponentRequest.safeParse({ version: 1, kind: 'request', requestId: randomUUID(), method, params: { force: true } }).success).toBe(false)
    }
    expect(ComponentDecisionKey.safeParse({ componentId: 'usage', manifestHash: 'a'.repeat(64), workspaceId: randomUUID(), capability: 'usage' }).success).toBe(true)
    expect(asked(manifest({ storage: true, usage: true }))).toEqual(['storage', 'usage'])
  })
  it('the state schema keeps counters and metadata only', () => {
    expect(ComponentUsageState.parse(state(10))).toEqual(state(10))
    const leak = state(10) as unknown as { providers: Record<string, unknown>[] }
    leak.providers[0].path = 'C:\\Users\\u\\.local\\bin\\claude.exe'
    expect(ComponentUsageState.safeParse(leak).success).toBe(false)
  })
  it('without the grant (or without the manifest request): component_permission_denied and no event', async () => {
    vi.useFakeTimers()
    const s = setup()
    expect(await s.call('usage.get')).toEqual({ ok: false, code: 'component_permission_denied' })
    expect(await s.call('usage.refresh')).toEqual({ ok: false, code: 'component_permission_denied' })
    expect(await s.call('on', { event: 'usage' })).toEqual({ ok: false, code: 'component_permission_denied' })
    s.router.usageChanged()
    await vi.advanceTimersByTimeAsync(200)
    expect(s.events()).toEqual([])
    expect(s.refresh).not.toHaveBeenCalled()
    const undeclared = setup({ requests: {} })
    undeclared.granted.add('usage')
    expect(await undeclared.call('usage.get')).toEqual({ ok: false, code: 'component_permission_denied' })
  })
  it('with the grant: get returns the state; refresh asks the service and returns the current state; the reading comes as an event', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.granted.add('usage')
    expect(await s.call('usage.get')).toEqual({ ok: true, value: state(10) })
    expect(await s.call('on', { event: 'usage' })).toEqual({ ok: true, value: null })
    await vi.advanceTimersByTimeAsync(100)
    expect(s.events().map(event => event.value)).toEqual([state(10)])
    const refreshed = await s.call('usage.refresh')
    expect(refreshed).toEqual({ ok: true, value: state(10) })
    expect(s.refresh).toHaveBeenCalledTimes(1)
    s.router.usageChanged()
    await vi.advanceTimersByTimeAsync(100)
    expect(s.events().map(event => event.value)).toEqual([state(10), state(20)])
  })
  it('revoking cuts the publication; granting again resumes it', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.granted.add('usage')
    await s.call('on', { event: 'usage' })
    await vi.advanceTimersByTimeAsync(100)
    s.granted.delete('usage')
    s.router.decisionChanged(s.key)
    s.set(70)
    s.router.usageChanged()
    await vi.advanceTimersByTimeAsync(200)
    expect(s.events().length).toBe(1)
    expect(await s.call('usage.get')).toEqual({ ok: false, code: 'component_permission_denied' })
    s.granted.add('usage')
    s.router.usageChanged()
    await vi.advanceTimersByTimeAsync(100)
    expect(s.events().map(event => (event.value as UsageState).providers[0].windows[0].usedPercent)).toEqual([10, 70])
  })
  it('a usage event is not sent while revoked even if it was already scheduled', async () => {
    vi.useFakeTimers()
    const s = setup()
    s.granted.add('usage')
    await s.call('on', { event: 'usage' })
    await vi.advanceTimersByTimeAsync(100)
    s.router.usageChanged()
    s.granted.delete('usage')
    await vi.advanceTimersByTimeAsync(200)
    expect(s.events().length).toBe(1)
  })
  it('U3: a card holds the usage retain only while visible (host-reported), granted, asking for usage and attached', () => {
    const s = setup()
    let held = 0, retains = 0
    s.router.useUsage({ retain: () => { held++; retains++; let done = false; return () => { if (!done) { done = true; held-- } } } })
    const instance = s.instance
    expect(s.router.cardVisible(instance, true)).toBe(true)
    expect(held).toBe(0)
    s.granted.add('usage'); s.router.decisionChanged(s.key)
    expect(held).toBe(1)
    s.router.cardVisible(instance, true)
    expect([held, retains]).toEqual([1, 1])
    s.router.cardVisible(instance, false)
    expect(held).toBe(0)
    s.router.cardVisible(instance, true)
    expect(held).toBe(1)
    s.granted.delete('usage'); s.router.decisionChanged(s.key)
    expect(held).toBe(0)
    s.granted.add('usage'); s.router.decisionChanged(s.key)
    expect(held).toBe(1)
    s.router.detach(instance)
    expect(held).toBe(0)
    expect(s.router.cardVisible(instance, true)).toBe(false)
    expect(held).toBe(0)
  })
  it('U3: a manifest without usage, or the studio preview, never holds a retain', () => {
    let held = 0
    const interest = { retain: () => { held++; return () => { held-- } } }
    const undeclared = setup({ requests: {} })
    undeclared.router.useUsage(interest)
    undeclared.granted.add('usage')
    undeclared.router.cardVisible(undeclared.instance, true)
    const preview = setup({ kind: 'preview' })
    preview.router.useUsage(interest)
    preview.granted.add('usage')
    expect(preview.router.cardVisible(preview.instance, true)).toBe(false)
    preview.router.grantChanged(preview.instance, 'usage')
    expect(held).toBe(0)
  })
  it('no service injected: denied even with the grant; a service value of another shape is never forwarded', async () => {
    const none = setup({ usage: null })
    none.granted.add('usage')
    expect(await none.call('usage.get')).toEqual({ ok: false, code: 'component_permission_denied' })
    const bad = setup({ usage: { get: () => ({ providers: [{ id: 'claude', path: 'C:\\x' }], scannedAt: null }), refresh: async () => null } })
    bad.granted.add('usage')
    expect(await bad.call('usage.get')).toEqual({ ok: false, code: 'component_transport_failed' })
  })
})
