import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ComponentThemeInput, ComponentManifest, type ComponentBinding } from '../../../packages/protocol/components'
import { ComponentTheme } from './theme'
import { ComponentReadApi } from './api'
import { ComponentAgents } from './agents'
import { ComponentRouter } from './router'
import { SessionRegistry } from '../session-registry'

const input = { accent: '#3ddc84', accent2: '#8affc1', bg: '#060b08', r: 8, scan: 0.06 }
afterEach(() => vi.useRealTimers())

it('accepts only the strict host theme payload, without coercion or CSS injection', () => {
  expect(ComponentThemeInput.parse(input)).toEqual(input)
  expect(ComponentThemeInput.safeParse({ ...input, r: 0, scan: 0 }).success).toBe(true)
  expect(ComponentThemeInput.safeParse({ ...input, r: 12, scan: 0.4 }).success).toBe(true)
  for (const invalid of [
    { ...input, name: 'Matrix' }, { ...input, accent: '#fff' }, { ...input, accent2: 'red' },
    { ...input, bg: '#123456;--x:red' }, { ...input, bg: 'url(file:///private)' },
    { ...input, r: -1 }, { ...input, r: 13 }, { ...input, r: '3' },
    { ...input, r: Infinity }, { ...input, scan: NaN }, { ...input, scan: -0.1 },
    { ...input, scan: 0.401 }, { accent: input.accent }
  ]) expect(ComponentThemeInput.safeParse(invalid).success).toBe(false)
})

it('resolves C1 sRGB derivatives and leaves the current theme unchanged on invalid input', () => {
  const theme = new ComponentTheme(), changed = vi.fn()
  theme.onChange(changed)
  expect(theme.tokens()).toMatchObject({ '--stcore-bg': '#090c10', '--stcore-surface': '#1d1f23', '--stcore-border': '#35351c', '--stcore-radius': '3px' })
  theme.set({ ...input, accent: '#ffffff', accent2: '#000000', bg: '#000000', r: 12, scan: 0.4 })
  expect(theme.tokens()).toMatchObject({ '--stcore-surface': '#141414', '--stcore-border': '#333333', '--stcore-fg': '#dbdbdb', '--stcore-muted': '#6e6e6e', '--stcore-warn': '#ffffff', '--stcore-radius': '12px', '--stcore-scan': '0.4' })
  const before = theme.tokens()
  expect(() => theme.set({ ...input, extra: true })).toThrow()
  expect(theme.tokens()).toEqual(before)
  expect(changed).toHaveBeenCalledTimes(1)
})

it('resends theme to live instances across workspaces; new subscribers get the current theme', async () => {
  vi.useFakeTimers()
  const theme = new ComponentTheme(), registry = new SessionRegistry('pipe')
  const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Workspace', cwd: '/project' }), decision: () => false, agents: new ComponentAgents({ registry, cards: () => [] }), theme: theme.tokens })
  const router = new ComponentRouter(api), stop = theme.onChange(() => router.themeChanged())
  const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 300, height: 200 }, requests: {} })
  const connect = () => {
    const binding: ComponentBinding = { workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 }
    const events: { kind: string; event?: string; value?: unknown }[] = []
    let alive = true
    router.attach(binding, manifest, message => events.push(message as typeof events[number]), () => alive)
    return { binding, events, expire: () => { alive = false }, subscribe: () => router.receive(binding.instance, { version: 1, kind: 'request', requestId: randomUUID(), method: 'on', params: { event: 'theme' } }) }
  }
  try {
    const first = connect(), hidden = connect(), expired = connect(), detached = connect()
    for (const value of [first, hidden, expired, detached]) await value.subscribe()
    await vi.advanceTimersByTimeAsync(100)
    for (const value of [first, hidden, expired, detached]) value.events.length = 0
    expired.expire(); router.detach(detached.binding.instance)
    theme.set(input)
    await vi.advanceTimersByTimeAsync(100)
    for (const value of [first, hidden]) expect(value.events).toEqual([{ version: 1, kind: 'event', event: 'theme', seq: 2, value: theme.tokens() }])
    expect(expired.events).toEqual([]); expect(detached.events).toEqual([])
    const fresh = connect()
    await fresh.subscribe(); await vi.advanceTimersByTimeAsync(100)
    expect(fresh.events.find(event => event.kind === 'event')?.value).toEqual(theme.tokens())
  } finally { stop(); router.close(); registry.close() }
})
