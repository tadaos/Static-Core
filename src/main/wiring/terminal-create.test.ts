import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from '../store'
import { terminalCreator } from './terminal-create'

const stores: Store[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close() })
function setup(over: { launch?: () => Promise<{ id: string }>; startup?: () => Promise<never> } = {}) {
  const store = new Store(':memory:'); stores.push(store)
  const workspace = store.create('A', process.cwd()), stop = vi.fn(async () => {}), launch = vi.fn(over.launch ?? (async () => ({ id: randomUUID() })))
  const launchStartup = vi.fn(over.startup ?? (async () => ({ prefilled: true, submitted: true, seq: 1 }) as const)), creating = new Map<string, Set<string>>()
  const create = terminalCreator({ store, terminals: { stop } as never }, { launch, launchStartup }, creating)
  return { create: (options: object, naming?: 'auto') => create(workspace.id, { title: 'Terminal', startup: '', autoRun: false, ...options }, { x: 5, y: 6, width: 300, height: 200 }, naming), layout: () => store.workspace(workspace.id).layout, launch, launchStartup, stop, creating, W: workspace.id }
}
it('starts the shell in the card\'s folder, saves the card with no connection and runs its command', async () => {
  const t = setup()
  const made = await t.create({ title: 'Servidor', startup: 'npm run dev', autoRun: true, cwd: __dirname })
  expect(t.launch).toHaveBeenCalledWith(t.W, __dirname)
  expect(t.launchStartup).toHaveBeenCalledWith(made.sessionId, 'npm run dev')
  expect(t.layout()).toMatchObject({ edges: [], nodes: [{ id: made.nodeId, type: 'terminal', position: { x: 5, y: 6 }, width: 300, height: 200, data: { title: 'Servidor', program: 'pwsh', startup: 'npm run dev', autoRun: true, cwd: __dirname, sessionId: made.sessionId } }] })
  // Until the renderer's own save has it.
  expect(t.creating.get(t.W)).toEqual(new Set([made.nodeId]))
  await t.create({}, 'auto')
  expect(t.launch).toHaveBeenLastCalledWith(t.W, process.cwd())
})
it('refuses a folder that does not exist before any launch; a failed launch saves nothing; a failed command keeps the card', async () => {
  const t = setup()
  await expect(t.create({ cwd: 'relativa' })).rejects.toThrow('pasta')
  expect(t.launch).not.toHaveBeenCalled()
  const full = setup({ launch: async () => { throw new Error('Limite de terminais') } })
  await expect(full.create({})).rejects.toThrow('Limite')
  expect(full.layout().nodes).toEqual([])
  const broken = setup({ startup: async () => { throw new Error('boom') } })
  expect((await broken.create({ startup: 'x' })).startup).toEqual({ prefilled: false, submitted: false, reason: 'rejected' })
  expect(broken.layout().nodes).toHaveLength(1)
})
