import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentEvent, ComponentManifest, ComponentReaders } from '../../../packages/protocol/components'
import { ComponentAgents } from './agents'
import { ComponentReadApi } from './api'
import { ComponentRouter } from './router'
import { exposedReaders } from './exposed-view'

// v2 V1 (§6.4 §20): readers.get and on('readers'), the count of terminal cards linked to the card, without a grant.
const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'component', defaultSize: { width: 200, height: 200 }, requests: {} })
function setup(preview = new Set<string>()) {
  const workspaceId = randomUUID(), node = randomUUID(), other = randomUUID()
  const layout: { nodes: any[], edges: any[] } = { nodes: [{ id: node, type: 'component', data: {} }], edges: [] }
  const terminal = (title = 't') => { const id = randomUUID(); layout.nodes.push({ id, type: 'terminal', data: { title } }); return id }
  const api = new ComponentReadApi({
    workspace: id => ({ id, name: 'Test', cwd: '.' }), decision: () => false, theme: () => ({}),
    agents: new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, cards: () => [] }),
    readers: (_workspace, nodeId) => exposedReaders(layout, nodeId).length,
    preview: { is: binding => preview.has(binding.instance), permits: () => false, storage: () => undefined }
  })
  const router = new ComponentRouter(api)
  const connect = (nodeId = node) => {
    const binding = ComponentBinding.parse({ workspaceId, nodeId, componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const messages: any[] = []
    router.attach(binding, manifest, message => messages.push(message), () => true)
    const call = async (method: string, params: unknown = {}) => {
      await router.receive(binding.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
      return messages.filter(each => each.kind === 'response').at(-1).result
    }
    return { binding, messages, call, events: () => messages.filter(each => each.kind === 'event' && each.event === 'readers').map(each => each.value) }
  }
  return { workspaceId, node, other, layout, terminal, router, connect }
}

describe('component readers (v2 V1)', () => {
  it('readers.get answers only a count of terminal cards linked by an edge, without a grant', async () => {
    const s = setup()
    const card = s.connect()
    expect(await card.call('readers.get')).toEqual({ ok: true, value: { count: 0 } })
    const a = s.terminal('Codex'), b = s.terminal('Claude'), loose = s.terminal()
    s.layout.edges.push({ source: s.node, target: a }, { source: b, target: s.node }, { source: loose, target: s.other })
    const answer = await card.call('readers.get')
    expect(answer).toEqual({ ok: true, value: { count: 2 } })
    expect(ComponentReaders.safeParse(answer.value).success).toBe(true)
    expect(JSON.stringify(answer)).not.toMatch(/Codex|Claude|[0-9a-f]{8}-[0-9a-f]{4}/)
    s.router.close()
  })
  it('a studio preview has no node: always 0', async () => {
    const preview = new Set<string>(), s = setup(preview)
    const t = s.terminal(); s.layout.edges.push({ source: s.node, target: t })
    const card = s.connect()
    preview.add(card.binding.instance)
    expect(await card.call('readers.get')).toEqual({ ok: true, value: { count: 0 } })
    s.router.close()
  })
  it('v2 V5: dispatch.targets and dispatch.send are refused in a studio preview and without requests.dispatch', async () => {
    const preview = new Set<string>(), s = setup(preview)
    const card = s.connect()
    preview.add(card.binding.instance)
    expect(await card.call('dispatch.targets')).toMatchObject({ ok: false, code: 'component_permission_denied' })
    expect(await card.call('dispatch.send', { requestId: randomUUID(), target: 'a'.repeat(24), text: 'oi' })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    // v2 V6: the same for notes.*
    expect(await card.call('notes.targets')).toMatchObject({ ok: false, code: 'component_permission_denied' })
    expect(await card.call('notes.append', { requestId: randomUUID(), target: 'a'.repeat(24), text: 'oi' })).toMatchObject({ ok: false, code: 'component_permission_denied' })
    s.router.close()
  })
  it('on(readers) sends a snapshot, then one only when the count changes, for that workspace', async () => {
    vi.useFakeTimers()
    try {
      const s = setup()
      const card = s.connect(), quiet = s.connect()
      await card.call('on', { event: 'readers' })
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events()).toEqual([{ count: 0 }])
      s.router.readersChanged(s.workspaceId)
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events()).toHaveLength(1)
      const t = s.terminal(); s.layout.edges.push({ source: t, target: s.node })
      s.router.readersChanged(randomUUID())
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events()).toHaveLength(1)
      s.router.readersChanged(s.workspaceId)
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events()).toEqual([{ count: 0 }, { count: 1 }])
      expect(card.messages.filter(each => each.kind === 'event').every(each => ComponentEvent.safeParse(each).success)).toBe(true)
      s.layout.edges.length = 0
      await card.call('off', { event: 'readers' })
      s.router.readersChanged(s.workspaceId)
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events()).toHaveLength(2)
      expect(quiet.events()).toEqual([])
      // A new subscription always gets the current count, even if equal to the last one sent.
      await card.call('on', { event: 'readers' })
      await vi.advanceTimersByTimeAsync(150)
      expect(card.events().at(-1)).toEqual({ count: 0 })
      s.router.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
