import { afterEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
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
  it('removes only a closed workspace, with its notes, requests, grants and role preferences; others stay', () => {
    const store = open(), a = store.create('A', 'C:/A'), b = store.create('B', 'C:/B')
    const node = randomUUID(), session = randomUUID(), other = randomUUID(), note = randomUUID()
    store.saveLayout(a.id, { nodes: [{ id: node, type: 'terminal', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 't', sessionId: session } }], edges: [] })
    store.saveNote(a.id, note, 'texto', 0); store.saveNote(b.id, note, 'de B', 0)
    const request = (id: string, target: string, binding: string | null) => store.db.prepare("INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at,target_binding) VALUES(?,?,?,'x','x',1,?)").run(id, randomUUID(), target, binding)
    request('r-bound-a', randomUUID(), JSON.stringify({ workspaceId: a.id, nodeId: node }))
    request('r-legacy-a', session, null)
    request('r-b', other, JSON.stringify({ workspaceId: b.id, nodeId: randomUUID() }))
    store.db.prepare("INSERT INTO delivery_resolutions VALUES('res','r-bound-a','{}','desktop','{}')").run()
    store.db.prepare("INSERT INTO capabilities VALUES(?,?,'ask')").run(session, other)
    store.db.prepare("INSERT INTO capabilities VALUES(?,?,'ask')").run(other, randomUUID())
    store.db.prepare("INSERT INTO role_preferences VALUES(?,'claude','r')").run(a.id)
    store.db.prepare("INSERT INTO role_preferences VALUES(?,'claude','r')").run(b.id)
    expect(() => store.remove(a.id)).toThrow('Feche o projeto')
    store.setClosed(a.id, true); store.remove(a.id)
    expect(() => store.workspace(a.id)).toThrow('Workspace inexistente')
    const count = (sql: string) => (store.db.prepare(sql).get() as { n: number }).n
    expect([count('SELECT count(*) n FROM notes'), count('SELECT count(*) n FROM agent_requests'), count('SELECT count(*) n FROM delivery_resolutions'), count('SELECT count(*) n FROM capabilities'), count('SELECT count(*) n FROM role_preferences')]).toEqual([1, 1, 0, 1, 1])
    expect(store.workspace(b.id).layout.nodes).toEqual([])
  })
  it('a card id both layouts have (a copied layout) keeps the other workspace’s grants and requests', () => {
    const store = open(), a = store.create('A', 'C:/A'), b = store.create('B', 'C:/B')
    const note = randomUUID(), sessionA = randomUUID(), sessionB = randomUUID()
    const layout = (session: string) => ({ nodes: [{ id: randomUUID(), type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 't', sessionId: session } }, { id: note, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'n' } }], edges: [] })
    store.saveLayout(a.id, layout(sessionA)); store.saveLayout(b.id, layout(sessionB))
    for (const session of [sessionA, sessionB]) store.db.prepare("INSERT INTO capabilities VALUES(?,?,'read-note')").run(session, note)
    store.setClosed(a.id, true); store.remove(a.id)
    expect(store.db.prepare('SELECT origin FROM capabilities').all()).toEqual([{ origin: sessionB }])
  })
})
describe('workspace persistence', () => {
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
})
