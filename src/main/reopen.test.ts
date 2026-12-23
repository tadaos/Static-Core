import { describe, expect, it } from 'vitest'
import type { Layout } from '../../packages/protocol'
import { cardReopener, type ReopenDeps, type ReopenOptions } from './reopen'

const W = 'w', NODE = '00000000-0000-4000-8000-000000000001', NOTE = '00000000-0000-4000-8000-000000000003', OLD = 'old'
const WORKSPACE = 'C:\\projetos\\app', OTHER_DIR = 'C:\\outro'
const card = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x', ...data } })
function setup(over: { active?: boolean; launch?: ReopenDeps['launch'] } = {}) {
  let saved: Layout = { nodes: [card(NODE, 'terminal', { title: 'Servidor', program: 'pwsh', sessionId: OLD, startup: 'npm run dev', autoRun: true }), card(NOTE, 'note', {})], edges: [{ id: 'e', source: NODE, target: NOTE }] }
  const calls = { launches: [] as string[][], stopped: [] as string[], startups: [] as [string, string, boolean | undefined][], current: undefined as (() => boolean) | undefined }
  let count = 0
  const deps: ReopenDeps = {
    layout: () => JSON.parse(JSON.stringify(saved)),
    save: (_, layout) => { saved = JSON.parse(JSON.stringify(layout)) },
    active: () => over.active ?? false,
    launch: over.launch ?? (async (...args) => { calls.launches.push(args); return { id: `new-${++count}` } }),
    stop: id => { calls.stopped.push(id) },
    workspaceCwd: () => WORKSPACE,
    launchStartup: async (id, command, options) => { calls.startups.push([id, command, options?.enter]); calls.current = options?.current; return { prefilled: true, submitted: true, seq: 1 } },
    isDirectory: path => path === OTHER_DIR
  }
  const reopen = cardReopener(deps)
  return { calls, reopen: (options?: ReopenOptions) => reopen(W, NODE, options), other: reopen, saved: () => saved, edit: (change: (layout: Layout) => void) => { change(saved) } }
}
const held = () => { let resolve!: (value: { id: string }) => void; const promise = new Promise<{ id: string }>(done => { resolve = done }); return { promise, resolve } }

describe('reopen a Terminal card', () => {
  it('starts a shell in the card\'s folder and runs its command; the card keeps the rest and its edges', async () => {
    const t = setup()
    expect(await t.reopen()).toEqual({ sessionId: 'new-1', startup: { prefilled: true, submitted: true, seq: 1 } })
    expect(t.calls.launches).toEqual([[W, WORKSPACE]])
    expect(t.calls.startups).toEqual([['new-1', 'npm run dev', undefined]])
    expect(t.saved().nodes[0].data).toEqual({ title: 'Servidor', program: 'pwsh', sessionId: 'new-1', startup: 'npm run dev', autoRun: true })
    expect(t.saved().edges.map(edge => edge.id)).toEqual(['e'])
    t.edit(layout => { layout.nodes[0].data.cwd = OTHER_DIR })
    await t.reopen({ enter: false })
    expect(t.calls.launches.at(-1)).toEqual([W, OTHER_DIR])
    expect(t.calls.startups.at(-1)).toEqual(['new-2', 'npm run dev', false])
    // The options changed after: what was composed from them is stale.
    expect(t.calls.current!()).toBe(true)
    t.edit(layout => { layout.nodes[0].data.startup = 'outro' })
    expect(t.calls.current!()).toBe(false)
  })
  it('refuses a running terminal, a card of another kind and a second reopen at once', async () => {
    await expect(setup({ active: true }).reopen()).rejects.toThrow('ainda está ativo')
    await expect(setup().other(W, NOTE)).rejects.toThrow('inexistente')
    const launch = held(), t = setup({ launch: () => launch.promise })
    const first = t.reopen()
    await expect(t.reopen()).rejects.toThrow('já está sendo reaberto')
    launch.resolve({ id: 'late' })
    await expect(first).resolves.toMatchObject({ sessionId: 'late' })
  })
  it('stops the new shell when the card was removed, changed or the opening cancelled meanwhile', async () => {
    for (const [change, reason] of [[(t: ReturnType<typeof setup>) => t.edit(layout => { layout.nodes = [] }), 'removido'], [(t: ReturnType<typeof setup>) => t.edit(layout => { layout.nodes[0].data.sessionId = 'outra' }), 'mudou'], [(_: unknown, abort: AbortController) => abort.abort(), 'cancelada']] as const) {
      const launch = held(), t = setup({ launch: () => launch.promise }), abort = new AbortController()
      const reopening = t.reopen({ signal: abort.signal })
      change(t, abort)
      launch.resolve({ id: 'late' })
      await expect(reopening).rejects.toThrow(reason)
      expect(t.calls.stopped).toEqual(['late'])
      expect(t.calls.startups).toEqual([])
    }
  })
})
