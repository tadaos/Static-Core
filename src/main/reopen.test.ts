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
  it('a legacy agent card, by the user\'s choice, becomes a Terminal with its agent pre-typed; remembered edges granted again', async () => {
    const { deps, calls, saved } = setup()
    const result = await cardReopener(deps)(W, NODE, false)
    expect(calls.launches).toEqual([[W, 'pwsh', null]])
    // The role is not the Terminal's; the saved conversation becomes data.agent on save (card-data.ts).
    expect(saved().nodes[0].data).toEqual({ title: 'Revisor', program: 'pwsh', sessionId: 'new-1', providerId: CONVERSATION })
    expect(result).toMatchObject({ program: 'pwsh', prefill: 'claude ', granted: { e2: ['read-note'] } })
    expect(calls.authorized).toEqual(['e2'])
  })
  it('Continuar pre-types the resume of the saved conversation, and refuses without one before launching', async () => {
    const { deps, calls, edit } = setup()
    expect((await cardReopener(deps)(W, NODE, true)).prefill).toBe(`claude --resume ${CONVERSATION} `)
    edit(layout => { layout.nodes[0].data.sessionId = 'new-1'; delete layout.nodes[0].data.providerId; layout.nodes[0].data.program = 'codex' })
    await expect(cardReopener(deps)(W, NODE, true)).rejects.toThrow('conversa registrada')
    expect(calls.launches).toHaveLength(1)
  })
  it('a Terminal: Reabrir pre-types its last agent command; Continuar adds the confirmed conversation; nothing remembered, nothing typed', async () => {
    const { deps, edit } = setup()
    // A shell from an earlier run: the registry does not know it.
    const OLD = '00000000-0000-4000-8000-0000000000f2'
    edit(layout => { layout.nodes[0].data = { title: 'T', program: 'pwsh', sessionId: OLD, agent: { provider: 'codex', providerId: CONVERSATION }, agentCommand: { provider: 'codex', argv: ['-m', 'o3', '-c', 'model_reasoning_effort="high"'] } } })
    const reopen = cardReopener(deps)
    expect((await reopen(W, NODE, false)).prefill).toBe(`codex -m o3 -c 'model_reasoning_effort="high"' `)
    edit(layout => { layout.nodes[0].data.sessionId = OLD })
    expect((await reopen(W, NODE, true)).prefill).toBe(`codex -m o3 -c 'model_reasoning_effort="high"' resume ${CONVERSATION} `)
    // The remembered command of another provider is not mixed into the conversation's.
    edit(layout => { layout.nodes[0].data.sessionId = OLD; layout.nodes[0].data.agentCommand = { provider: 'claude', argv: ['--model', 'opus'] } })
    expect((await reopen(W, NODE, true)).prefill).toBe(`codex resume ${CONVERSATION} `)
    // The card's startup (§6.1: Opções or the migration) comes before the remembered command; a Shell's is empty.
    edit(layout => { layout.nodes[0].data.sessionId = OLD; Object.assign(layout.nodes[0].data, { preset: 'claude', startup: 'claude --model opus --advisor opus' }) })
    expect((await reopen(W, NODE, false)).prefill).toBe('claude --model opus --advisor opus ')
    edit(layout => { layout.nodes[0].data = { title: 'T', program: 'pwsh', sessionId: OLD, preset: 'shell', startup: '' } })
    expect((await reopen(W, NODE, false)).prefill).toBeUndefined()
    edit(layout => { layout.nodes[0].data.sessionId = OLD })
    await expect(reopen(W, NODE, true)).rejects.toThrow('conversa registrada')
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
