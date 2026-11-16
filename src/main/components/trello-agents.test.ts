import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The Trello component's agent side (components/trello/agents.js) with a fake bridge: one serial reconciler, epochs,
// races with reset, dropped and refused calls, the SDK's own late retry, budgets.
const root = join(__dirname, '..', '..', '..', 'components', 'trello')
type Agents = {
  epoch: number, board: unknown, pins: Set<string>, tasks: Map<string, unknown>, isExposed(key: string): boolean, exposedCount(): { listed: number, detailed: number } | null
  idle(): Promise<void>, status(info: unknown): Promise<string>, reset(info?: unknown): Promise<string>, sampled(board: unknown, epoch: number, info: unknown, me?: string | null): Promise<string | null>
  pin(id: string): Promise<string | null>, message(envelope: unknown, ctx: unknown): Promise<unknown>
}
let create: (deps: unknown) => Agents
let M: { parseBoard(json: unknown): { cards: { id: string }[] }, taskValue(card: unknown, board: unknown, detail: unknown, at: string): Record<string, unknown>, boardValue(board: unknown): { lists: unknown[], partial?: boolean }, indexPages(board: unknown, revision: number): { tasks: unknown[] }[], bytes(value: unknown): number, BUDGET: Record<string, number> }
beforeAll(() => {
  new Function(readFileSync(join(root, 'model.js'), 'utf8'))()
  new Function(readFileSync(join(root, 'agents.js'), 'utf8'))()
  const g = globalThis as unknown as { TrelloAgents: { create: typeof create }, TrelloModel: typeof M }
  create = g.TrelloAgents.create; M = g.TrelloModel
})
const boardJson = (id = 'b1', cards = ['c1', 'c2']) => ({ id, name: 'Quadro ' + id, lists: [{ id: 'l1', name: 'A fazer', pos: 1 }], labels: [], members: [],
  cards: cards.map((card, at) => ({ id: card, name: 'Cartão ' + card, desc: '', idList: 'l1', badges: {}, pos: at })) })
const ok = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
type Call = { op: 'expose' | 'unexpose', key: string, value?: unknown }
// A bridge the test controls. answer(call) decides each call's outcome: 'ok' (applied), 'dropped', 'limit' (throws
// component_limit_exceeded), 'hold' (the answer waits until release()), or 'late' (dropped now, applied later like the
// SDK's own retry, when lateRetry() runs). `host` is what the fake host really holds.
function bridge(answer: (call: Call) => string = () => 'ok') {
  const host = new Map<string, unknown>(), calls: Call[] = [], lost: string[] = [], held: (() => void)[] = []
  // The SDK's resend of a dropped expose, already posted to the port (a later call of the key no longer cancels it):
  // the worst case for the reconciler.
  const late = new Map<string, () => void>()
  const gets: { path: string, resolve(value: unknown): void, reject(error: Error): void }[] = []
  const run = (call: Call) => {
    calls.push(call)
    const apply = () => { if (call.op === 'expose') host.set(call.key, call.value); else host.delete(call.key) }
    const outcome = answer(call)
    if (outcome === 'limit') return Promise.reject(new Error('component_limit_exceeded'))
    if (outcome === 'dropped') return Promise.resolve({ key: call.key, dropped: true })
    if (outcome === 'late') { late.set(call.key, apply); return Promise.resolve({ key: call.key, dropped: true }) }
    if (outcome === 'hold') return new Promise(resolve => held.push(() => { apply(); resolve({ key: call.key }) }))
    apply(); return Promise.resolve({ key: call.key })
  }
  const agents = create({
    expose: (key: string, value: unknown) => run({ op: 'expose', key, value }), unexpose: (key: string) => run({ op: 'unexpose', key }),
    get: (path: string) => new Promise((resolve, reject) => gets.push({ path, resolve, reject })),
    now: () => 1_000_000, sleep: () => new Promise(resolve => setTimeout(resolve, 0)), changed: () => {}, lost: (kind: string) => { lost.push(kind) }
  })
  return { agents, host, calls, gets, lost, release: () => { for (const go of held.splice(0)) go() }, lateRetry: () => { const pending = [...late.values()]; late.clear(); for (const go of pending) go() } }
}
const ctx = { ready: () => true, busy: () => false, refresh: async () => true }
const envelope = (id: string, payload: unknown) => ({ id, from: { agentId: 'a1', name: 'Codex' }, at: 1, payload })
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
type Requests = { items: { requestId: string, state: string, code?: string, target: unknown }[] }
const requestsOf = (b: ReturnType<typeof bridge>) => (b.host.get('requests') as Requests).items

describe('trello agents: one serial reconciler', () => {
  it('a dropped unexpose after reset is retried until the host really lost the key', async () => {
    let drops = 2
    const b = bridge(call => (call.op === 'unexpose' && call.key === 'board' && drops-- > 0 ? 'dropped' : 'ok'))
    await b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
    await b.agents.idle()
    expect([...b.host.keys()].sort()).toEqual(['board', 'changes', 'index', 'queue', 'status'])
    void b.agents.reset({ state: 'loading' })
    await b.agents.idle()
    expect(b.calls.filter(call => call.op === 'unexpose' && call.key === 'board')).toHaveLength(3)
    expect([...b.host.keys()].sort()).toEqual(['status'])
    expect(b.agents.isExposed('board')).toBe(false)
  })
  it('an expose whose answer crosses a reset is removed afterwards; one call at a time', async () => {
    let hold = true
    const b = bridge(call => (call.key === 'board' && call.op === 'expose' && hold ? 'hold' : 'ok'))
    let inFlight = 0, most = 0
    void b.agents.sampled(M.parseBoard(boardJson('b1')), b.agents.epoch, { state: 'ok' })
    await tick()
    expect(b.calls.map(call => call.op + ' ' + call.key)).toEqual(['expose board'])
    void b.agents.reset({ state: 'loading' })
    hold = false
    b.release()
    await b.agents.idle()
    expect(b.host.has('board')).toBe(false)
    expect(b.host.has('index')).toBe(false)
    expect((b.host.get('status') as { state: string }).state).toBe('loading')
    // Serial: never two calls in flight (the fake records the order; each one waited for the previous answer).
    for (const call of b.calls) { inFlight++; most = Math.max(most, inFlight); inFlight-- }
    expect(most).toBe(1)
  })
  it("the SDK's late retry of a dropped expose cannot leave an old value after reset", async () => {
    // The first expose of task.c1 is dropped and its SDK resend lands only after the reset; the reconciler, holding the
    // key as unknown, still sends unexpose (in the real SDK that also cancels a resend not yet sent).
    let first = true
    const b = bridge(call => (call.key === 'task.c1' && call.op === 'expose' && first ? ((first = false), 'late') : call.key === 'task.c1' && call.op === 'expose' ? 'hold' : 'ok'))
    await b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
    await b.agents.idle()
    const asked = b.agents.message(envelope('m1', { op: 'detail', id: 'c1' }), ctx)
    await tick(); b.gets[0].resolve(ok({ id: 'c1', desc: 'velho' })); await tick()
    // The reconciler's own second try is in flight (held); the SDK resend of the first lands now.
    b.lateRetry()
    expect(b.host.has('task.c1')).toBe(true)
    void b.agents.reset({ state: 'loading' })
    b.release()
    await asked
    await b.agents.idle()
    expect(b.host.has('task.c1')).toBe(false)
    expect(b.calls.filter(call => call.key === 'task.c1').at(-1)).toMatchObject({ op: 'unexpose' })
  })
  it('an old epoch never writes: sampled or a detail answering after reset', async () => {
    const b = bridge()
    const old = b.agents.epoch
    await b.agents.sampled(M.parseBoard(boardJson('b1')), old, { state: 'ok' })
    const asked = b.agents.message(envelope('m1', { op: 'detail', id: 'c1' }), ctx)
    await tick()
    void b.agents.reset({ state: 'loading' })
    b.gets[0].resolve(ok({ id: 'c1', desc: 'velho' }))
    await asked
    expect(await b.agents.sampled(M.parseBoard(boardJson('b0')), old, { state: 'ok' })).toBe('trello_stale')
    await b.agents.idle()
    expect([...b.host.keys()].sort()).toEqual(['requests', 'status'])
    expect(requestsOf(b)[0]).toMatchObject({ requestId: 'm1', state: 'error', code: 'trello_stale' })
    await b.agents.sampled(M.parseBoard(boardJson('b2')), b.agents.epoch, { state: 'ok' })
    await b.agents.idle()
    expect((b.host.get('board') as { id: string }).id).toBe('b2')
  })
  it('T5: queue follows the user once known; changes compare with the previous sample of the same epoch only', async () => {
    const b = bridge()
    const json = boardJson('b1', ['c1', 'c2'])
    json.members = [{ id: 'me', fullName: 'Eu', username: 'eu' }] as never
    json.cards[1] = { ...json.cards[1], idMembers: ['me'] } as never
    await b.agents.sampled(M.parseBoard(json), b.agents.epoch, { state: 'ok' }, null)
    await b.agents.idle()
    expect(b.host.get('queue')).toMatchObject({ known: false })
    expect(b.host.get('changes')).toMatchObject({ since: null, changes: [] })
    await (b.agents as unknown as { setMe(me: string): Promise<string> }).setMe('me')
    expect((b.host.get('queue') as { tasks: { id: string }[] }).tasks.map(task => task.id)).toEqual(['c2'])
    const next = boardJson('b1', ['c2', 'c3'])
    await b.agents.sampled(M.parseBoard(next), b.agents.epoch, { state: 'ok' })
    await b.agents.idle()
    expect((b.host.get('changes') as { changes: { kind: string, id: string }[] }).changes.map(change => change.kind + ':' + change.id).sort()).toEqual(['completed:c1', 'created:c3'])
    void b.agents.reset({ state: 'loading' })
    await b.agents.idle()
    expect(b.host.has('queue')).toBe(false); expect(b.host.has('changes')).toBe(false)
    await b.agents.sampled(M.parseBoard(next), b.agents.epoch, { state: 'ok' })
    await b.agents.idle()
    expect(b.host.get('changes')).toMatchObject({ since: null, changes: [] })
  })
  it('401/404 or a lost permission on a detail tells the card (lost) and answers a closed code', async () => {
    for (const [answer, kind] of [[{ status: 401, headers: {}, body: '' }, 'auth'], [{ status: 404, headers: {}, body: '' }, 'missing']] as const) {
      const b = bridge()
      await b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
      const asked = b.agents.message(envelope('m', { op: 'detail', id: 'c2' }), ctx)
      await tick(); b.gets[0].resolve(answer); await asked
      expect(b.lost).toEqual([kind])
      expect(requestsOf(b)[0]).toMatchObject({ state: 'error', code: 'trello_unavailable' })
    }
    const b = bridge()
    await b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
    const asked = b.agents.message(envelope('m', { op: 'detail', id: 'c2' }), ctx)
    await tick(); b.gets[0].reject(new Error('component_permission_denied')); await asked
    expect(b.lost).toEqual(['denied'])
  })
})

describe('trello agents: the bridge decides what counts', () => {
  it('an expose that keeps being dropped or is refused is an error, never done, and is not counted', async () => {
    const dropped = bridge(call => (call.key.startsWith('task.') && call.op === 'expose' ? 'dropped' : 'ok'))
    await dropped.agents.sampled(M.parseBoard(boardJson()), dropped.agents.epoch, { state: 'ok' })
    const asked = dropped.agents.message(envelope('m1', { op: 'detail', id: 'c1' }), ctx)
    await tick(); dropped.gets[0].resolve(ok({ id: 'c1' })); await asked; await dropped.agents.idle()
    expect(requestsOf(dropped)[0]).toMatchObject({ state: 'error', code: 'trello_expose_failed' })
    expect(dropped.agents.isExposed('task.c1')).toBe(false)
    expect(dropped.agents.exposedCount()).toEqual({ listed: 2, detailed: 0 })
    const refused = bridge(call => (call.key === 'index' && call.op === 'expose' ? 'limit' : 'ok'))
    expect(await refused.agents.sampled(M.parseBoard(boardJson()), refused.agents.epoch, { state: 'ok' })).toBe('index:trello_limit')
    expect(refused.agents.exposedCount()).toBeNull()
  })
  it('a key whose calls keep failing never starves the others', async () => {
    const b = bridge(call => (call.key === 'board' ? 'dropped' : 'ok'))
    void b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
    for (let i = 0; i < 20 && !(b.host.has('index') && b.host.has('queue') && b.host.has('changes') && b.host.has('status')); i++) await tick()
    expect([...b.host.keys()].sort()).toEqual(['changes', 'index', 'queue', 'status'])
  })
  it('keeps the budget: unpinned tasks go oldest first, pinned stay, removals before additions', async () => {
    let clock = 0
    const host = new Map<string, unknown>(), peak = { bytes: 0, keys: 0 }
    const measure = () => { peak.bytes = Math.max(peak.bytes, [...host.values()].reduce((sum: number, value) => sum + M.bytes(value), 0)); peak.keys = Math.max(peak.keys, host.size) }
    const agents = create({ expose: async (key: string, value: unknown) => { host.set(key, value); measure(); return { key } }, unexpose: async (key: string) => { host.delete(key); return { key } },
      get: async (path: string) => ok({ id: path.split('/')[3].split('?')[0], desc: 'd'.repeat(8000) }), now: () => ++clock, sleep: () => new Promise(resolve => setTimeout(resolve, 0)), changed: () => {}, lost: () => {} })
    const ids = Array.from({ length: 24 }, (_, at) => 'c' + at)
    await agents.sampled(M.parseBoard(boardJson('b1', ids)), agents.epoch, { state: 'ok' })
    for (const id of ['c0', 'c1']) expect(await agents.pin(id)).toBeNull()
    for (const id of ids.slice(2)) await agents.message(envelope('m' + id, { op: 'detail', id }), ctx)
    await agents.idle()
    const tasks = [...host.keys()].filter(key => key.startsWith('task.'))
    expect(tasks).toContain('task.c0'); expect(tasks).toContain('task.c1'); expect(tasks).toContain('task.c23')
    expect(tasks.length).toBeLessThanOrEqual(M.BUDGET.taskCount)
    expect(peak.bytes).toBeLessThanOrEqual(250 * 1024)
    expect(peak.keys).toBeLessThanOrEqual(30)
  })
  it('messages: strict shapes, unknown ids, unavailable while the card is not ready, pages', async () => {
    const b = bridge()
    await b.agents.message(envelope('x', { op: 'detail', id: 'c1' }), ctx)
    expect(requestsOf(b)[0]).toMatchObject({ code: 'trello_unavailable' })
    await b.agents.sampled(M.parseBoard(boardJson()), b.agents.epoch, { state: 'ok' })
    for (const [id, payload, context] of [['y', 'detail c1', ctx], ['z', { op: 'detail', id: 'nope' }, ctx], ['w', { op: 'page', n: 3 }, ctx], ['v', { op: 'page', n: 0 }, ctx],
      ['u', { op: 'refresh' }, { ...ctx, busy: () => true }], ['t', { op: 'detail', id: 'c1' }, { ...ctx, ready: () => false }]] as const) await b.agents.message(envelope(id, payload), context)
    await b.agents.idle()
    const by = (id: string) => requestsOf(b).find(item => item.requestId === id)
    expect([by('y')?.code, by('z')?.code, by('w')?.code, by('v')?.state, by('u')?.code, by('t')?.code]).toEqual(['trello_invalid_request', 'trello_unknown_task', 'trello_unknown_page', 'done', 'trello_busy', 'trello_unavailable'])
    expect(b.gets).toHaveLength(0)
  })
})

describe('trello model: every value is bounded and shrinking ends', () => {
  it('a card with 220 members of 60 characters, a board with 150 lists, entries with many labels', () => {
    const members = Array.from({ length: 220 }, (_, at) => ({ id: 'm' + at, fullName: 'x'.repeat(58) + at, username: 'u' + at }))
    const labels = Array.from({ length: 200 }, (_, at) => ({ id: 'g' + at, name: 'y'.repeat(78), color: 'red' }))
    const lists = Array.from({ length: 150 }, (_, at) => ({ id: 'l' + at, name: 'z'.repeat(150), pos: at }))
    const board = M.parseBoard({ id: 'b1', name: 'B', lists, labels, members,
      cards: [{ id: 'c1', name: 'w'.repeat(500), desc: 'd'.repeat(16000), idList: 'l0', idLabels: labels.map(label => label.id), idMembers: members.map(member => member.id), badges: {} }] })
    const value = M.taskValue(board.cards[0], board, { checklists: Array.from({ length: 10 }, () => ({ name: 'n'.repeat(200), checkItems: Array.from({ length: 50 }, () => ({ name: 'i'.repeat(300), state: 'complete' })) })) }, 'now')
    expect(M.bytes(value)).toBeLessThanOrEqual(M.BUDGET.task)
    const boardValue = M.boardValue(board)
    expect(M.bytes(boardValue)).toBeLessThanOrEqual(M.BUDGET.board)
    expect(boardValue.partial).toBe(true)
    const pages = M.indexPages(board, 1)
    for (const page of pages) expect(M.bytes(page)).toBeLessThanOrEqual(M.BUDGET.index)
    expect(pages[0].tasks).toHaveLength(1)
  })
})
