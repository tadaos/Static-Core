import { describe, expect, it } from 'vitest'
import type { Layout, ReopenResult } from '../../packages/protocol'
import { removeCard, reopenCard, type Layouts } from './card-actions'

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
    pending.resolve({ session: { id: 'new', generation: 1 }, program: 'claude', granted: {} })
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
})
