import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentDecisionKey, ComponentManifest, ComponentRequest, componentOpenUrl } from '../../../packages/protocol/components'
import { ComponentReadApi } from './api'
import { ComponentAgents } from './agents'
import { componentSdk } from './protocol'
import { asked } from '../wiring/component-grants'

// v1.6 (Trello T3/T4): staticcore.open(url), an https url of a declared origin, with open:<origin> granted.
const base = { schemaVersion: 1 as const, id: 'demo', name: 'Demo', icon: 'component' as const, defaultSize: { width: 200, height: 200 } }
describe('component open', () => {
  it('manifest: requests.open takes https origins only; the decision key accepts open:<origin>', () => {
    expect(ComponentManifest.safeParse({ ...base, requests: { open: ['https://trello.com'] } }).success).toBe(true)
    for (const bad of [['http://trello.com'], ['https://trello.com/path'], ['http://localhost:3000'], ['javascript:alert(1)']]) expect(ComponentManifest.safeParse({ ...base, requests: { open: bad } }).success, bad[0]).toBe(false)
    expect(ComponentManifest.safeParse({ ...base, requests: {} }).success).toBe(true)
    const key = { componentId: 'demo', manifestHash: 'a'.repeat(64), workspaceId: randomUUID() }
    expect(ComponentDecisionKey.safeParse({ ...key, capability: 'open:https://trello.com' }).success).toBe(true)
    expect(ComponentDecisionKey.safeParse({ ...key, capability: 'open:http://trello.com' }).success).toBe(false)
    expect(asked(ComponentManifest.parse({ ...base, requests: { http: ['https://api.trello.com'], open: ['https://trello.com'] } }))).toEqual(['http:https://api.trello.com', 'open:https://trello.com'])
  })
  it('url: https, declared origin, no credentials, no control or space characters', () => {
    const origins = ['https://trello.com']
    expect(componentOpenUrl('https://trello.com/c/abc', origins)?.href).toBe('https://trello.com/c/abc')
    for (const bad of ['http://trello.com/c/abc', 'https://evil.com/c', 'https://user:pw@trello.com/', 'https://trello.com.evil.com/', 'https://trello.com/‮', 'https://trello.com/a b', 'javascript:alert(1)', 'nope'])
      expect(componentOpenUrl(bad, origins), bad).toBeNull()
    expect(componentOpenUrl('https://trello.com/', undefined)).toBeNull()
  })
  it('opens only with the grant, at most once a second per instance; the SDK asks for a user gesture', async () => {
    let now = 1000, allowed = false
    const openExternal = vi.fn(async () => {})
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'T', cwd: '.' }), decision: key => allowed && key.capability === 'open:https://trello.com', agents: new ComponentAgents({ registry: { list: () => [] } as never, cards: () => [] }), theme: () => ({}), openExternal, now: () => now })
    const binding = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const manifest = ComponentManifest.parse({ ...base, requests: { open: ['https://trello.com'] } })
    const open = (url: string) => api.invoke(binding, ComponentRequest.parse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'open', params: { url } }), undefined, manifest)
    await expect(open('https://trello.com/c/1')).rejects.toThrow('component_permission_denied')
    allowed = true
    await expect(open('https://evil.com/')).rejects.toThrow('component_permission_denied')
    expect(await open('https://trello.com/c/1')).toBeNull()
    await expect(open('https://trello.com/c/2')).rejects.toThrow('component_busy')
    now += 1000
    await open('https://trello.com/c/2')
    expect(openExternal.mock.calls).toEqual([['https://trello.com/c/1'], ['https://trello.com/c/2']])
    const none = new ComponentReadApi({ workspace: id => ({ id, name: 'T', cwd: '.' }), decision: () => true, agents: new ComponentAgents({ registry: { list: () => [] } as never, cards: () => [] }), theme: () => ({}) })
    await expect(none.invoke(binding, ComponentRequest.parse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'open', params: { url: 'https://trello.com/' } }), undefined, manifest)).rejects.toThrow('component_permission_denied')
    expect(ComponentRequest.safeParse({ version: 1, kind: 'request', requestId: randomUUID(), method: 'open', params: { url: 'x', extra: 1 } }).success).toBe(false)
    expect(componentSdk).toContain("navigator.userActivation && !navigator.userActivation.isActive ? Promise.reject(new Error('component_permission_denied')) : call('open', {url})")
  })
})
