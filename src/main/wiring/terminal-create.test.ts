import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('electron', () => ({ app: { getPath: () => mkdtempSync(join(tmpdir(), 'tcreate-')) }, dialog: {} }))
import { Store } from '../store'
import { forwardNoteCards } from './note-events'
import { wireTerminals } from './ipc-terminals'
import { wireWorkspaces } from './ipc-workspaces'
import { agentTerminalCreator } from './terminal-create'
import { edgeConnections } from '../connections'
import { DEFAULT_PRESETS } from '../presets'
import type { CanvasNode, Layout } from '../../../packages/protocol'

// plano-migracao T: `stcore terminal create` through main's own create (the IPC's), with canvas:card and reconcile.
const stores: Store[] = []
afterEach(() => { for (const store of stores.splice(0)) store.db.close() })
const terminal = (title: string, sessionId: string, x = 0): CanvasNode => ({ id: randomUUID(), type: 'terminal', schemaVersion: 1, position: { x, y: 10 }, width: 300, height: 200, data: { title, program: 'pwsh', preset: 'shell', startup: '', autoResume: false, sessionId } } as CanvasNode)
function setup(options: { launchError?: Error; startupError?: Error } = {}) {
  const store = new Store(':memory:'); stores.push(store)
  const workspace = store.create('A', 'C:/A')
  const handlers = new Map<string, (...args: any[]) => any>()
  const sent: { channel: string; change: any }[] = []
  const window = { isDestroyed: () => false, webContents: { send(channel: string, change: unknown) { sent.push({ channel, change }) } }, once() {} }
  const noteCards = forwardNoteCards(store, window as never)
  const launched: unknown[][] = [], startups: unknown[][] = []
  const core = { store, id: z.string().uuid(), registry: { list: () => [] }, terminals: { stop: async () => {} }, roleList: () => [], links: { componentCards() {} }, noteCards,
    handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) }
  const launches = { closing: new Set(), launching: new Map(),
    launchStartup: async (...args: unknown[]) => { startups.push(args); if (options.startupError) throw options.startupError; return { prefilled: true, submitted: true, seq: 1 } },
    launch: async (...args: unknown[]) => { launched.push(args); if (options.launchError) throw options.launchError; return { id: randomUUID() } } }
  const cards = { withProviderIds: (_: string, layout: Layout) => layout }
  const { creating } = wireWorkspaces(core as never, launches as never, { interruptPortals() {} } as never, cards as never, (() => ({})) as never)
  const { createTerminal } = wireTerminals(core as never, launches as never, cards as never, creating, (() => ({})) as never)
  const create = agentTerminalCreator(store, createTerminal, () => [...DEFAULT_PRESETS])
  // The creator's card and a third one, both on the canvas, not linked.
  const creatorSession = randomUUID(), thirdSession = randomUUID()
  const creator = terminal('Fable', creatorSession), third = terminal('Outro', thirdSession, 900)
  store.saveLayout(workspace.id, { nodes: [creator, third], edges: [] })
  const sessions = new Map<string, { workspaceId: string; shellId?: string }>([[creatorSession, { workspaceId: workspace.id }], [thirdSession, { workspaceId: workspace.id }]])
  const { connected } = edgeConnections(store, { get: (id: string) => { const s = sessions.get(id); if (!s) throw new Error('unknown'); return { id, ...s } } } as never)
  const call = (name: string, ...args: unknown[]) => Promise.resolve().then(() => handlers.get(name)!(...args))
  const layout = () => store.workspace(workspace.id).layout
  const caller = { workspaceId: workspace.id, cardSession: creatorSession }
  return { store, workspace, create, caller, creator, third, thirdSession, sessions, connected, call, layout, launched, startups, sent }
}

describe('stcore terminal create (plano-migracao T)', () => {
  it('a preset of presets.json: pwsh in the workspace cwd with no role, its startup, to the right of the caller, linked only to it', async () => {
    const w = setup()
    const result = await w.create(w.caller, { preset: 'codex' })
    expect(result).toMatchObject({ name: 'Codex', startup: { submitted: true } })
    // launch(workspaceId, program, role, resume, cwd): no role, the workspace's cwd (nothing from the caller).
    expect(w.launched).toEqual([[w.workspace.id, 'pwsh', null, undefined, 'C:/A']])
    expect(w.startups[0][1]).toBe('codex')
    const node = w.layout().nodes.find(n => n.id === result.nodeId)!
    expect(node).toMatchObject({ type: 'terminal', position: { x: 324, y: 10 }, width: 300, height: 200, data: { title: 'Codex', preset: 'codex', startup: 'codex', autoResume: true, program: 'pwsh', sessionId: result.sessionId } })
    expect(node.data.cwd).toBeUndefined()
    expect(w.layout().edges).toEqual([{ id: expect.any(String), source: w.creator.id, target: result.nodeId }])
    w.sessions.set(result.sessionId, { workspaceId: w.workspace.id })
    expect(w.connected(w.caller.cardSession, result.sessionId)).toBe(true)
    expect(w.connected(result.sessionId, w.caller.cardSession)).toBe(true)
    expect(w.connected(w.thirdSession, result.sessionId)).toBe(false)
    // canvas:card, with note:card as its alias, carries the node and its one edge.
    expect(w.sent.map(s => s.channel)).toEqual(['canvas:card', 'note:card'])
    expect(w.sent[0].change).toEqual({ workspaceId: w.workspace.id, added: { node, edges: w.layout().edges } })
  })
  it('an unknown preset, or a caller whose card is not on the canvas, is refused before any launch', async () => {
    const w = setup(), before = JSON.stringify(w.layout())
    await expect(w.create(w.caller, { preset: 'nope' })).rejects.toThrow('Preset nope não existe')
    await expect(w.create({ ...w.caller, cardSession: randomUUID() }, { preset: 'shell' })).rejects.toThrow('Your card is not on the canvas yet')
    expect(w.launched).toHaveLength(0)
    expect(JSON.stringify(w.layout())).toBe(before)
    expect(w.sent).toHaveLength(0)
  })
  it('the PTY limit: the launch fails, nothing is saved or announced', async () => {
    const w = setup({ launchError: new Error('Limite de terminais por instância atingido') }), before = JSON.stringify(w.layout())
    await expect(w.create(w.caller, { preset: 'claude' })).rejects.toThrow('Limite de terminais')
    expect(JSON.stringify(w.layout())).toBe(before)
    expect(w.sent).toHaveLength(0)
  })
  it('a repeated name gets " #N"; --name is cleaned and checked as a card name', async () => {
    const w = setup()
    expect((await w.create(w.caller, { preset: 'claude', name: 'Revisor' })).name).toBe('Revisor')
    expect((await w.create(w.caller, { preset: 'claude', name: 'revisor' })).name).toBe('revisor #2')
    expect((await w.create(w.caller, { preset: 'shell', name: 'Fable' })).name).toBe('Fable #2')
    expect((await w.create(w.caller, { preset: 'shell' })).name).toBe('Terminal')
    await expect(w.create(w.caller, { preset: 'shell', name: randomUUID() })).rejects.toThrow()
    expect(w.launched).toHaveLength(4)
  })
  it('a startup that fails after the card exists: the card stays and the reply says so', async () => {
    const w = setup({ startupError: new Error('boom') })
    const result = await w.create(w.caller, { preset: 'codex' })
    expect(result.startup).toEqual({ prefilled: false, submitted: false, reason: 'rejected' })
    expect(w.layout().nodes.some(n => n.id === result.nodeId)).toBe(true)
  })
  it('a late layout:save from the renderer (sent before it learned the card) keeps node and edge, until a save of its own agrees', async () => {
    const w = setup()
    const stale = structuredClone(w.layout())
    const result = await w.create(w.caller, { preset: 'shell' })
    const edges = w.layout().edges
    await w.call('layout:save', w.workspace.id, stale)
    expect(w.layout().nodes.map(n => n.id)).toContain(result.nodeId)
    expect(w.layout().edges).toEqual(edges)
    // Twice: still kept (the renderer has not agreed yet), and never duplicated.
    await w.call('layout:save', w.workspace.id, stale)
    expect(w.layout().nodes.filter(n => n.id === result.nodeId)).toHaveLength(1)
    expect(w.layout().edges).toEqual(edges)
    // The renderer's own save with the card and without the edge (the user removed it): the removal stands.
    const agreed = structuredClone(w.layout()); agreed.edges = []
    await w.call('layout:save', w.workspace.id, agreed)
    await w.call('layout:save', w.workspace.id, structuredClone(agreed))
    expect(w.layout().edges).toEqual([])
  })
  it('terminal:create (the renderer\'s) is unchanged: no edge, no announcement', async () => {
    const w = setup()
    const created = await w.call('terminal:create', w.workspace.id, { title: 'Claude', preset: 'claude', startup: 'claude', autoResume: true, naming: 'auto' }, { x: 5, y: 6, width: 300, height: 200 })
    expect(created).toMatchObject({ title: 'Claude', startup: { submitted: true } })
    expect(w.layout().edges).toEqual([])
    expect(w.sent).toHaveLength(0)
  })
})
