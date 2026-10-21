import { afterEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
const stores: Store[] = []
const open = () => { const store = new Store(':memory:'); stores.push(store); return store }
afterEach(() => { for (const store of stores.splice(0)) store.close() })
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
