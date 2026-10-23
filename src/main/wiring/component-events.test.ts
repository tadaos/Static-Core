import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { ComponentBinding, ComponentManifest } from '../../../packages/protocol/components'
import type { Layout } from '../../../packages/protocol'
import { ComponentAgents } from '../components/agents'
import { ComponentReadApi } from '../components/api'
import { ComponentRouter } from '../components/router'
import { SessionRegistry } from '../session-registry'
import { cardProjections, observedInvocations, terminalProjection, watchAgents } from './component-events'
import type { Invocations } from '../invocations'

const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'agents', defaultSize: { width: 300, height: 200 }, requests: { agents: true } })
const settle = () => new Promise(resolve => setTimeout(resolve, 200))

describe('component events (§6.4 §8)', () => {
  it('an agent that ends while its shell stays open reaches a subscribed component as agent null, with no save or poll', async () => {
    const registry = new SessionRegistry('test-pipe')
    const workspaceId = randomUUID()
    const shell = registry.create(workspaceId, 'pwsh')
    const agents = new ComponentAgents({ registry, cards: () => [{ sessionId: shell.id, name: 'Terminal', preset: 'claude' }] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'Projeto', cwd: process.cwd() }), decision: () => true, agents, theme: () => ({}) })
    const router = new ComponentRouter(api)
    const forget = vi.spyOn(agents, 'forget')
    const off = watchAgents(registry, agents, id => router.notify(id, 'agents'))
    const binding = ComponentBinding.parse({ workspaceId, nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const events: { event?: string; value?: { id: string; agent: unknown }[] }[] = []
    router.attach(binding, manifest, message => events.push(message as typeof events[number]), () => true)
    const invocation = registry.reserveInvocation(shell.id, 'claude', process.cwd())
    await router.receive(binding.instance, { version: 1, kind: 'request', requestId: randomUUID(), method: 'on', params: { event: 'agents' } })
    await settle()
    expect(events.filter(each => each.event === 'agents').at(-1)?.value?.[0].agent).toEqual({ id: invocation.id, generation: invocation.generation })
    const before = events.length
    registry.revoke(invocation.id)
    await settle()
    expect(forget).toHaveBeenCalledWith(invocation.id)
    expect(events.length).toBe(before + 1)
    expect(events.at(-1)).toMatchObject({ event: 'agents', value: [{ id: shell.id, agent: null }] })
    off()
    registry.revoke(shell.id)
    await settle()
    expect(events.length).toBe(before + 1)
    router.close()
  })
  it('notifies the invocation lifecycle after each answered call, failed ones too', async () => {
    const notify = vi.fn()
    const rpc = vi.fn(async (_shell: { workspaceId: string }, method: string) => { if (method === 'invocation.started') throw new Error('agent_changed'); return { accepted: true } })
    const invocations = { connection: () => ({ close: vi.fn(), rpc }), other: 1 } as unknown as Invocations
    const observed = observedInvocations(invocations, notify)
    expect((observed as unknown as { other: number }).other).toBe(1)
    const connection = observed.connection()
    await connection.rpc({ workspaceId: 'w1' } as never, 'invocation.reserve', {})
    await expect(connection.rpc({ workspaceId: 'w1' } as never, 'invocation.started', {})).rejects.toThrow('agent_changed')
    expect(notify.mock.calls).toEqual([['w1'], ['w1']])
  })
  it('a layout save notifies agents only when the terminal cards change, never for geometry, edges or other cards', () => {
    const terminal = (title: string, x = 0) => ({ id: '00000000-0000-4000-8000-000000000001', type: 'terminal', schemaVersion: 1 as const, position: { x, y: 0 }, width: 300, data: { title, sessionId: '00000000-0000-4000-8000-000000000002', preset: 'claude' } })
    let layout: Layout = { nodes: [terminal('A')], edges: [] }
    const notify = vi.fn()
    const changed = cardProjections(() => layout, notify)
    changed('w'); changed('w')
    expect(notify).toHaveBeenCalledTimes(1)
    layout = { nodes: [terminal('A', 500), { id: '00000000-0000-4000-8000-000000000003', type: 'note', schemaVersion: 1, position: { x: 1, y: 1 }, data: { title: 'Nota' } }], edges: [{ id: 'e', source: '00000000-0000-4000-8000-000000000001', target: '00000000-0000-4000-8000-000000000003' }] }
    changed('w')
    expect(notify).toHaveBeenCalledTimes(1)
    layout = { nodes: [terminal('B', 500)], edges: [] }
    changed('w')
    expect(notify).toHaveBeenCalledTimes(2)
    expect(terminalProjection(layout)).toBe(JSON.stringify([['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'B', 'claude']]))
  })
})
