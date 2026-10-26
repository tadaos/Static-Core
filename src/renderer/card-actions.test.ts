import { describe, expect, it } from 'vitest'
import type { Layout, ReopenResult } from '../../packages/protocol'
import { connectCards, linkTargets, plannedEdge, removeCard, reopenCard, type Layouts } from './card-actions'

const A = 'workspace-a', B = 'workspace-b', NODE = '00000000-0000-4000-8000-000000000001', NOTE = '00000000-0000-4000-8000-000000000002', OTHER = '00000000-0000-4000-8000-000000000003'
const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x', ...data } })
// The workspace on screen is irrelevant to the actions; what matters is that A's writes only ever touch A.
function workspaces() {
  const rows = new Map<string, Layout>([
    [A, { nodes: [node(NODE, 'terminal', { program: 'claude', sessionId: 'old', role: { name: 'r' } }), node(NOTE, 'note', {})], edges: [{ id: 'e1', source: NODE, target: NOTE }] }],
    [B, { nodes: [node(OTHER, 'terminal', { program: 'pwsh', sessionId: 'b' })], edges: [] }],
  ])
  const writes: string[] = []
  const layouts: Layouts = { get: id => rows.get(id), set: (id, layout) => { writes.push(id); rows.set(id, layout) }, settled: async () => {} }
  return { rows, writes, layouts }
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

describe('card actions bound to their workspace', () => {
  it('reopen writes the new session to the workspace it started in, after the user switched and B changed', async () => {
    const { rows, writes, layouts } = workspaces(), pending = deferred<ReopenResult>()
    const reopening = reopenCard({ reopen: async () => pending.promise }, layouts, A, NODE, false)
    await Promise.resolve()
    // Meanwhile: the user is on B and adds a card there; A also gets a rename.
    rows.set(B, { ...rows.get(B)!, nodes: [...rows.get(B)!.nodes, node(NOTE, 'note', { title: 'B nota' })] })
    rows.set(A, { ...rows.get(A)!, nodes: rows.get(A)!.nodes.map(n => n.id === NODE ? { ...n, data: { ...n.data, title: 'Revisor' } } : n) })
    pending.resolve({ session: { id: 'new', generation: 1 }, program: 'claude', startup: { prefilled: false, submitted: false, reason: 'empty' } })
    await reopening
    expect(writes).toEqual([A])
    expect(rows.get(A)!.nodes[0].data).toEqual({ title: 'Revisor', program: 'claude', sessionId: 'new' })
    expect(rows.get(A)!.nodes).toHaveLength(2)
    expect(rows.get(B)!.nodes.map(n => n.id)).toEqual([OTHER, NOTE])
  })
  it('remove deletes the card and its connections in its own workspace while another one is on screen', async () => {
    const { rows, writes, layouts } = workspaces(), pending = deferred<void>()
    layouts.settled = () => pending.promise
    const removing = removeCard(layouts, A, NODE)
    await Promise.resolve()
    rows.set(B, { ...rows.get(B)!, edges: [] })
    pending.resolve()
    await removing
    expect(writes).toEqual([A])
    expect(rows.get(A)).toEqual({ nodes: [node(NOTE, 'note', {})], edges: [] })
    expect(rows.get(B)!.nodes.map(n => n.id)).toEqual([OTHER])
  })
  it('a failed reopen writes nothing', async () => {
    const { writes, layouts } = workspaces()
    await expect(reopenCard({ reopen: async () => { throw new Error('ainda está ativo') } }, layouts, A, NODE, false)).rejects.toThrow('ativo')
    expect(writes).toEqual([])
  })
  it('main ran the startup; says why when it did not run or the resume was left out (§6.1 §4)', async () => {
    const { rows, layouts } = workspaces()
    const result = (startup: ReopenResult['startup'], resume?: ReopenResult['resume']): ReopenResult => ({ session: { id: 'new', generation: 1 }, program: 'pwsh', startup, ...(resume ? { resume } : {}) })
    expect(await reopenCard({ reopen: async () => result({ prefilled: true, submitted: true, seq: 3 }, { resume: 'exact' }) }, layouts, A, NODE, true)).toBe(null)
    expect(rows.get(A)!.nodes[0].data).toEqual({ title: 'x', program: 'pwsh', sessionId: 'new' })
    expect(await reopenCard({ reopen: async () => result({ prefilled: true, submitted: true, seq: 3 }, { resume: 'indeterminate', reason: 'indeterminate', detailCode: 'compound_command' }) }, layouts, A, NODE, true)).toBe('Retomada indeterminada (linha composta): rodou só o comando de inicialização.')
    expect(await reopenCard({ reopen: async () => result({ prefilled: true, submitted: true, seq: 3 }, { resume: 'indeterminate', reason: 'cwd_changed' }) }, layouts, A, NODE, true)).toBe('Retomada indeterminada (a conversa nasceu em outra pasta): rodou só o comando de inicialização.')
    expect(await reopenCard({ reopen: async () => result({ prefilled: false, submitted: false, reason: 'timeout' }) }, layouts, A, NODE, false)).toBe('O terminal não estava livre: o comando de inicialização não foi digitado.')
    expect(await reopenCard({ reopen: async () => result({ prefilled: true, submitted: false, reason: 'human_typed' }) }, layouts, A, NODE, false)).toBe('O comando de inicialização ficou digitado, sem Enter: você digitou no terminal antes.')
    expect(await reopenCard({ reopen: async () => result({ prefilled: true, submitted: 'unknown', reason: 'write_failed' }) }, layouts, A, NODE, false)).toMatch('confira o terminal')
    // Nothing to run (a Shell), or typed without Enter on purpose (STCORE_NO_AUTORUN, autoResume off): nothing to say.
    for (const startup of [{ prefilled: false, submitted: false, reason: 'empty' }, { prefilled: true, submitted: false, reason: 'no_autorun' }, { prefilled: true, submitted: false, reason: 'opt_out' }] as const) expect(await reopenCard({ reopen: async () => result(startup) }, layouts, A, NODE, false)).toBe(null)
  })
})

describe('a connection is the whole permission (5.34)', () => {
  const CLAUDE = '00000000-0000-4000-8000-00000000000a', CODEX = '00000000-0000-4000-8000-00000000000b', SHELL = '00000000-0000-4000-8000-00000000000c', PAD = '00000000-0000-4000-8000-00000000000d', LEGACY = '00000000-0000-4000-8000-00000000000e'
  const canvas = (): Layout => ({ nodes: [node(CLAUDE, 'terminal', { program: 'claude', sessionId: 's1' }), node(CODEX, 'terminal', { program: 'codex', sessionId: 's2' }), node(SHELL, 'terminal', { program: 'pwsh', sessionId: 's3' }), node(PAD, 'note', {}), node(LEGACY, 'terminal', { title: 'pwsh', sessionId: 's4' })], edges: [] })
  it('plans one edge between any two different cards, whatever their types, and none for a pair already linked either way', () => {
    expect(plannedEdge(canvas(), CLAUDE, CODEX)).toEqual({ source: CLAUDE, target: CODEX })
    expect(plannedEdge(canvas(), PAD, CODEX)).toEqual({ source: PAD, target: CODEX })
    expect(plannedEdge(canvas(), SHELL, LEGACY)).toEqual({ source: SHELL, target: LEGACY })
    expect(plannedEdge(canvas(), CLAUDE, CLAUDE)).toHaveProperty('error')
    expect(plannedEdge(canvas(), CLAUDE, '00000000-0000-4000-8000-0000000000ff')).toHaveProperty('error')
    const layout = { ...canvas(), edges: [{ id: 'e', source: CODEX, target: CLAUDE }] }
    expect(plannedEdge(layout, CLAUDE, CODEX)).toBeNull()
    expect(plannedEdge(layout, CODEX, CLAUDE)).toBeNull()
  })
  it('saves the single edge in the layout, waiting for the queue before and after', async () => {
    let saved = canvas()
    const settled: string[] = []
    const layouts: Layouts = { get: () => saved, set: (_, layout) => { settled.push('set'); saved = layout }, settled: async () => { settled.push('settled') } }
    await connectCards(layouts, A, CODEX, CLAUDE)
    expect(settled).toEqual(['settled', 'set', 'settled'])
    expect(saved.edges.map(edge => `${edge.source.slice(-1)}>${edge.target.slice(-1)}`)).toEqual(['b>a'])
    expect(saved.edges[0].data).toBeUndefined()
  })
  it('throws the refusal without touching the layout', async () => {
    const { writes, layouts } = workspaces()
    await expect(connectCards(layouts, B, OTHER, OTHER)).rejects.toThrow('si mesmo')
    // e1 already links the terminal to the note.
    await expect(connectCards(layouts, A, NOTE, NODE)).rejects.toThrow('já estão conectados')
    expect(writes).toEqual([])
  })
  it('lists every other card for "Ligar a…", saying which one is already linked (L4.3)', () => {
    const layout = { ...canvas(), edges: [{ id: 'e', source: SHELL, target: PAD }] }
    expect(linkTargets(layout, SHELL).map(target => `${target.id.slice(-1)}:${target.hint ?? ''}`)).toEqual(['a:', 'b:', 'd:já ligado', 'e:'])
    expect(linkTargets(layout, PAD).map(target => `${target.id.slice(-1)}:${target.hint ?? ''}`)).toEqual(['a:', 'b:', 'c:já ligado', 'e:'])
  })
})
