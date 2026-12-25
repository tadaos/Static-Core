import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { edgeConnections } from '../connections'
import { Dispatcher } from '../dispatcher'
import type { EngineLink } from '../engine-client'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { Store } from '../store'
import { testAgent } from '../test-agent'
import { Showcases, reconcileShowcases } from './service'

const cleanup: (() => void)[] = []
afterEach(() => { for (const each of cleanup.splice(0).reverse()) each() })
const node = (id: string, type: string, title: string) => ({ id, type, schemaVersion: 1 as const, position: { x: 100, y: 50 }, data: { title } })

// Project W with the agent cards "Ana" and "Bia", in a real folder with a.html, b.md and c.png.
function setup() {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'stcore-showcase-')))
  for (const [name, text] of [['a.html', '<p>a'], ['b.md', '# b'], ['c.png', 'png']]) writeFileSync(join(folder, name), text)
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(store.db)
  const W = store.create('w', folder).id, ANA = randomUUID(), BIA = randomUUID()
  store.saveLayout(W, { nodes: [node(ANA, 'agent', 'Ana'), node(BIA, 'agent', 'Bia')], edges: [] })
  const ana = testAgent(registry, W, ANA), bia = testAgent(registry, W, BIA)
  requests.connections = edgeConnections(store, registry).connected
  const dispatcher = new Dispatcher(registry, requests)
  const command = vi.fn(async (_command: { type: string; to?: string; text?: string; origin?: string }) => ({ delivery: 'started' }))
  const link = { connected: true, connect: async () => true, command, mirror: { agents: new Map([ana, bia].map(each => [each.engineAgent!, { name: each.engineAgent }])) } }
  dispatcher.useEngine(link as unknown as EngineLink, (workspaceId, id) => store.workspace(workspaceId).layout.nodes.find(each => each.id === id)?.data.title)
  const changed = vi.fn(), itemChanged = vi.fn(), prune = vi.fn(), announced = vi.fn()
  store.onNoteCard(announced)
  const showcases = new Showcases({ store, registry, requests, dispatcher, folder: () => folder, changed, itemChanged, prune })
  dispatcher.useShowcases(showcases)
  cleanup.push(() => { showcases.close(); registry.close(); store.close(); rmSync(folder, { recursive: true, force: true, maxRetries: 3 }) })
  const show = (input: object, agent = ana) => dispatcher.rpc(agent, 'showcase.show', input) as ReturnType<Showcases['show']>
  const edges = (list: [string, string][]) => { const { layout } = store.workspace(W); store.saveLayout(W, { ...layout, edges: list.map(([source, target]) => ({ id: randomUUID(), source, target })) }) }
  return { folder, store, registry, requests, dispatcher, command, showcases, changed, itemChanged, prune, announced, show, edges, ana, bia, W, ANA, BIA, layout: () => store.workspace(W).layout }
}

it('creates a showcase beside the card of the agent, linked to it, and says what did not go in', async () => {
  const t = setup()
  const made = await t.show({ items: [{ path: join(t.folder, 'a.html'), title: ' Opção\nA ', note: 'escura' }, { path: 'b.md' }, { path: '../x.html' }] })
  expect(made).toMatchObject({ name: 'Vitrine', created: true, total: 2, items: [{ title: 'Opção A', kind: 'html' }, { title: 'b.md', kind: 'markdown' }, { path: '../x.html', error: expect.any(String) }] })
  const saved = t.layout().nodes.find(each => each.id === made.nodeId)!, [edge] = t.layout().edges
  expect(saved).toMatchObject({ type: 'showcase', data: { title: 'Vitrine' }, position: { y: 50 } })
  expect(edge).toMatchObject({ source: t.ANA, target: made.nodeId })
  expect(t.announced).toHaveBeenCalledWith({ workspaceId: t.W, added: { node: expect.objectContaining({ id: made.nodeId }), edges: [edge] } })
  expect(t.showcases.state({ workspaceId: t.W, nodeId: made.nodeId })).toMatchObject({ chosen: null, shown: null, items: [{ path: join(t.folder, 'a.html'), note: 'escura' }, { path: join(t.folder, 'b.md') }] })
  // Nothing valid: an error with the reasons, and no card.
  await expect(t.show({ items: [{ path: 'nada.html' }] })).rejects.toThrow('Nothing was shown. "nada.html": File not found')
  await expect(t.show({ items: [] })).rejects.toThrow()
  await expect(t.show({ items: Array(25).fill({ path: 'a.html' }) })).rejects.toThrow()
  expect(t.layout().nodes).toHaveLength(3)
})

it('updates a linked showcase by its name, keeping the ids, and lists it; the edge is the permission', async () => {
  const t = setup()
  const made = await t.show({ name: 'Landing', items: [{ path: 'a.html', title: 'A' }, { path: 'b.md' }] }), ref = { workspaceId: t.W, nodeId: made.nodeId }
  const [a, b] = t.showcases.state(ref)!.items
  await t.showcases.feedback({ ...ref, itemId: a.id, choose: true })
  const more = await t.show({ name: 'landing', mode: 'append', items: [{ path: 'c.png' }, { path: 'a.html' }] })
  expect(more).toMatchObject({ created: false, nodeId: made.nodeId, name: 'Landing', total: 3 })
  expect(t.showcases.state(ref)).toMatchObject({ chosen: a.id, items: [{ id: a.id, title: 'A' }, { id: b.id }, { kind: 'image' }] })
  expect((await t.dispatcher.rpc(t.ana, 'list', {}) as { type: string }[]).find(row => row.type === 'showcase')).toMatchObject({ title: 'Landing', items: 3, chosen: { title: 'A', path: join(t.folder, 'a.html') } })
  // Replaced: what stays keeps its id, and the choice goes with its item.
  await t.show({ name: 'Landing', items: [{ path: 'b.md' }] })
  expect(t.showcases.state(ref)).toMatchObject({ chosen: null, items: [{ id: b.id }] })
  expect(t.prune).toHaveBeenLastCalledWith(ref, [b.id])
  // Another agent, not linked to it: neither listed nor updated, a card of its own.
  expect((await t.dispatcher.rpc(t.bia, 'list', {}) as { type: string }[]).some(row => row.type === 'showcase')).toBe(false)
  expect(await t.show({ name: 'Landing', items: [{ path: 'a.html' }] }, t.bia)).toMatchObject({ created: true, name: 'Landing #2' })
  expect(t.showcases.state(ref)!.items).toHaveLength(1)
  // The 25th is refused, the others go in.
  for (let n = 0; n < 24; n++) writeFileSync(join(t.folder, `${n}.txt`), 'x')
  const full = await t.show({ name: 'Landing', mode: 'append', items: Array.from({ length: 24 }, (_, n) => ({ path: `${n}.txt` })) })
  expect(full.total).toBe(24)
  expect(full.items.at(-1)).toMatchObject({ error: expect.stringContaining('24 items') })
})

it('sends the choice and the comment to the conversation that showed it, in a text of its own', async () => {
  const t = setup()
  const { nodeId } = await t.show({ name: 'Landing', items: [{ path: 'a.html', title: 'A' }, { path: 'b.md' }] }), ref = { workspaceId: t.W, nodeId }
  const itemId = t.showcases.state(ref)!.items[1].id
  expect(t.showcases.targets(ref)).toEqual({ targets: [{ nodeId: t.ANA, name: 'Ana' }], preferred: t.ANA })
  await expect(t.showcases.feedback({ ...ref, itemId, choose: true, comment: ' mais\r\ncontraste ' })).resolves.toEqual({ status: 'delivered', reason: null })
  expect(t.command).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.send', to: t.ana.engineAgent, origin: 'Landing' }))
  expect(t.command.mock.calls[0][0].text).toMatch(/^\[stcore kind=showcase\] [^\n]*\n/)
  expect(t.command.mock.calls[0][0].text!.split('\n').slice(1)).toEqual(['Resposta da pessoa no card de Vitrine "Landing".', 'Item 2 de 2: "b.md"', `Caminho: ${join(t.folder, 'b.md')}`, 'A pessoa escolheu este item.', '', 'Comentário da pessoa sobre este item:', 'mais', 'contraste'])
  expect(t.showcases.state(ref)!.chosen).toBe(itemId)
  // With two linked, still the one that showed it; the person may pick the other.
  t.edges([[t.ANA, nodeId], [nodeId, t.BIA]])
  expect(t.showcases.targets(ref)).toMatchObject({ targets: [{ name: 'Ana' }, { name: 'Bia' }], preferred: t.ANA })
  await t.showcases.feedback({ ...ref, itemId, choose: false, comment: 'oi', target: t.BIA })
  expect(t.command).toHaveBeenLastCalledWith(expect.objectContaining({ to: t.bia.engineAgent }))
  expect(t.command.mock.calls.at(-1)![0].text).not.toContain('escolheu')
  // The one that showed it is off the card: the only one left, or the person must pick.
  t.registry.revoke(t.ana.id)
  expect(t.showcases.targets(ref)).toEqual({ targets: [{ nodeId: t.BIA, name: 'Bia' }], preferred: t.BIA })
  testAgent(t.registry, t.W, t.ANA)
  t.edges([[t.BIA, nodeId]])
  await expect(t.showcases.feedback({ ...ref, itemId, choose: true, target: t.ANA })).rejects.toThrow('showcase_no_agent')
  t.edges([])
  await expect(t.showcases.feedback({ ...ref, itemId, choose: true })).rejects.toThrow('showcase_no_agent')
  // Nothing to say, too long, control characters, an item that is not there.
  for (const bad of [{ choose: false, comment: '  ' }, { choose: true, comment: 'x'.repeat(2001) }, { choose: true, comment: 'a\x1bb' }]) await expect(t.showcases.feedback({ ...ref, itemId, ...bad })).rejects.toThrow()
  await expect(t.showcases.feedback({ ...ref, itemId: randomUUID(), choose: true })).rejects.toThrow('showcase_not_found')
  expect(t.command).toHaveBeenCalledTimes(2)
})

it('asks for the target when two are linked and none of them showed it, and says when the engine is down', async () => {
  const t = setup(), third = randomUUID()
  const { nodeId } = await t.show({ items: [{ path: 'a.html' }] }), ref = { workspaceId: t.W, nodeId }, itemId = t.showcases.state(ref)!.items[0].id
  const layout = t.layout()
  t.store.saveLayout(t.W, { ...layout, nodes: [...layout.nodes, node(third, 'agent', 'Caio')] })
  testAgent(t.registry, t.W, third)
  t.edges([[nodeId, t.BIA], [nodeId, third]])
  expect(t.showcases.targets(ref).preferred).toBeNull()
  await expect(t.showcases.feedback({ ...ref, itemId, choose: true })).rejects.toThrow('showcase_target_required')
  t.dispatcher.useEngine({ connect: async () => false, mirror: { agents: new Map() } } as unknown as EngineLink)
  await expect(t.showcases.feedback({ ...ref, itemId, choose: true, target: t.BIA })).resolves.toEqual({ status: 'not_sent', reason: 'engine_unavailable' })
})

it('watches only the item on screen and tells when its file changes', async () => {
  const t = setup()
  const { nodeId } = await t.show({ items: [{ path: 'a.html' }, { path: 'b.md' }] }), ref = { workspaceId: t.W, nodeId }, [a, b] = t.showcases.state(ref)!.items
  await t.showcases.shown({ ...ref, itemId: a.id })
  expect(t.showcases.state(ref)!.shown).toBe(a.id)
  writeFileSync(b.path, '# outro')
  await t.showcases.check()
  expect(t.itemChanged).not.toHaveBeenCalled()
  writeFileSync(a.path, '<p>outro')
  await t.showcases.check(); await t.showcases.check()
  expect(t.itemChanged.mock.calls).toEqual([[{ ...ref, itemId: a.id, missing: false }]])
  rmSync(a.path)
  await t.showcases.check()
  expect(t.itemChanged).toHaveBeenLastCalledWith({ ...ref, itemId: a.id, missing: true })
  // Shown again by the agent: the one on screen reloads, also when the file is the same.
  writeFileSync(a.path, '<p>outro')
  t.itemChanged.mockClear()
  await t.show({ name: 'Vitrine', items: [{ path: 'a.html' }] })
  expect(t.itemChanged).toHaveBeenCalledWith({ ...ref, itemId: a.id, missing: false })
  // Changed and shown again: one reload, not a second one from the next look at the file.
  await t.showcases.check()
  t.itemChanged.mockClear()
  writeFileSync(a.path, '<p>uma versão nova')
  await t.show({ name: 'Vitrine', items: [{ path: 'a.html' }] })
  await t.showcases.check()
  expect(t.itemChanged).toHaveBeenCalledOnce()
  await t.showcases.shown({ ...ref, itemId: null })
  t.itemChanged.mockClear()
  writeFileSync(a.path, '<p>mais outro texto')
  await t.showcases.check()
  expect(t.itemChanged).not.toHaveBeenCalled()
  expect(t.showcases.state(ref)!.shown).toBe(a.id)
  await expect(t.showcases.readText({ ...ref, itemId: a.id })).rejects.toThrow('showcase_not_text')
})

it('leaves nothing of a card removed by either side, or of a removed project, and answers nothing of a closed one', async () => {
  const t = setup(), rows = () => (t.store.db.prepare('SELECT node_id FROM showcases').all() as { node_id: string }[]).map(row => row.node_id)
  const made = async () => { const { nodeId } = await t.show({ items: [{ path: 'a.html' }] }); return { workspaceId: t.W, nodeId } }
  const first = await made()
  t.showcases.remove(first)
  expect(rows()).toEqual([]); expect(t.layout().edges).toEqual([])
  expect(t.prune).toHaveBeenLastCalledWith(first, [])
  expect(t.announced).toHaveBeenLastCalledWith({ workspaceId: t.W, removed: first.nodeId })
  // The renderer's own removal: a layout saved without the card.
  const second = await made(), layout = t.layout()
  t.store.saveLayout(t.W, { ...layout, nodes: layout.nodes.filter(each => each.id !== second.nodeId), edges: [] })
  expect(rows()).toEqual([]); expect(t.showcases.state(second)).toBeNull()
  const third = await made()
  t.store.setClosed(t.W, true)
  t.showcases.closeWorkspace(t.W)
  expect(t.prune).toHaveBeenLastCalledWith(third, [])
  expect(t.showcases.state(third)).toBeNull(); expect(rows()).toEqual([third.nodeId])
  t.store.remove(t.W)
  expect(rows()).toEqual([])
})

it('works from the worktree of the conversation too', async () => {
  const t = setup(), tree = realpathSync.native(mkdtempSync(join(tmpdir(), 'stcore-showcase-tree-')))
  cleanup.push(() => rmSync(tree, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  mkdirSync(join(tree, 'sub')); writeFileSync(join(tree, 'sub', 'x.html'), 'x')
  await expect(t.show({ items: [{ path: join(tree, 'sub', 'x.html') }] })).rejects.toThrow('Outside the project')
  const showcases = new Showcases({ store: t.store, registry: t.registry, requests: t.requests, dispatcher: t.dispatcher, folder: () => tree, changed() {}, itemChanged() {}, prune() {} })
  cleanup.push(() => showcases.close())
  await expect(showcases.show(t.ana, { items: [{ path: 'sub/x.html' }, { path: join(t.folder, 'a.html') }] })).resolves.toMatchObject({ total: 2 })
})

it('keeps a layout save from making a showcase or changing its data', () => {
  const [mine, made, note] = [randomUUID(), randomUUID(), randomUUID()]
  const saved = { nodes: [node(mine, 'showcase', 'Vitrine'), node(note, 'note', 'Nota')], edges: [] }
  const incoming = { nodes: [{ ...node(mine, 'showcase', 'Outro'), position: { x: 9, y: 9 }, data: { title: 'Outro', items: ['x'] } }, node(note, 'note', 'Nota'), node(made, 'showcase', 'Falsa')], edges: [{ id: 'e', source: made, target: note }, { id: 'f', source: mine, target: note }] }
  const result = reconcileShowcases(saved, incoming)
  expect(result.nodes).toEqual([{ ...saved.nodes[0], position: { x: 9, y: 9 } }, saved.nodes[1]])
  expect(result.edges.map(edge => edge.id)).toEqual(['f'])
})
