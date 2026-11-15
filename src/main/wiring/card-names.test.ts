import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('electron', () => ({ app: { getPath: () => mkdtempSync(join(tmpdir(), 'names-')) }, dialog: {} }))
import { Store } from '../store'
import { forwardNoteCards } from './note-events'
import { wireTerminals } from './ipc-terminals'
import { wireWorkspaces } from './ipc-workspaces'
import type { Layout } from '../../../packages/protocol'

// plano-nomes-unicos N1: the title is main's (terminal:create, card:rename, card:configure, layout:save, note create).
const stores: Store[] = []
afterEach(() => { for (const store of stores.splice(0)) store.db.close() })
function setup() {
  const store = new Store(':memory:'); stores.push(store)
  const workspace = store.create('A', 'C:/A')
  const handlers = new Map<string, (...args: any[]) => any>()
  const window = { isDestroyed: () => false, webContents: { send() {} }, once() {} }
  const noteCards = forwardNoteCards(store, window as never)
  const stopped: string[] = []
  let gate: Promise<void> | undefined, open: () => void = () => {}
  const core = { store, id: z.string().uuid(), registry: { list: () => [] }, terminals: { stop: async (id: string) => { stopped.push(id) } }, roleList: () => [], links: { componentCards() {} }, noteCards,
    handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) }
  const launches = { closing: new Set(), launching: new Map(), launchStartup: async () => ({ prefilled: false, submitted: false }),
    launch: async () => { await gate; return { id: randomUUID() } } }
  const cards = { withProviderIds: (_: string, layout: Layout) => layout }
  const { creating } = wireWorkspaces(core as never, launches as never, { interruptPortals() {} } as never, cards as never, (() => ({})) as never)
  wireTerminals(core as never, launches as never, cards as never, creating, (() => ({})) as never)
  const call = (name: string, ...args: unknown[]) => Promise.resolve().then(() => handlers.get(name)!(...args))
  const titles = () => store.workspace(workspace.id).layout.nodes.map(node => node.data.title)
  const hold = () => { gate = new Promise<void>(resolve => { open = resolve }) }
  const go = () => { gate = undefined; open() }
  return { store, workspace, call, titles, stopped, hold, go }
}
const area = { x: 0, y: 0, width: 300, height: 200 }
const shell = (title: string, naming?: 'auto' | 'exact') => ({ title, preset: 'shell', startup: '', autoResume: false, ...(naming ? { naming } : {}) })
const note = (title: string, id = randomUUID()) => ({ id, type: 'note', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title } })

describe('card names in main', () => {
  it('terminal:create: auto numbers, exact refuses before the launch', async () => {
    const w = setup()
    expect((await w.call('terminal:create', w.workspace.id, shell('Claude', 'auto'), area)).title).toBe('Claude')
    expect((await w.call('terminal:create', w.workspace.id, shell('claude', 'auto'), area)).title).toBe('claude #2')
    await expect(w.call('terminal:create', w.workspace.id, shell('CLAUDE'), area)).rejects.toThrow('Já existe outro card chamado "CLAUDE"')
    expect(w.titles()).toEqual(['Claude', 'claude #2'])
    expect(w.stopped).toHaveLength(0)
    // 80 code points with an emoji (81 UTF-16 units): accepted by create and configure as by rename; 81 refused.
    const emoji = `${'a'.repeat(79)}😀`
    const { nodeId, title } = await w.call('terminal:create', w.workspace.id, shell(emoji), area)
    expect(title).toBe(emoji)
    await w.call('card:configure', w.workspace.id, nodeId, shell(emoji))
    expect(await w.call('card:rename', w.workspace.id, nodeId, emoji)).toEqual({ title: emoji })
    await expect(w.call('card:configure', w.workspace.id, nodeId, shell(`${emoji}b`))).rejects.toThrow()
    await expect(w.call('terminal:create', w.workspace.id, shell(`${emoji}b`), area)).rejects.toThrow()
  })
  it('terminal:create concurrent: auto gets distinct names; exact that lost the race stops its session', async () => {
    const w = setup()
    w.hold()
    const a = w.call('terminal:create', w.workspace.id, shell('Claude', 'auto'), area), b = w.call('terminal:create', w.workspace.id, shell('Claude', 'auto'), area)
    const c = w.call('terminal:create', w.workspace.id, shell('Codex'), area), d = w.call('terminal:create', w.workspace.id, shell('codex'), area)
    await new Promise(resolve => setTimeout(resolve, 0))
    w.go()
    const results = await Promise.allSettled([a, b, c, d])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'rejected'])
    expect(w.titles()).toEqual(['Claude', 'Claude #2', 'Codex'])
    expect(w.stopped).toHaveLength(1)
  })
  it('card:rename: cleans, refuses a taken name (any type, any case) and invalid ones; a late save does not undo it', async () => {
    const w = setup(), a = note('A'), b = note('B')
    await w.call('layout:save', w.workspace.id, { nodes: [a, b], edges: [] })
    expect(await w.call('card:rename', w.workspace.id, a.id, '  Plano \n do dia ')).toEqual({ title: 'Plano do dia' })
    await expect(w.call('card:rename', w.workspace.id, a.id, 'b')).rejects.toThrow('Já existe outro card chamado "b"')
    for (const bad of [' ', 'x'.repeat(81), randomUUID()]) await expect(w.call('card:rename', w.workspace.id, a.id, bad)).rejects.toThrow()
    // Case of its own name only: allowed.
    expect(await w.call('card:rename', w.workspace.id, b.id, 'b')).toEqual({ title: 'b' })
    expect((await w.call('layout:save', w.workspace.id, { nodes: [a, b], edges: [] }) as { titles: unknown }).titles).toEqual({ [a.id]: 'Plano do dia', [b.id]: 'b' })
    expect(w.titles()).toEqual(['Plano do dia', 'b'])
  })
  it('card:configure refuses another card’s name; a late save keeps the configured one', async () => {
    const w = setup(), other = note('Outro')
    const { nodeId } = await w.call('terminal:create', w.workspace.id, shell('T'), area)
    await w.call('layout:save', w.workspace.id, { nodes: [...w.store.workspace(w.workspace.id).layout.nodes, other], edges: [] })
    await expect(w.call('card:configure', w.workspace.id, nodeId, shell('outro'))).rejects.toThrow('Já existe')
    await w.call('card:configure', w.workspace.id, nodeId, shell('Novo'))
    const late = w.store.workspace(w.workspace.id).layout
    late.nodes[0].data.title = 'T'
    expect((await w.call('layout:save', w.workspace.id, late)).titles).toEqual({ [nodeId]: 'Novo' })
    expect(w.titles()).toEqual(['Novo', 'Outro'])
  })
  it('layout:save: new nodes cleaned and made unique after creating and note create are merged', async () => {
    const w = setup(), card = note('Card')
    await w.call('layout:save', w.workspace.id, { nodes: [card], edges: [] })
    // The CLI creates "Nota" while the renderer, with an older layout, adds its own "Nota": the renderer's is renumbered.
    const cli = w.store.createNote(w.workspace.id, card.id, 'x', 'Nota').node
    const mine = note('Nota'), empty = note('  '), id = note(randomUUID())
    const result = await w.call('layout:save', w.workspace.id, { nodes: [card, mine, empty, id], edges: [] })
    expect(w.titles()).toEqual(['Card', 'Nota #2', 'Nota #3', 'Nota #4', 'Nota'])
    expect(result.titles).toEqual({ [mine.id]: 'Nota #2', [empty.id]: 'Nota #3', [id.id]: 'Nota #4' })
    expect(w.store.workspace(w.workspace.id).layout.nodes.at(-1)!.id).toBe(cli.id)
    // Nothing changed: an empty map.
    expect((await w.call('layout:save', w.workspace.id, w.store.workspace(w.workspace.id).layout)).titles).toEqual({})
  })
})
