import { describe, expect, it } from 'vitest'
import type { Layout, ReopenResult } from '../../packages/protocol'
import { DEFAULT_PRESETS } from './presets'
import { NO_STARTUP, cardReopener, type ReopenDeps } from './reopen'
import type { StartupCard } from './startup-launch'

const W = '00000000-0000-4000-8000-00000000000a', NODE = '00000000-0000-4000-8000-000000000001', PEER = '00000000-0000-4000-8000-000000000002', NOTE = '00000000-0000-4000-8000-000000000003'
const OLD = '00000000-0000-4000-8000-0000000000f1', CONVERSATION = '00000000-0000-4000-8000-0000000000c1'
const WORKSPACE = 'C:\\projetos\\app', OTHER_DIR = 'C:\\outro'
const terminal = (id: string, data: Record<string, unknown>) => ({ id, type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'x', ...data } })
function setup(over: { active?: boolean; launch?: ReopenDeps['launch']; directories?: string[] } = {}) {
  let saved: Layout = {
    nodes: [terminal(NODE, { title: 'Revisor', program: 'claude', sessionId: OLD, providerId: CONVERSATION, role: { name: 'revisor', hash: 'old' } }), terminal(PEER, { program: 'codex', sessionId: 'peer' }), { ...terminal(NOTE, {}), type: 'note' }],
    edges: [{ id: 'e1', source: NODE, target: PEER }, { id: 'e2', source: NODE, target: NOTE }, { id: 'e3', source: PEER, target: NOTE }]
  }
  const calls = { launches: [] as unknown[][], stopped: [] as string[], startups: [] as [StartupCard, string][], enters: [] as (boolean | undefined)[] }
  let count = 0
  const deps: ReopenDeps = {
    layout: () => JSON.parse(JSON.stringify(saved)),
    save: (_, layout) => { saved = JSON.parse(JSON.stringify(layout)) },
    sessions: () => [{ id: OLD, provider: 'claude', active: over.active ?? false }],
    launch: over.launch ?? (async (...args) => { calls.launches.push(args); return { id: `new-${++count}`, generation: 1 } }),
    stop: id => { calls.stopped.push(id) },
    workspaceCwd: () => WORKSPACE,
    presets: () => DEFAULT_PRESETS,
    launchStartup: async (card, command, options) => { calls.startups.push([card, command]); calls.enters.push(options?.enter); return command ? { prefilled: true, submitted: true, seq: 1 } : { prefilled: false, submitted: false, reason: 'empty' } },
    isDirectory: path => (over.directories ?? [OTHER_DIR]).includes(path)
  }
  return { deps, calls, saved: () => saved, edit: (change: (layout: Layout) => void) => { change(saved) } }
}
function deferred() {
  let resolve!: (value: ReopenResult['session']) => void
  const promise = new Promise<ReopenResult['session']>(done => { resolve = done })
  return { promise, resolve }
}
const card = (sessionId: string, preset: string) => ({ workspaceId: W, nodeId: NODE, sessionId, preset })

describe('reopen a card (§6.1 §3-4)', () => {
  it('a legacy agent card becomes a migrated Terminal that runs its startup with Enter; its edges stay as they are', async () => {
    const { deps, calls, saved } = setup()
    const result = await cardReopener(deps)(W, NODE, { resume: false })
    expect(calls.launches).toEqual([[W, 'pwsh', null, WORKSPACE]])
    // The role is not the Terminal's; its conversation is the migrated data.agent, born in the workspace's cwd.
    expect(saved().nodes[0].data).toEqual({ title: 'Revisor', program: 'pwsh', sessionId: 'new-1', preset: 'claude', startup: 'claude', autoResume: true, agent: { provider: 'claude', providerId: CONVERSATION, cwd: WORKSPACE } })
    expect(calls.startups).toEqual([[card('new-1', 'claude'), 'claude']])
    expect(result).toEqual({ session: { id: 'new-1', generation: 1 }, program: 'pwsh', startup: { prefilled: true, submitted: true, seq: 1 } })
    expect(saved().edges.map(edge => edge.id)).toEqual(['e1', 'e2', 'e3'])
  })
  it('Continuar runs the startup with the exact resume, or the startup alone with the reason; a Shell refuses before launching', async () => {
    const { deps, calls, edit } = setup()
    const reopen = cardReopener(deps)
    expect((await reopen(W, NODE, { resume: true })).resume).toEqual({ resume: 'exact' })
    expect(calls.startups.at(-1)![1]).toBe(`claude --resume ${CONVERSATION}`)
    edit(layout => { layout.nodes[0].data = { title: 'T', program: 'codex', sessionId: OLD } })
    expect((await reopen(W, NODE, { resume: true })).resume).toEqual({ resume: 'indeterminate', reason: 'indeterminate', detailCode: 'no_saved_agent' })
    expect(calls.startups.at(-1)![1]).toBe('codex')
    edit(layout => { layout.nodes[0].data = { title: 'T', program: 'pwsh', sessionId: OLD } })
    await expect(reopen(W, NODE, { resume: true })).rejects.toThrow(NO_STARTUP)
    expect(calls.launches).toHaveLength(2)
  })
  it('a Claude conversation never prompted (no transcript on disk) launches fresh instead of a failing --resume (D39)', async () => {
    const { deps, calls } = setup()
    const asked: unknown[][] = []
    const reopen = cardReopener({ ...deps, conversationSaved: (...args) => { asked.push(args); return false } })
    expect((await reopen(W, NODE, { resume: true })).resume).toEqual({ resume: 'indeterminate', reason: 'indeterminate', detailCode: 'no_saved_agent' })
    expect(calls.startups.at(-1)![1]).toBe('claude')
    expect(asked).toEqual([['claude', CONVERSATION, WORKSPACE]])
  })
  it('a Terminal starts in its cwd, and its conversation resumes only there; a gone preset still runs its startup', async () => {
    const { deps, calls, edit } = setup()
    const reopen = cardReopener(deps)
    const options = { title: 'T', program: 'pwsh', preset: 'codex', startup: 'codex -m o3', autoResume: true, cwd: OTHER_DIR, agent: { provider: 'codex', providerId: CONVERSATION, cwd: OTHER_DIR } }
    edit(layout => { layout.nodes[0].data = { ...options, sessionId: OLD } })
    expect((await reopen(W, NODE, { resume: true })).resume).toEqual({ resume: 'exact' })
    expect(calls.launches.at(-1)).toEqual([W, 'pwsh', null, OTHER_DIR])
    expect(calls.startups.at(-1)).toEqual([card('new-1', 'codex'), `codex resume ${CONVERSATION} -m o3`])
    // The card's directory is gone: the workspace's, where this conversation was not born.
    const { deps: gone, calls: goneCalls, edit: goneEdit } = setup({ directories: [] })
    goneEdit(layout => { layout.nodes[0].data = { ...options, sessionId: OLD } })
    expect((await cardReopener(gone)(W, NODE, { resume: true })).resume).toEqual({ resume: 'indeterminate', reason: 'cwd_changed' })
    expect(goneCalls.launches.at(-1)).toEqual([W, 'pwsh', null, WORKSPACE])
    expect(goneCalls.startups.at(-1)![1]).toBe('codex -m o3')
    edit(layout => { layout.nodes[0].data = { ...options, preset: 'gone', startup: 'gone --x', sessionId: 'new-1' } })
    expect(await reopen(W, NODE, { resume: false })).toMatchObject({ startup: { submitted: true } })
    expect(calls.startups.at(-1)).toEqual([card('new-2', 'gone'), 'gone --x'])
    edit(layout => { layout.nodes[0].data.sessionId = 'new-2' })
    expect((await reopen(W, NODE, { resume: true })).resume).toEqual({ resume: 'none' })
    // A Shell's Reabrir has nothing to run.
    edit(layout => { layout.nodes[0].data = { title: 'T', program: 'pwsh', sessionId: 'new-3', preset: 'shell', startup: '', autoResume: false } })
    expect((await reopen(W, NODE, { resume: false })).startup).toEqual({ prefilled: false, submitted: false, reason: 'empty' })
    // enter goes to the launcher (the boot's autoResume off: typed only).
    expect(calls.enters.at(-1)).toBe(undefined)
    edit(layout => { layout.nodes[0].data = { ...options, sessionId: 'new-4' } })
    await reopen(W, NODE, { resume: true, enter: false })
    expect(calls.enters.at(-1)).toBe(false)
  })
  it('refuses while the card session is still active', async () => {
    const { deps, calls } = setup({ active: true })
    await expect(cardReopener(deps)(W, NODE, { resume: false })).rejects.toThrow('ainda está ativo')
    expect(calls.launches).toEqual([])
  })
  it('starts one session for two clicks while the launch is pending', async () => {
    const pending = deferred(), launches: unknown[] = []
    const { deps, saved } = setup({ launch: async (...args) => { launches.push(args); return pending.promise } })
    const reopen = cardReopener(deps)
    const first = reopen(W, NODE, { resume: false })
    await expect(reopen(W, NODE, { resume: true })).rejects.toThrow('já está sendo reaberto')
    pending.resolve({ id: 'new-1', generation: 1 })
    await first
    expect(launches).toHaveLength(1)
    expect(saved().nodes[0].data.sessionId).toBe('new-1')
    // Once settled the card can be reopened again.
    await expect(reopen(W, NODE, { resume: false })).resolves.toBeTruthy()
  })
  for (const [label, change, message] of [
    ['removed', (layout: Layout) => { layout.nodes.splice(0, 1) }, 'removido'],
    ['bound to another session', (layout: Layout) => { layout.nodes[0].data.sessionId = 'other' }, 'mudou'],
  ] as const) it(`stops the new session when the card was ${label} during the launch`, async () => {
    const pending = deferred()
    const { deps, calls, edit, saved } = setup({ launch: async () => pending.promise })
    const reopening = cardReopener(deps)(W, NODE, { resume: false })
    await Promise.resolve()
    edit(change)
    const before = JSON.stringify(saved())
    pending.resolve({ id: 'orphan', generation: 1 })
    await expect(reopening).rejects.toThrow(message)
    expect(calls.stopped).toEqual(['orphan'])
    expect(JSON.stringify(saved())).toBe(before)
    expect(calls.startups).toEqual([])
  })
  it('the attempt is bound to the options it was composed from: a card:configure during the launch makes it stale; the signal goes to the launcher', async () => {
    const pending = deferred(), seen: { current?: () => boolean; signal?: AbortSignal }[] = []
    const { deps, edit } = setup({ launch: async () => pending.promise })
    deps.launchStartup = async (_, __, options) => { seen.push({ current: options?.current, signal: options?.signal }); return { prefilled: true, submitted: true, seq: 1 } }
    const signal = new AbortController().signal
    const reopening = cardReopener(deps)(W, NODE, { resume: false, enter: true, signal })
    await Promise.resolve()
    pending.resolve({ id: 'new-1', generation: 1 })
    await reopening
    expect(seen[0].signal).toBe(signal)
    expect(seen[0].current!()).toBe(true)
    // autoResume turned off (or the startup, preset or cwd changed) by card:configure: the line is no longer current.
    edit(layout => { Object.assign(layout.nodes[0].data, { preset: 'claude', startup: 'claude', autoResume: false }) })
    expect(seen[0].current!()).toBe(false)
  })
  it('a hung boot reopen gives up its lease at the abort: a manual reopen goes on, and the late launch stops only its own session', async () => {
    const hung = deferred()
    let first = true
    const { deps, calls, saved } = setup({ launch: async (...args) => { calls.launches.push(args); if (first) { first = false; return hung.promise } return { id: 'manual', generation: 1 } } })
    const reopen = cardReopener(deps), boot = new AbortController()
    const booting = reopen(W, NODE, { resume: false, enter: true, signal: boot.signal })
    await Promise.resolve()
    boot.abort('timeout')
    await expect(reopen(W, NODE, { resume: false })).resolves.toMatchObject({ session: { id: 'manual' } })
    hung.resolve({ id: 'late', generation: 1 })
    await expect(booting).rejects.toThrow('A reabertura foi cancelada')
    expect(calls.stopped).toEqual(['late'])
    expect(saved().nodes[0].data.sessionId).toBe('manual')
    expect(calls.startups.map(([card]) => card.sessionId)).toEqual(['manual'])
  })
})
