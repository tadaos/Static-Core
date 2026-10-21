import { describe, expect, it } from 'vitest'
import type { Capability, Layout, ReopenResult } from '../../packages/protocol'
import { cardReopener, type ReopenDeps } from './reopen'

const W = '00000000-0000-4000-8000-00000000000a', NODE = '00000000-0000-4000-8000-000000000001', PEER = '00000000-0000-4000-8000-000000000002', NOTE = '00000000-0000-4000-8000-000000000003'
const OLD = '00000000-0000-4000-8000-0000000000f1', CONVERSATION = '00000000-0000-4000-8000-0000000000c1'
const terminal = (id: string, data: Record<string, unknown>) => ({ id, type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x', ...data } })
function setup(over: { active?: boolean; launch?: ReopenDeps['launch'] } = {}) {
  let saved: Layout = {
    nodes: [terminal(NODE, { title: 'Revisor', program: 'claude', sessionId: OLD, providerId: CONVERSATION, role: { name: 'revisor', hash: 'old' } }), terminal(PEER, { program: 'codex', sessionId: 'peer' }), { ...terminal(NOTE, {}), type: 'note' }],
    edges: [{ id: 'e1', source: NODE, target: PEER, data: { capabilities: ['ask'] } }, { id: 'e2', source: NODE, target: NOTE, data: { capabilities: ['read-note'] } }, { id: 'e3', source: PEER, target: NOTE, data: { capabilities: ['read-note'] } }]
  }
  const calls = { launches: [] as unknown[][], stopped: [] as string[], authorized: [] as string[] }
  let count = 0
  const deps: ReopenDeps = {
    layout: () => JSON.parse(JSON.stringify(saved)),
    save: (_, layout) => { saved = JSON.parse(JSON.stringify(layout)) },
    sessions: () => [{ id: OLD, provider: 'claude', active: over.active ?? false }],
    launch: over.launch ?? (async (...args) => { calls.launches.push(args); return { id: `new-${++count}`, generation: 1, role: { name: 'revisor', source: 'project', path: 'p', hash: 'new' } } }),
    stop: id => { calls.stopped.push(id) },
    authorize: (_, edgeId, selection: Capability[]) => { if (edgeId === 'e1') throw new Error('Sessão de destino encerrada'); calls.authorized.push(edgeId); return selection }
  }
  return { deps, calls, saved: () => saved, edit: (change: (layout: Layout) => void) => { change(saved) } }
}
function deferred() {
  let resolve!: (value: ReopenResult['session']) => void
  const promise = new Promise<ReopenResult['session']>(done => { resolve = done })
  return { promise, resolve }
}

describe('reopen a card', () => {
  it('saves the new session on the card and grants again the remembered edges whose other end is live', async () => {
    const { deps, calls, saved } = setup()
    const result = await cardReopener(deps)(W, NODE, false)
    expect(calls.launches).toEqual([[W, 'claude', 'revisor', undefined]])
    expect(saved().nodes[0].data).toMatchObject({ title: 'Revisor', program: 'claude', sessionId: 'new-1', providerId: CONVERSATION, role: { hash: 'new' } })
    expect(result.granted).toEqual({ e2: ['read-note'] })
    expect(calls.authorized).toEqual(['e2'])
  })
  it('continues the conversation with the saved provider id, and refuses without one', async () => {
    const { deps, calls, edit } = setup()
    await cardReopener(deps)(W, NODE, true)
    expect(calls.launches[0][3]).toBe(CONVERSATION)
    edit(layout => { layout.nodes[0].data.sessionId = 'new-1'; delete layout.nodes[0].data.providerId })
    await expect(cardReopener(deps)(W, NODE, true)).rejects.toThrow('conversa registrada')
  })
  it('refuses while the card session is still active', async () => {
    const { deps, calls } = setup({ active: true })
    await expect(cardReopener(deps)(W, NODE, false)).rejects.toThrow('ainda está ativo')
    expect(calls.launches).toEqual([])
  })
  it('starts one session for two clicks while the launch is pending', async () => {
    const pending = deferred(), launches: unknown[] = []
    const { deps, saved } = setup({ launch: async (...args) => { launches.push(args); return pending.promise } })
    const reopen = cardReopener(deps)
    const first = reopen(W, NODE, false)
    await expect(reopen(W, NODE, true)).rejects.toThrow('já está sendo reaberto')
    pending.resolve({ id: 'new-1', generation: 1 })
    await first
    expect(launches).toHaveLength(1)
    expect(saved().nodes[0].data.sessionId).toBe('new-1')
    // Once settled the card can be reopened again.
    await expect(reopen(W, NODE, false)).resolves.toBeTruthy()
  })
  for (const [label, change, message] of [
    ['removed', (layout: Layout) => { layout.nodes.splice(0, 1) }, 'removido'],
    ['bound to another session', (layout: Layout) => { layout.nodes[0].data.sessionId = 'other' }, 'mudou'],
  ] as const) it(`stops the new session when the card was ${label} during the launch`, async () => {
    const pending = deferred()
    const { deps, calls, edit, saved } = setup({ launch: async () => pending.promise })
    const reopening = cardReopener(deps)(W, NODE, false)
    await Promise.resolve()
    edit(change)
    const before = JSON.stringify(saved())
    pending.resolve({ id: 'orphan', generation: 1 })
    await expect(reopening).rejects.toThrow(message)
    expect(calls.stopped).toEqual(['orphan'])
    expect(JSON.stringify(saved())).toBe(before)
    expect(calls.authorized).toEqual([])
  })
})
