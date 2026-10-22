import { describe, expect, it } from 'vitest'
import type { Capability, Layout, ReopenResult } from '../../packages/protocol'
import { connectCards, linkTargets, plannedEdges, removeCard, reopenCard, type Layouts } from './card-actions'

const A = 'workspace-a', B = 'workspace-b', NODE = '00000000-0000-4000-8000-000000000001', NOTE = '00000000-0000-4000-8000-000000000002', OTHER = '00000000-0000-4000-8000-000000000003'
const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x', ...data } })
// The workspace on screen is irrelevant to the actions; what matters is that A's writes only ever touch A.
function workspaces() {
  const rows = new Map<string, Layout>([
    [A, { nodes: [node(NODE, 'terminal', { program: 'claude', sessionId: 'old', role: { name: 'r' } }), node(NOTE, 'note', {})], edges: [{ id: 'e1', source: NODE, target: NOTE, data: { capabilities: ['read-note'] } }] }],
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
    pending.resolve({ session: { id: 'new', generation: 1 }, program: 'claude', granted: {}, startup: { prefilled: false, submitted: false, reason: 'empty' } })
    await reopening
    expect(writes).toEqual([A])
    expect(rows.get(A)!.nodes[0].data).toEqual({ title: 'Revisor', program: 'claude', sessionId: 'new' })
    expect(rows.get(A)!.nodes).toHaveLength(2)
    expect(rows.get(B)!.nodes.map(n => n.id)).toEqual([OTHER, NOTE])
  })
  it('remove revokes and deletes in its own workspace while another one is on screen', async () => {
    const { rows, writes, layouts } = workspaces(), pending = deferred<void>(), revoked: string[][] = []
    const removing = removeCard({ revokeEdge: async (workspace, edge) => { revoked.push([workspace, edge]); return pending.promise } }, layouts, A, NODE)
    await Promise.resolve()
    rows.set(B, { ...rows.get(B)!, edges: [] })
    pending.resolve()
    await removing
    expect(revoked).toEqual([[A, 'e1']])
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
    const result = (startup: ReopenResult['startup'], resume?: ReopenResult['resume']): ReopenResult => ({ session: { id: 'new', generation: 1 }, program: 'pwsh', granted: {}, startup, ...(resume ? { resume } : {}) })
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

describe('connecting is permitting (L4.2)', () => {
  const CLAUDE = '00000000-0000-4000-8000-00000000000a', CODEX = '00000000-0000-4000-8000-00000000000b', SHELL = '00000000-0000-4000-8000-00000000000c', PAD = '00000000-0000-4000-8000-00000000000d', LEGACY = '00000000-0000-4000-8000-00000000000e'
  const canvas = (): Layout => ({ nodes: [node(CLAUDE, 'terminal', { program: 'claude', sessionId: 's1' }), node(CODEX, 'terminal', { program: 'codex', sessionId: 's2' }), node(SHELL, 'terminal', { program: 'pwsh', sessionId: 's3' }), node(PAD, 'note', {}), node(LEGACY, 'terminal', { title: 'pwsh', sessionId: 's4' })], edges: [] })
  const pairs = (planned: ReturnType<typeof plannedEdges>) => 'error' in planned ? planned : planned.map(edge => `${edge.source.slice(-1)}>${edge.target.slice(-1)}:${edge.capabilities.join('+')}`)
  it('grants every capability that applies, in each direction that has one', () => {
    expect(pairs(plannedEdges(canvas(), CLAUDE, CODEX))).toEqual(['a>b:ask', 'b>a:ask'])
    expect(pairs(plannedEdges(canvas(), CLAUDE, PAD))).toEqual(['a>d:read-note+edit-note'])
    // Dragged from the note: the terminal's edge to it.
    expect(pairs(plannedEdges(canvas(), PAD, CODEX))).toEqual(['b>d:read-note+edit-note'])
    // An agent runs in a Terminal (L4.4): ask is remembered both ways, also toward a shell (main grants it only while an
    // agent holds it) and a legacy card named only by its title.
    expect(pairs(plannedEdges(canvas(), CLAUDE, SHELL))).toEqual(['a>c:ask', 'c>a:ask'])
    expect(pairs(plannedEdges(canvas(), SHELL, CODEX))).toEqual(['c>b:ask', 'b>c:ask'])
    expect(pairs(plannedEdges(canvas(), SHELL, LEGACY))).toEqual(['c>e:ask', 'e>c:ask'])
  })
  it('refuses pairs with nothing to grant and skips directions that already have an edge', () => {
    expect(plannedEdges(canvas(), CLAUDE, CLAUDE)).toHaveProperty('error')
    expect(plannedEdges(canvas(), PAD, PAD)).toHaveProperty('error')
    const layout = { ...canvas(), edges: [{ id: 'e', source: CODEX, target: CLAUDE, data: { capabilities: [] } }] }
    expect(pairs(plannedEdges(layout, CLAUDE, CODEX))).toEqual(['a>b:ask'])
    expect(plannedEdges({ ...layout, edges: [...layout.edges, { id: 'f', source: CLAUDE, target: CODEX }] }, CODEX, CLAUDE)).toEqual([])
  })
  it('saves the edges with the set remembered before authorizing them, and keeps it when an end is not live', async () => {
    let saved = canvas()
    const settled: string[] = [], calls: string[] = []
    const layouts: Layouts = { get: () => saved, set: (_, layout) => { settled.push('set'); saved = layout }, settled: async () => { settled.push('settled') } }
    await connectCards({ authorizeEdge: async (workspace, edgeId, capabilities) => {
      calls.push(`${workspace}:${saved.edges.some(edge => edge.id === edgeId)}:${capabilities.join('+')}`)
      if (calls.length === 2) throw new Error('Sessão de destino encerrada')
      return capabilities
    } }, layouts, A, CODEX, CLAUDE)
    expect(settled).toEqual(['settled', 'set', 'settled'])
    expect(calls).toEqual([`${A}:true:ask`, `${A}:true:ask`])
    expect(saved.edges.map(edge => `${edge.source.slice(-1)}>${edge.target.slice(-1)}:${edge.data?.capabilities.join('+')}`)).toEqual(['b>a:ask', 'a>b:ask'])
  })
  it('throws the refusal without touching the layout', async () => {
    const { writes, layouts } = workspaces()
    await expect(connectCards({ authorizeEdge: async () => [] }, layouts, B, OTHER, OTHER)).rejects.toThrow('si mesmo')
    // e1 already links the terminal to the note, the only direction with something to grant.
    await expect(connectCards({ authorizeEdge: async () => [] }, layouts, A, NOTE, NODE)).rejects.toThrow('já estão conectados')
    expect(writes).toEqual([])
  })
  it('lists every other card for "Ligar a…", saying why one adds nothing (L4.3)', () => {
    const layout = { ...canvas(), edges: [{ id: 'e', source: SHELL, target: PAD, data: { capabilities: ['read-note', 'edit-note'] as Capability[] } }] }
    expect(linkTargets(layout, SHELL).map(target => `${target.id.slice(-1)}:${target.hint ?? ''}`)).toEqual(['a:', 'b:', 'd:já ligado', 'e:'])
    expect(linkTargets({ ...layout, nodes: [...layout.nodes, node('00000000-0000-4000-8000-00000000000f', 'note', {})] }, PAD).at(-1)?.hint).toBe('nada a conceder')
    expect(linkTargets(layout, PAD).map(target => `${target.id.slice(-1)}:${target.hint ?? ''}`)).toEqual(['a:', 'b:', 'c:já ligado', 'e:'])
  })
  it('reports an authorization refused for a reason other than a closed end or an idle Terminal, keeping the edge as remembered', async () => {
    let saved = canvas()
    const layouts: Layouts = { get: () => saved, set: (_, layout) => { saved = layout }, settled: async () => {} }
    await expect(connectCards({ authorizeEdge: async () => { throw new Error("Error invoking remote method 'edge:authorize': Error: Conexão inexistente") } }, layouts, A, PAD, SHELL))
      .rejects.toThrow('Conexão criada sem permissões: Conexão inexistente')
    expect(saved.edges.map(edge => edge.data?.capabilities)).toEqual([['read-note', 'edit-note']])
    // A Terminal with no agent keeps the ask remembered, quietly: main grants it once an agent runs there.
    await connectCards({ authorizeEdge: async () => { throw new Error("Error invoking remote method 'edge:authorize': Error: Capability ask não se aplica a este destino") } }, layouts, A, SHELL, CLAUDE)
    expect(saved.edges.map(edge => edge.data?.capabilities)).toEqual([['read-note', 'edit-note'], ['ask'], ['ask']])
  })
})
