import { describe, expect, it } from 'vitest'
import { AutoResumeProgress, type AutoResumeReadinessReason, type AutoResumeReadyResult, type DeliveryBinding, type ReopenResult, type StartupResult } from '../../packages/protocol'
import { AutoResume, type AutoResumeDeps, type BootCard } from './auto-resume'

const W = '00000000-0000-4000-8000-00000000000a'
const node = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const session = (n: number) => `00000000-0000-4000-8000-0000000000${n}0`
const entered: StartupResult = { prefilled: true, submitted: true, seq: 3 }
type Setup = { cards: Record<string, BootCard>; noAutorun?: boolean; reopen?: (nodeId: string, options: { resume: boolean; enter: boolean; signal: AbortSignal }) => Promise<ReopenResult> | ReopenResult; ready?: (binding: DeliveryBinding, signal: AbortSignal, onReadiness: (reason: AutoResumeReadinessReason | null) => void) => Promise<AutoResumeReadyResult>; association?: AutoResumeDeps['association'] }
function setup(over: Setup) {
  const calls = { reopen: [] as [string, { resume: boolean; enter: boolean }][], ready: [] as string[], events: [] as AutoResumeProgress[] }
  const budgets: AbortController[] = []
  let time = 0
  const deps: AutoResumeDeps = {
    clock: { now: () => time, wallNow: () => 1000 + time },
    // The test runs the budget out by hand (expire).
    deadline: (_, parent) => { const budget = new AbortController(); budgets.push(budget); parent.addEventListener('abort', () => budget.abort()); return budget.signal },
    noAutorun: over.noAutorun ?? false,
    card: (_, nodeId) => over.cards[nodeId],
    reopen: async (_, nodeId, { resume, enter, signal }) => {
      calls.reopen.push([nodeId, { resume, enter }])
      if (over.reopen) return over.reopen(nodeId, { resume, enter, signal })
      const n = Object.keys(over.cards).indexOf(nodeId) + 1
      return { session: { id: session(n), generation: 1 }, program: 'pwsh', granted: {}, startup: enter ? entered : over.cards[nodeId].startup ? { prefilled: true, submitted: false, reason: over.noAutorun ? 'no_autorun' : 'opt_out' } : { prefilled: false, submitted: false, reason: 'empty' }, ...(resume ? { resume: over.cards[nodeId].agent ? { resume: 'exact' } : { resume: 'indeterminate', reason: 'indeterminate', detailCode: 'no_saved_agent' } } : {}) } as ReopenResult
    },
    waitBinding: async (workspaceId, nodeId, cardId) => ({ workspaceId, nodeId, cardId, agentId: `${cardId}-agent`, generation: 1 }),
    observeReady: (binding, signal, onReadiness) => { calls.ready.push(binding.nodeId); return over.ready ? over.ready(binding, signal, onReadiness) : Promise.resolve({ ready: true, reason: null, detailCode: null }) },
    providers: preset => ({ detector: preset === 'claude' || preset === 'codex' }),
    association: over.association ?? (() => 'unchanged'),
    emit: progress => { calls.events.push(AutoResumeProgress.parse(progress)) }
  }
  const resume = new AutoResume(deps)
  const states = (nodeId: string) => calls.events.filter(event => event.nodeId === nodeId).map(event => event.reason ? `${event.state}/${event.reason}` : event.state)
  const last = (nodeId: string) => resume.snapshot(W).items.find(item => item.nodeId === nodeId)!
  return { resume, calls, states, last, expire: (index = 0) => budgets[index]!.abort(), tick: (ms: number) => { time += ms } }
}
const claude: BootCard = { preset: 'claude', startup: 'claude --model opus', autoResume: true, agent: true }
const codex: BootCard = { preset: 'codex', startup: 'codex', autoResume: true, agent: false }
const shell: BootCard = { preset: 'shell', startup: '', autoResume: false, agent: false }
const cards = (...list: BootCard[]) => Object.fromEntries(list.map((card, i) => [node(i + 1), card]))
const all = (setupCards: Record<string, BootCard>) => Object.keys(setupCards).map(nodeId => ({ workspaceId: W, nodeId }))

describe('the boot auto-resume (§6.5 §3)', () => {
  it('restores Claude with its id, Codex without one and a Shell, only through reopen', async () => {
    const list = cards(claude, codex, shell)
    const { resume, calls, states, last } = setup({ cards: list })
    await resume.start(all(list))
    expect(calls.reopen).toEqual([[node(1), { resume: true, enter: true }], [node(2), { resume: true, enter: true }], [node(3), { resume: false, enter: false }]])
    expect(states(node(1))).toEqual(['queued', 'launching', 'launching', 'waiting_ready', 'ready'])
    expect(last(node(1))).toMatchObject({ cardId: session(1), generation: 1, resume: 'exact', association: 'saved', warnings: [], deadlineAt: 61000 })
    // Codex has no conversation saved: the startup alone, the warning kept once ready.
    expect(last(node(2))).toMatchObject({ state: 'ready', resume: 'indeterminate', warnings: ['indeterminate'], detailCode: 'no_saved_agent', association: 'absent' })
    expect(states(node(3))).toEqual(['queued', 'prefilling', 'prefilling', 'skipped/empty'])
    expect(calls.ready).toEqual([node(1), node(2)])
    // The seq grows by operation; the snapshot holds each card's last state.
    expect(calls.events.filter(event => event.nodeId === node(1)).map(event => event.seq)).toEqual([0, 1, 2, 3, 4])
  })
  it('N cards launch and wait for readiness concurrently, independently', async () => {
    const list = cards(claude, codex, claude, codex)
    const releases = new Map<string, (result: AutoResumeReadyResult) => void>()
    const { resume, calls, last } = setup({ cards: list, ready: binding => new Promise(done => { releases.set(binding.nodeId, done) }) })
    const running = resume.start(all(list))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(calls.reopen.map(([nodeId]) => nodeId)).toEqual(Object.keys(list))
    expect([...releases.keys()]).toEqual(Object.keys(list))
    expect(Object.keys(list).map(id=>last(id).state)).toEqual(Array(4).fill('waiting_ready'))
    for (const release of releases.values()) release({ ready: true, reason: null, detailCode: null })
    await running
    expect(Object.keys(list).map(id=>last(id).state)).toEqual(Array(4).fill('ready'))
  })
  it('autoResume off types the startup without Enter; STCORE_NO_AUTORUN types every line (with the resume) and waits for no agent', async () => {
    const off = cards({ ...claude, autoResume: false })
    const first = setup({ cards: off })
    await first.resume.start(all(off))
    expect(first.calls.reopen).toEqual([[node(1), { resume: false, enter: false }]])
    expect(first.states(node(1)).at(-1)).toBe('prefilled/opt_out')
    const list = cards(claude, { ...codex, autoResume: false }, shell)
    const second = setup({ cards: list, noAutorun: true })
    await second.resume.start(all(list))
    expect(second.calls.reopen).toEqual([[node(1), { resume: true, enter: false }], [node(2), { resume: false, enter: false }], [node(3), { resume: false, enter: false }]])
    expect([node(1), node(2), node(3)].map(nodeId => second.states(nodeId).at(-1))).toEqual(['prefilled/no_autorun', 'prefilled/no_autorun', 'skipped/empty'])
    expect(second.calls.ready).toEqual([])
  })
  it('60 s per card, then waiting for the user; an independent preset without a detector ends launched', async () => {
    const list = cards(claude, { preset: 'opencode', startup: 'opencode', autoResume: true, agent: false })
    let expire!: () => void
    const ready = (_: DeliveryBinding, signal: AbortSignal) => new Promise<AutoResumeReadyResult>(done => { signal.addEventListener('abort', () => done({ ready: false, reason: 'superseded', detailCode: null })); expire() })
    const run = setup({ cards: list, ready })
    expire = run.expire
    await run.resume.start(all(list))
    expect(run.states(node(1)).at(-1)).toBe('waiting_user/timeout')
    expect(run.states(node(2)).at(-1)).toBe('launched')
    expect(run.calls.ready).toEqual([node(1)])
  })
  it('a refused launch waits for the user with why (the PTY limit, a typed key, an unknown Enter); a taken card is superseded', async () => {
    const list = cards(claude, codex, { ...claude, agent: false }, { ...codex, agent: true })
    const { resume, states, last } = setup({ cards: list, reopen: nodeId => {
      if (nodeId === node(1)) throw new Error('Limite de terminais por instância atingido')
      if (nodeId === node(4)) throw new Error('O terminal deste card ainda está ativo')
      return { session: { id: session(2), generation: 1 }, program: 'pwsh', granted: {}, startup: nodeId === node(2) ? { prefilled: true, submitted: false, reason: 'human_typed' } : { prefilled: true, submitted: 'unknown', reason: 'write_failed' } }
    } })
    await resume.start(all(list))
    expect(last(node(1))).toMatchObject({ state: 'waiting_user', reason: 'launch_failed', detailCode: 'pty_limit' })
    expect(states(node(2)).at(-1)).toBe('waiting_user/human_input')
    expect(states(node(3)).at(-1)).toBe('waiting_user/write_unknown')
    expect(states(node(4)).at(-1)).toBe('cancelled/superseded')
  })
  it('a manual action cancels its running item independently; cancel is idempotent; shutdown stops unfinished items', async () => {
    const list = cards(claude, codex, shell)
    let entered!: () => void
    const inReady = new Promise<void>(done => { entered = done })
    const run = setup({ cards: list, ready: (_, signal) => { entered(); return new Promise(done => signal.addEventListener('abort', () => done({ ready: false, reason: 'superseded', detailCode: null }))) } })
    const running = run.resume.start(all(list))
    expect(await run.resume.cancel(W, node(2))).toMatchObject({ cancelled: true })
    expect(run.states(node(2)).at(-1)).toBe('cancelled/superseded')
    await inReady
    const cancelled = await run.resume.cancel(W, node(1))
    expect(cancelled).toEqual({ cancelled: true, operationId: run.last(node(1)).operationId })
    expect(run.states(node(1)).at(-1)).toBe('cancelled/superseded')
    expect(await run.resume.cancel(W, node(1))).toEqual({ cancelled: false, operationId: null })
    await running
    expect(run.calls.reopen.map(([nodeId]) => nodeId)).toEqual([node(1), node(2), node(3)])
    const late = setup({ cards: list, ready: (_, signal) => new Promise(done => signal.addEventListener('abort', () => done({ ready: false, reason: 'superseded', detailCode: null }))) })
    const pending = late.resume.start(all(list))
    await new Promise(resolve => setTimeout(resolve, 10))
    await late.resume.close()
    await pending
    expect([node(1), node(2), node(3)].map(nodeId => late.states(nodeId).at(-1))).toEqual(['cancelled/shutdown', 'cancelled/shutdown', 'skipped/empty'])
  })
  it('the item’s budget reaches the launch in flight: a cancel or the deadline aborts its signal (the launcher then writes no Enter); a config change during it is superseded', async () => {
    const list = cards(claude, codex, claude)
    const signals: AbortSignal[] = []
    let launching!: () => void
    const inLaunch = new Promise<void>(done => { launching = done })
    const run = setup({ cards: list, reopen: (nodeId, { signal }) => {
      signals.push(signal)
      const result = (startup: StartupResult): ReopenResult => ({ session: { id: session(1), generation: 1 }, program: 'pwsh', granted: {}, startup })
      // Card 1: cancelled by the user while its launch waits for the echo; card 2: its deadline runs out meanwhile.
      if (nodeId !== node(3)) { if (nodeId === node(1)) launching(); return new Promise(done => signal.addEventListener('abort', () => done(result({ prefilled: true, submitted: false, reason: 'cancelled' })))) }
      return result({ prefilled: true, submitted: false, reason: 'config_changed' })
    } })
    const running = run.resume.start(all(list))
    await inLaunch
    await run.resume.cancel(W, node(1))
    expect(signals[0].aborted).toBe(true)
    expect(run.states(node(1)).at(-1)).toBe('cancelled/superseded')
    await new Promise(resolve => setTimeout(resolve, 0))
    run.expire(1)
    await running
    expect(signals[1].aborted).toBe(true)
    expect(run.states(node(2)).at(-1)).toBe('waiting_user/timeout')
    expect(run.states(node(3)).at(-1)).toBe('cancelled/superseded')
  })
  it('a ready agent whose SessionStart confirmed shows the confirmed association; an invalid saved id shows invalidated', async () => {
    const list = cards(claude, { ...claude, agent: true })
    const run = setup({ cards: list, association: cardId => cardId === session(1) ? 'confirmed' : 'unchanged', reopen: nodeId => ({ session: { id: nodeId === node(1) ? session(1) : session(2), generation: 1 }, program: 'pwsh', granted: {}, startup: entered, resume: nodeId === node(1) ? { resume: 'exact' } : { resume: 'indeterminate', reason: 'invalid_id' } }) })
    await run.resume.start(all(list))
    expect(run.last(node(1))).toMatchObject({ state: 'ready', association: 'confirmed' })
    expect(run.last(node(2))).toMatchObject({ state: 'ready', association: 'invalidated', warnings: ['invalid_id'] })
  })
})

describe('the auto-resume ceiling and readiness (5.7)', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  it('a hung reopen ends at its own deadline as waiting_user/timeout; another card runs independently and late results publish nothing', async () => {
    let late!: (result: ReopenResult) => void
    const run = setup({ cards: cards(claude, codex), reopen: nodeId => nodeId === node(1) ? new Promise(resolve => { late = resolve }) : { session: { id: session(2), generation: 1 }, program: 'pwsh', granted: {}, startup: entered } })
    const done = run.resume.start(all(cards(claude, codex)))
    await settle()
    run.expire()
    await settle()
    expect(run.last(node(1))).toMatchObject({ state: 'waiting_user', reason: 'timeout' })
    await settle()
    run.expire(1) // the second card's budget; its own turn already ended, nothing changes
    await done
    expect(run.calls.reopen.map(([id]) => id)).toEqual([node(1), node(2)])
    const before = run.states(node(1))
    late({ session: { id: session(1), generation: 1 }, program: 'pwsh', granted: {}, startup: entered })
    await settle()
    expect(run.states(node(1))).toEqual(before)
    expect(run.calls.ready).not.toContain(node(1))
  })
  it('the deadline keeps the last readiness code even though the observer never returns', async () => {
    const run = setup({ cards: cards(codex, shell), ready: (_, __, onReadiness) => { onReadiness('modal_or_busy'); return new Promise(() => {}) } })
    const done = run.resume.start(all(cards(codex, shell)))
    await settle()
    expect(run.last(node(1))).toMatchObject({ state: 'waiting_ready', readinessReason: 'modal_or_busy' })
    run.expire()
    await done
    expect(run.last(node(1))).toMatchObject({ state: 'waiting_user', reason: 'timeout', readinessReason: 'modal_or_busy' })
    expect(run.last(node(2))).toMatchObject({ state: 'skipped' })
  })
  it('a hooks review is left to the user with no reason and no fallback; another card becomes ready independently', async () => {
    const run = setup({ cards: cards(codex, claude), ready: async binding => binding.nodeId === node(1) ? { ready: false, reason: null, detailCode: null, readinessReason: 'hooks_review' } : { ready: true, reason: null, detailCode: null } })
    await run.resume.start(all(cards(codex, claude)))
    expect(run.last(node(1))).toMatchObject({ state: 'waiting_user', reason: null, readinessReason: 'hooks_review' })
    expect(run.last(node(2))).toMatchObject({ state: 'ready' })
  })
  it('cancel aborts a hung turn before giving it up; it ends cancelled exactly once', async () => {
    const run = setup({ cards: cards(claude), reopen: () => new Promise(() => {}) })
    const done = run.resume.start(all(cards(claude)))
    await settle()
    expect(await run.resume.cancel(W, node(1))).toMatchObject({ cancelled: true })
    await done
    expect(run.states(node(1)).filter(state => state.startsWith('cancelled'))).toEqual(['cancelled/superseded'])
  })
})
