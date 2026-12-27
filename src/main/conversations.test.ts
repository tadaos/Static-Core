import { afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConversationRecord } from 'staticrelay/protocol'
import { Conversations } from './conversations'
import { MAX_WORKSPACE_CONVERSATIONS } from '../../packages/protocol/conversations'
import { Store } from './store'
import { removeTemp } from './test-temp'

const cleanup: (() => unknown)[] = []
afterEach(() => { for (const each of cleanup.splice(0).reverse()) each() })
const agent = (id: string, data: Record<string, unknown> = {}) => ({ id, type: 'agent', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'Revisora', ...data } })
function setup() {
  const store = new Store(':memory:'), W = store.create('w', process.cwd()).id, A = randomUUID(), B = randomUUID()
  // As a layout from before 6.10 kept it.
  store.saveLayout(W, { nodes: [agent(A, { engineAgent: 'ana-1', adapter: 'codex', model: 'gpt-x', effort: 'high', sandbox: 'workspace-write', cwd: 'C:\\copia' }), agent(B, { engineAgent: 'beto-1', permissionMode: 'plan' })], edges: [] })
  const conversations = new Conversations(store), changes: string[] = []
  conversations.onChange(id => changes.push(id))
  cleanup.push(() => { conversations.close(); store.close() })
  return { store, conversations, changes, W, A, B, first: conversations.current(W, A)! }
}
const record = (agent: string, more: Partial<ConversationRecord> = {}) => ({ id: 1, agent, adapter: 'claude', sessionId: 's', createdAt: 1, lastUsedAt: 50, used: 1, ...more }) as ConversationRecord

it('makes each saved agent card\'s agent its first conversation, once', () => {
  const t = setup()
  expect(t.first).toMatchObject({ engineAgent: 'ana-1', adapter: 'codex', model: 'gpt-x', cwd: 'C:\\copia', options: { effort: 'high', sandbox: 'workspace-write' }, workspaceId: t.W, nodeId: t.A, current: true, title: null, usedAt: null })
  // Another start, and another save of the same layout, change nothing.
  const again = new Conversations(t.store)
  t.store.saveLayout(t.W, t.store.workspace(t.W).layout)
  expect(again.list()).toEqual(t.conversations.list())
  expect(t.conversations.list()).toHaveLength(2)
  expect(t.changes).toEqual([])
  again.close()
  // The card's data is only where it began: what it says later is not read.
  const { layout } = t.store.workspace(t.W)
  t.store.saveLayout(t.W, { ...layout, nodes: layout.nodes.map(node => node.id === t.A ? { ...node, data: { ...node.data, model: 'outro', sandbox: 'danger-full-access' } } : node) })
  expect(t.conversations.current(t.W, t.A)).toEqual(t.first)
})

it('never gives two cards one agent, nor a card an agent another one started', () => {
  const t = setup(), C = randomUUID(), D = randomUUID(), X = t.store.create('x', process.cwd()).id
  t.store.saveLayout(t.W, { ...t.store.workspace(t.W).layout, nodes: [...t.store.workspace(t.W).layout.nodes, agent(C, { engineAgent: 'ana-1' }), agent(D, { engineAgent: 'ana-1--sub-1' })] })
  t.store.saveLayout(X, { nodes: [agent(t.A, { engineAgent: 'ana-1' })], edges: [] })
  const names = [[t.W, C], [t.W, D], [X, t.A]].map(([workspace, node]) => t.conversations.current(workspace, node)!.engineAgent)
  expect(new Set([...names, 'ana-1']).size).toBe(4)
  for (const name of names) expect(name).toMatch(/^revisora-[0-9a-f]{8}$/)
})

it('keeps the conversations of a card that left, also after a restart, and brings the first back with it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'stcore-conversations-')), file = join(directory, 'w.sqlite')
  cleanup.push(() => removeTemp(directory))
  let store = new Store(file), conversations = new Conversations(store)
  const W = store.create('w', process.cwd()).id, A = randomUUID(), layout = { nodes: [agent(A, { engineAgent: 'ana-1' })], edges: [] }
  store.saveLayout(W, layout)
  const second = conversations.create(W, A)
  store.saveLayout(W, { nodes: [], edges: [] })
  conversations.close(); store.close()
  store = new Store(file); conversations = new Conversations(store)
  expect(conversations.list(W).map(each => [each.engineAgent, each.nodeId, each.current])).toEqual([['ana-1', null, false], [second.engineAgent, null, false]])
  store.saveLayout(W, layout)
  expect(conversations.current(W, A)?.engineAgent).toBe('ana-1')
  store.setClosed(W, true); store.remove(W)
  expect(conversations.list()).toEqual([])
  conversations.close(); store.close()
})

it('creates another like the one shown, and shows the one asked', () => {
  const t = setup(), made = t.conversations.create(t.W, t.A)
  expect(made).toMatchObject({ adapter: 'codex', model: 'gpt-x', cwd: 'C:\\copia', options: { sandbox: 'workspace-write' }, nodeId: t.A, current: true })
  expect(t.conversations.get(t.first.id)).toMatchObject({ nodeId: t.A, current: false })
  // Another CLI takes neither the model nor the options of the one before.
  const claude = t.conversations.create(t.W, t.A, { adapter: 'claude', permissionMode: 'plan' })
  expect(claude).toMatchObject({ adapter: 'claude', options: { permissionMode: 'plan' } })
  expect(claude.model).toBeUndefined()
  t.conversations.setCurrent(t.first.id)
  expect(t.conversations.list(t.W).filter(each => each.nodeId === t.A && each.current).map(each => each.id)).toEqual([t.first.id])
  expect(() => t.conversations.create(t.W, randomUUID())).toThrow('inexistente')
  expect(() => t.conversations.create(t.W, t.A, { engineAgent: 'beto-1' })).toThrow()
})

it('moves one to another card, to a new one or to none, and never leaves a card without', () => {
  const t = setup()
  t.conversations.move(t.first.id, t.B)
  expect(t.conversations.current(t.W, t.B)?.id).toBe(t.first.id)
  expect(t.conversations.list(t.W).filter(each => each.nodeId === t.B)).toHaveLength(2)
  const left = t.conversations.current(t.W, t.A)!
  expect(left).toMatchObject({ adapter: 'codex', model: 'gpt-x', cwd: 'C:\\copia' })
  expect(left.engineAgent).not.toBe('ana-1')
  // Off its card, it stays off through the next saves; the card shows its other one.
  t.conversations.move(t.first.id, null)
  t.store.saveLayout(t.W, t.store.workspace(t.W).layout)
  expect(t.conversations.get(t.first.id)).toMatchObject({ nodeId: null, current: false })
  expect(t.conversations.current(t.W, t.B)?.engineAgent).toBe('beto-1')
  expect(() => t.conversations.setCurrent(t.first.id)).toThrow('nenhum card')
  const announced: unknown[] = []
  t.store.onNoteCard(change => announced.push(change))
  const opened = t.conversations.openInNewCard(t.first.id, { x: 5, y: 6, width: 500, height: 400 })
  expect(t.conversations.current(t.W, opened.nodeId!)?.id).toBe(t.first.id)
  expect(t.conversations.list(t.W).filter(each => each.nodeId === opened.nodeId)).toHaveLength(1)
  expect(announced).toEqual([{ workspaceId: t.W, added: { node: expect.objectContaining({ id: opened.nodeId, type: 'agent', position: { x: 5, y: 6 } }), edges: [] } }])
  // Only a card of its own project.
  const X = t.store.create('x', process.cwd()).id, OTHER = randomUUID()
  t.store.saveLayout(X, { nodes: [agent(OTHER)], edges: [] })
  expect(() => t.conversations.move(t.first.id, OTHER)).toThrow('inexistente')
})

it('deletes one for good: its name is never used again', () => {
  const t = setup()
  t.conversations.remove(t.first.id)
  expect(() => t.conversations.get(t.first.id)).toThrow('inexistente')
  expect(t.conversations.nodeOf(t.first.id)).toBeUndefined()
  const next = t.conversations.current(t.W, t.A)!
  expect(next.engineAgent).not.toBe('ana-1')
  t.store.saveLayout(t.W, { nodes: [], edges: [] })
  t.store.saveLayout(t.W, { nodes: [agent(randomUUID(), { engineAgent: 'ana-1' })], edges: [] })
  expect(t.conversations.list(t.W).map(each => each.engineAgent)).not.toContain('ana-1')
})

it('takes the title and the last use from the engine, unless the person named it, and fixes the CLI once used', () => {
  const t = setup()
  expect(t.conversations.configure(t.first.id, { adapter: 'claude' })).toMatchObject({ adapter: 'claude' })
  t.conversations.configure(t.first.id, { adapter: 'codex', model: 'gpt-y' })
  t.changes.length = 0
  t.conversations.observe([record('ana-1', { title: 'arrume o login' }), record('ana-1--sub-1', { title: 'x' })])
  expect(t.conversations.get(t.first.id)).toMatchObject({ title: 'arrume o login', usedAt: 50 })
  t.conversations.observe([record('ana-1', { title: 'arrume o login' })])
  expect(t.changes).toEqual([t.W])
  expect(() => t.conversations.configure(t.first.id, { adapter: 'claude' })).toThrow('Outro CLI')
  expect(t.conversations.configure(t.first.id, { model: '', sandbox: 'read-only' })).toMatchObject({ adapter: 'codex', options: { sandbox: 'read-only' } })
  expect(t.conversations.rename(t.first.id, '  Login\n da  loja ').title).toBe('Login da loja')
  t.conversations.observe([record('ana-1', { title: 'outra', lastUsedAt: 60 })])
  expect(t.conversations.get(t.first.id)).toMatchObject({ title: 'Login da loja', usedAt: 60 })
  expect(t.conversations.rename(t.first.id, ' ').title).toBeNull()
})

it('refuses to take a card\'s only conversation off it in a full project, and never refuses to delete', () => {
  const t = setup(), add = t.store.db.prepare('INSERT INTO agent_conversations(id,workspace_id,engine_agent,settings,created_at) VALUES(?,?,?,?,1)')
  for (let n = t.conversations.list(t.W).length; n < MAX_WORKSPACE_CONVERSATIONS; n++) add.run(randomUUID(), t.W, `x-${n}`, '{}')
  const before = t.conversations.list(t.W)
  expect(() => t.conversations.move(t.first.id, null)).toThrow('o máximo')
  expect(() => t.conversations.move(t.first.id, t.B)).toThrow('o máximo')
  expect(() => t.conversations.openInNewCard(t.first.id, { x: 0, y: 0, width: 1, height: 1 })).toThrow('o máximo')
  expect(t.conversations.list(t.W)).toEqual(before)
  // One that leaves no card empty may move.
  expect(t.conversations.move(before.at(-1)!.id, t.B).nodeId).toBe(t.B)
  t.conversations.remove(t.first.id)
  expect(t.conversations.current(t.W, t.A)).toBeDefined()
  expect(t.conversations.list(t.W)).toHaveLength(MAX_WORKSPACE_CONVERSATIONS)
})

it('keeps a card created in a full project, which gets its first conversation once there is room', () => {
  const t = setup(), add = t.store.db.prepare('INSERT INTO agent_conversations(id,workspace_id,engine_agent,settings,created_at) VALUES(?,?,?,?,1)'), C = randomUUID(), D = randomUUID()
  for (let n = t.conversations.list(t.W).length; n < MAX_WORKSPACE_CONVERSATIONS; n++) add.run(randomUUID(), t.W, `x-${n}`, '{}')
  const { layout } = t.store.workspace(t.W)
  t.changes.length = 0
  t.store.saveLayout(t.W, { ...layout, nodes: [...layout.nodes, agent(C, { engineAgent: 'caio-1', adapter: 'codex' }), agent(D, { engineAgent: 'dora-1' })] })
  expect(t.store.workspace(t.W).layout.nodes.map(node => node.id)).toContain(C)
  expect(t.conversations.current(t.W, C)).toBeUndefined()
  expect(t.conversations.list(t.W)).toHaveLength(MAX_WORKSPACE_CONVERSATIONS)
  expect(t.changes).toEqual([])
  expect(() => t.conversations.create(t.W, C)).toThrow('o máximo')
  // One leaves: the first card waiting takes its place, set as its form said; the other goes on waiting.
  const loose = t.conversations.list(t.W).filter(each => each.nodeId === null)
  t.conversations.remove(loose[0].id)
  expect(t.conversations.current(t.W, C)).toMatchObject({ engineAgent: 'caio-1', adapter: 'codex', current: true })
  expect(t.conversations.current(t.W, D)).toBeUndefined()
  expect(t.changes).toEqual([t.W])
  // A card that comes back to its own conversation takes no room.
  t.store.saveLayout(t.W, { ...layout, nodes: [...layout.nodes, agent(D, { engineAgent: loose[1].engineAgent })] })
  expect(t.conversations.current(t.W, D)?.id).toBe(loose[1].id)
  expect(t.conversations.list(t.W)).toHaveLength(MAX_WORKSPACE_CONVERSATIONS)
})
