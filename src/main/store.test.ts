import { afterEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { appendToNote } from './components/exposed-view'
const stores: Store[] = []
const open = () => { const store = new Store(':memory:'); stores.push(store); return store }
afterEach(() => { for (const store of stores.splice(0)) store.close() })
describe('workspaces (A4)', () => {
  it('renames, changes the cwd and closes a workspace, keeping its data', () => {
    const store = open(), a = store.create('A', 'C:/A')
    store.rename(a.id, 'Projeto'); store.setCwd(a.id, 'C:/outro'); store.setClosed(a.id, true)
    expect(store.workspace(a.id)).toMatchObject({ name: 'Projeto', cwd: 'C:/outro', closed: true })
    expect(store.list().map(w => w.closed)).toEqual([true])
    store.setClosed(a.id, false)
    expect(store.workspace(a.id).closed).toBe(false)
    for (const change of [() => store.rename('x', 'n'), () => store.setCwd('x', 'C:/'), () => store.setClosed('x', true)]) expect(change).toThrow('Workspace inexistente')
  })
  it('removes only a closed workspace, with its notes, requests and role preferences; others stay', () => {
    const store = open(), a = store.create('A', 'C:/A'), b = store.create('B', 'C:/B')
    const node = randomUUID(), session = randomUUID(), other = randomUUID(), note = randomUUID()
    store.saveLayout(a.id, { nodes: [{ id: node, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 't', sessionId: session } }], edges: [] })
    store.saveNote(a.id, note, 'texto', 0); store.saveNote(b.id, note, 'de B', 0)
    const request = (id: string, target: string, binding: string | null) => store.db.prepare("INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at,target_binding) VALUES(?,?,?,'x','x',1,?)").run(id, randomUUID(), target, binding)
    request('r-bound-a', randomUUID(), JSON.stringify({ workspaceId: a.id, nodeId: node }))
    request('r-legacy-a', session, null)
    request('r-b', other, JSON.stringify({ workspaceId: b.id, nodeId: randomUUID() }))
    store.db.prepare("INSERT INTO delivery_resolutions VALUES('res','r-bound-a','{}','desktop','{}')").run()
    store.db.prepare("INSERT INTO role_preferences VALUES(?,'claude','r')").run(a.id)
    store.db.prepare("INSERT INTO role_preferences VALUES(?,'claude','r')").run(b.id)
    expect(() => store.remove(a.id)).toThrow('Feche o projeto')
    store.setClosed(a.id, true); store.remove(a.id)
    expect(() => store.workspace(a.id)).toThrow('Workspace inexistente')
    const count = (sql: string) => (store.db.prepare(sql).get() as { n: number }).n
    expect([count('SELECT count(*) n FROM notes'), count('SELECT count(*) n FROM agent_requests'), count('SELECT count(*) n FROM delivery_resolutions'), count('SELECT count(*) n FROM role_preferences')]).toEqual([1, 1, 0, 1])
    expect(store.workspace(b.id).layout.nodes).toEqual([])
  })
  it('a card id both layouts have (a copied layout) keeps the other workspace’s requests', () => {
    const store = open(), a = store.create('A', 'C:/A'), b = store.create('B', 'C:/B')
    const note = randomUUID(), sessionA = randomUUID(), sessionB = randomUUID()
    const layout = (session: string) => ({ nodes: [{ id: randomUUID(), type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 't', sessionId: session } }, { id: note, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'n' } }], edges: [] })
    store.saveLayout(a.id, layout(sessionA)); store.saveLayout(b.id, layout(sessionB))
    for (const session of [sessionA, sessionB]) store.db.prepare("INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at) VALUES(?,?,?,'x','x',1)").run(`r-${session}`, session, note)
    store.setClosed(a.id, true); store.remove(a.id)
    expect(store.db.prepare('SELECT origin FROM agent_requests').all()).toEqual([{ origin: sessionB }])
  })
})
describe('workspace persistence', () => {
  it('counts UTF-16 units and rejects an oversized first save before inserting or notifying', () => {
    const store = open(), workspace = store.create('A', 'C:/A'), id = randomUUID()
    const full = '🙂'.repeat(32_768)
    const revisions: number[] = []
    store.onNoteChanged(change => revisions.push(change.revision))
    expect(() => store.saveNote(workspace.id, id, full + 'x', 0)).toThrow('65.536 unidades UTF-16')
    expect(store.db.prepare('SELECT id FROM notes WHERE id=?').get(id)).toBeUndefined()
    expect(store.saveNote(workspace.id, id, full, 0)).toEqual({ revision: 1 })
    expect(revisions).toEqual([1])
  })
  it('accepts a component append at the limit and preserves the note when full', () => {
    const store = open(), workspace = store.create('A', 'C:/A'), id = randomUUID()
    const prefix = 'a'.repeat(65_532)
    store.saveNote(workspace.id, id, prefix, 0)
    const note = {
      read: () => store.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(workspace.id, id) as { content: string, revision: number },
      save: (content: string, revision: number) => store.saveNote(workspace.id, id, content, revision)
    }
    expect(appendToNote(note, '🙂')).toBe('appended')
    expect(appendToNote(note, 'x')).toBe('full')
    expect(note.read()).toEqual({ content: prefix + '\n\n🙂', revision: 2 })
  })
  it('keeps projects independent and preserves unknown module configuration', () => {
    const store = open(), a = store.create('A', 'C:/A'), b = store.create('B', 'C:/B')
    store.saveLayout(a.id, { nodes: [{ id: randomUUID(), type: 'future-module', schemaVersion: 1, position: { x: 2, y: 3 }, data: { title: 'future', config: { value: 8 } } }], edges: [] })
    expect(store.workspace(a.id).layout.nodes[0].data.config).toEqual({ value: 8 })
    expect(store.workspace(b.id).layout.nodes).toEqual([])
  })
  it('rejects stale note revisions and layout saves cannot overwrite text', () => {
    const store = open(), workspace = store.create('A', 'C:/A'), id = randomUUID()
    const layout = { nodes: [{ id, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Note', content: 'stale', revision: 0 } }], edges: [] }
    store.saveLayout(workspace.id, layout)
    expect(store.saveNote(workspace.id, id, 'ação 🙂', 0)).toEqual({ revision: 1 })
    expect(() => store.saveNote(workspace.id, id, 'overwrite', 0)).toThrow('Conflito')
    store.saveLayout(workspace.id, layout)
    expect(store.workspace(workspace.id).layout.nodes[0].data).toMatchObject({ content: 'ação 🙂', revision: 1 })
  })
  it('nomes únicos: note create numbers " #N" without case, the base without a final #N', () => {
    const store = open(), workspace = store.create('A', 'C:/A'), card = randomUUID()
    store.saveLayout(workspace.id, { nodes: [{ id: card, type: 'terminal', schemaVersion: 1, position: { x: 400, y: 50 }, data: { title: 'Outro' } }], edges: [] })
    expect(store.createNote(workspace.id, card, '', 'outro').node.data.title).toBe('outro #2')
    expect(store.createNote(workspace.id, card, '', 'Outro #2').node.data.title).toBe('Outro #3')
    // 80 code points with an emoji at the edge: kept whole, never half a surrogate pair.
    const edge = `${'a'.repeat(79)}😀`
    expect(store.createNote(workspace.id, card, '', `${edge}b`).node.data.title).toBe(edge)
    expect(store.createNote(workspace.id, card, '', edge).node.data.title).toBe(`${'a'.repeat(77)} #2`)
  })
  it('5.62: creates a note left of a card with its edge and text in one write, deletes it with its edges and text', () => {
    const store = open(), workspace = store.create('A', 'C:/A'), card = randomUUID(), other = randomUUID()
    store.saveLayout(workspace.id, { nodes: [{ id: card, type: 'terminal', schemaVersion: 1, position: { x: 400, y: 50 }, data: { title: 'Nota' } }, { id: other, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Outro' } }], edges: [] })
    const changes: unknown[] = []
    store.onNoteCard(change => { changes.push(change) })
    store.onNoteCard(() => { throw new Error('view closed') })
    const { node, edges } = store.createNote(workspace.id, card, '\n## Plano\u0007 do dia\nresto')
    // The first non-empty line, without its heading marks and controls; "Nota" is taken by the card.
    expect(node.data.title).toBe('Plano do dia')
    expect(store.createNote(workspace.id, card, '', '  ').node.data.title).toBe('Nota #2')
    expect(store.createNote(workspace.id, card, '', randomUUID()).node.data.title).toBe('Nota #3')
    const saved = store.workspace(workspace.id).layout
    expect(saved.nodes.find(each => each.id === node.id)).toMatchObject({ position: { x: 400 - 320 - 40, y: 50 }, width: 320, height: 240, data: { title: 'Plano do dia', content: '\n## Plano\u0007 do dia\nresto', revision: 0 } })
    expect(saved.edges).toContainEqual(edges[0])
    expect(edges).toEqual([{ id: expect.any(String), source: node.id, target: card }])
    expect(changes[0]).toEqual({ workspaceId: workspace.id, added: { node: { ...node }, edges } })
    expect(store.saveNote(workspace.id, node.id, 'novo', 0)).toEqual({ revision: 1 })
    store.saveLayout(workspace.id, { ...saved, edges: [...saved.edges, { id: 'x', source: other, target: node.id }] })
    store.deleteNote(workspace.id, node.id)
    const after = store.workspace(workspace.id).layout
    expect(after.nodes.some(each => each.id === node.id)).toBe(false)
    expect(after.edges.some(edge => edge.source === node.id || edge.target === node.id)).toBe(false)
    expect(after.edges).toHaveLength(2)
    expect(store.db.prepare('SELECT 1 FROM notes WHERE id=?').get(node.id)).toBeUndefined()
    expect(changes.at(-1)).toEqual({ workspaceId: workspace.id, removed: node.id })
    expect(() => store.deleteNote(workspace.id, node.id)).toThrow('Note not in workspace')
    expect(() => store.deleteNote(workspace.id, card)).toThrow('Note not in workspace')
    expect(() => store.createNote(workspace.id, randomUUID(), '')).toThrow('Card not in workspace')
  })
})
describe('grid in the layout (plano-modo-grade G1)', () => {
  const card = (title: string) => ({ id: randomUUID(), type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title } })
  const held = (layout: { grid?: { root: unknown } }) => JSON.stringify(layout.grid?.root ?? null)
  it('reconciles every save, keeps the saved grid when a save comes without one, and rejects a bad tree', () => {
    const store = open(), workspace = store.create('G', 'C:/G'), a = card('a'), b = card('b')
    const first = store.saveLayout(workspace.id, { nodes: [a], edges: [], view: { mode: 'grid' } })
    expect(held(first)).toContain(a.id)
    const grid = { ...first.grid!, out: [a.id] }
    // a in out: a save without the grid (an older writer) keeps it; a new card takes a cell.
    expect(first.grid!.rev).toBe(0)
    const moved = store.saveLayout(workspace.id, { ...first, grid: { ...grid, root: JSON.parse(held(first).replace(a.id, 'null').replace('"null"', 'null')) } })
    expect(moved).toMatchObject({ gridAccepted: true, grid: { rev: 1, out: [a.id] } })
    const later = store.saveLayout(workspace.id, { nodes: [a, b], edges: [], view: { mode: 'grid' } })
    expect(later.gridAccepted).toBe(false)
    expect(later.grid!.out).toEqual([a.id])
    expect(held(later)).toContain(b.id)
    expect(later.grid!.rev).toBe(2)
    const { gridAccepted: _, ...stored } = later
    expect(store.workspace(workspace.id).layout.grid).toEqual(stored.grid)
    expect(() => store.saveLayout(workspace.id, { ...stored, grid: { version: 1, rev: 2, root: { kind: 'split', axis: 'h', children: [], weights: [] } as never, out: [] } })).toThrow()
  })
  it('a save with a stale rev keeps the saved tree and out, reconciled with the cards it brings', () => {
    const store = open(), workspace = store.create('S', 'C:/S'), a = card('a'), b = card('b'), c = card('c')
    const first = store.saveLayout(workspace.id, { nodes: [a, b], edges: [], view: { mode: 'grid' } })
    const current = store.saveLayout(workspace.id, { ...first, grid: { ...first.grid!, out: [b.id], root: JSON.parse(held(first).replace(b.id, 'null').replace('"null"', 'null')) } })
    expect(current.grid).toMatchObject({ rev: 1, out: [b.id] })
    // A snapshot from rev 0 (another writer, a stale dev/stable) with b back in the grid and a new card c.
    const stale = store.saveLayout(workspace.id, { nodes: [a, b, c], edges: [], view: { mode: 'grid' }, grid: first.grid })
    expect(stale.gridAccepted).toBe(false)
    expect(stale.grid!.out).toEqual([b.id])
    expect(held(stale)).toContain(c.id)
    expect(stale.grid!.rev).toBe(2)
    // Same tree again with the right rev: accepted, no change, the rev stays.
    const same = store.saveLayout(workspace.id, { ...stale, grid: stale.grid })
    expect(same).toMatchObject({ gridAccepted: true, grid: { rev: 2 } })
  })
})
