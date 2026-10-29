import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { DeliveryHost, type HostAttempt } from './host'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'
import type { DeliveryAdapter } from './adapter'
import type { Inspection } from '../terminals'
import { Requests } from '../requests'
import { binding, envelope, hook, inspection, pasted } from './test-screens'
import { codexInspection } from './codex.test-screens'

function harness(options: { confirm?: boolean; collapsed?: boolean; change?: (raw: Inspection, stage: string, clock: number) => Inspection } = {}) {
  let clock = 100000
  let stage = 'empty'
  let permission: string | null = null
  const log: string[] = []
  const controller = new AbortController()
  const host = new DeliveryHost({
    now: () => clock,
    sleep: async ms => {
      clock += ms
      if (stage === 'entered' && options.confirm) host.confirm(hook())
    },
    pasteTimeoutMs: 450,
    confirmationTimeoutMs: 450,
    async inspect() {
      const raw = stage === 'empty' ? inspection() : pasted(options.collapsed ? '[Pasted text #2 +1 lines]' : envelope)
      return options.change?.(raw, stage, clock) ?? raw
    },
    write(_id, text) {
      log.push(text === '\r' ? 'enter' : 'paste')
      stage = text === '\r' ? 'entered' : 'pasted'
    }
  })
  const input: HostAttempt = {
    binding,
    requestId: 'test-request',
    envelope,
    signal: controller.signal,
    launch: { promptRevision: 1, promptSeq: 1 },
    hooks: true,
    shellPromptGuard: true, // This harness models an agent launched in a pwsh card.
    eligible: () => permission,
    prepare: () => { log.push('prepare') },
    written: () => { log.push('written') },
    confirmed: () => { log.push('confirmed') },
    unknown: reason => { log.push('unknown:' + reason) }
  }
  return {
    host, input, log, controller,
    adapter: createClaudeAdapter(),
    revoke: () => { permission = 'permission_revoked' },
    advance: (ms: number) => { clock += ms }
  }
}

// D53 (live test 7): request A's paste is drawn only after its attempt ended uncertain (Claude 2.1.312 drew it late,
// Codex 0.164 a row at a time). Request B must not paste over it; A's text, once exact, gets its Enter.
describe.each([
  { preset: 'claude', adapter: createClaudeAdapter, empty: () => inspection(), shown: (text: string) => pasted(text) },
  { preset: 'codex', adapter: createCodexAdapter, empty: () => codexInspection(), shown: (text: string) => codexInspection(text) }
])('$preset: a paste that lands after its attempt ended uncertain (D53)', ({ adapter: create, empty, shown }) => {
  const A = 'Aqui é o GPT-Sol. Tarefa 9: confira o prazo das metas.\nNão editei arquivos.'
  const B = 'Aqui é o GPT-Sol. Tarefa 10: ajustes em relatorios.js.'
  function late(drawn?: Inspection) {
    let clock = 100000, screen: Inspection = empty(), open = true
    const writes: string[] = [], results: string[] = []
    const host = new DeliveryHost({
      now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 450, confirmationTimeoutMs: 450, settleMs: 5000,
      async inspect() { return { ...screen, sessionId: binding.agentId } },
      write(_id, text) {
        writes.push(text === '\r' ? 'enter' : text.includes('Tarefa 10') ? 'paste B' : 'paste A')
        // What the agent draws within A's attempt, if anything.
        if (writes.length === 1 && drawn) screen = drawn
      }
    })
    // A's own attempt: its authorization (the edge from its origin) and its signal, apart from B's.
    let revokedA: string | null = null
    const signalA = new AbortController()
    const attempt = (requestId: string, text: string) => host.attempt(create(), {
      binding, requestId, envelope: text, signal: requestId === 'A' ? signalA.signal : new AbortController().signal, launch: { promptRevision: 1, promptSeq: 1 }, hooks: true,
      eligible: () => requestId === 'A' ? revokedA : null, stillUncertain: id => id === 'A' && open,
      prepare: () => {}, written: () => {}, confirmed: evidence => { results.push(`${requestId}:confirmed:${evidence.kind}`) }, unknown: reason => { results.push(`${requestId}:${reason}`) }
    })
    return {
      host, attempt, writes, results, show: (next: Inspection) => { screen = next }, advance: (ms: number) => { clock += ms }, close: () => { open = false },
      revokeA: () => { revokedA = 'permission_revoked' }, abortA: () => signalA.abort()
    }
  }
  it('holds B until A is drawn exactly, gives A its Enter, then delivers B', async () => {
    const t = late()
    // A: pasted, but the composer stays empty past the verdict.
    expect(await t.attempt('A', A)).toMatchObject({ state: 'unknown', reason: 'paste_not_verified' })
    // B right after: the composer still looks empty, and A may yet land in it.
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    // A drawn in part (Codex row by row): no proof, no Enter.
    t.show(shown(A.split('\n')[0]))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    expect(t.writes).toEqual(['paste A'])
    // A drawn whole and exact: its Enter.
    t.show(shown(A))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    expect(t.writes).toEqual(['paste A', 'enter'])
    // Submitted: the composer is empty again, and B goes in alone.
    t.show(empty())
    await t.attempt('B', B)
    expect(t.writes).toEqual(['paste A', 'enter', 'paste B'])
  })
  // D56: with no other request, the target's pump settles the hold itself, and A, once its Enter is taken, is confirmed.
  it('with A alone, the pump gives A its late Enter and confirms A once the composer took it', async () => {
    const t = late()
    expect(await t.attempt('A', A)).toMatchObject({ state: 'unknown', reason: 'paste_not_verified' })
    expect(await t.host.settleHeld(binding.agentId)).toBe('held')
    t.show(shown(A))
    expect(await t.host.settleHeld(binding.agentId)).toBe('held')
    expect(t.writes).toEqual(['paste A', 'enter'])
    t.show({ ...empty(), seq: 3 })
    expect(await t.host.settleHeld(binding.agentId)).toBe('released')
    expect(t.results).toEqual(['A:paste_not_verified', 'A:confirmed:screen'])
    expect(await t.host.settleHeld(binding.agentId)).toBe('none')
    // A's reply is observed like any confirmed request's: its turn runs, then stops.
    const observe = { requestId: 'A', binding, launch: { promptRevision: 1, promptSeq: 1 }, preset: create().preset, signal: new AbortController().signal, eligible: () => true, stopped: () => {} }
    const busy = { ...empty(), seq: 4 }, done = { ...empty(), seq: 5 }
    busy.lines = busy.lines.map((line, row) => row ? line : '✶ Thinking…'); done.lines = done.lines.map((line, row) => row ? line : 'Tarefa 9: prazo conferido.')
    t.show(busy)
    expect(await t.host.observeReply(observe)).toBeNull()
    // D59: the whole reply, from A's echo on, scrollback included; not only its visible end.
    const reply = Array.from({ length: 300 }, (_, i) => `  linha ${i + 1} da tarefa 9`)
    done.history = ['› tarefa anterior', '', '› ' + A.split('\n')[0], '  Não editei arquivos.', '', ...reply, ...done.lines]
    t.show(done)
    await t.host.observeReply(observe)
    t.advance(2500)
    const text = await t.host.observeReply(observe)
    expect(text?.startsWith('› ' + A.split('\n')[0])).toBe(true)
    expect(text).toContain('linha 1 da tarefa 9')
    expect(text).toContain('linha 300 da tarefa 9')
    expect(text).not.toContain('tarefa anterior')
    await t.attempt('B', B)
    expect(t.writes).toEqual(['paste A', 'enter', 'paste B'])
  })
  it('the pump never gives the late Enter to an A no longer uncertain or whose edge was revoked', async () => {
    const t = late()
    await t.attempt('A', A)
    t.close()
    t.show(shown(A))
    expect(await t.host.settleHeld(binding.agentId)).toBe('held')
    t.revokeA()
    expect(await t.host.settleHeld(binding.agentId)).toBe('held')
    expect(t.writes).toEqual(['paste A'])
    expect(t.results).toEqual(['A:paste_not_verified'])
  })
  it('an Enter sent on a prefix only that left the whole text unsent: held, and the exact text gets its Enter', async () => {
    // Only A's start is drawn within the paste window: the Enter goes in on that prefix, and is lost.
    // 64 visible characters: the least a prefix proof takes.
    const t = late(shown(A.slice(0, 65)))
    const first = await t.attempt('A', A)
    expect(first).toMatchObject({ state: 'unknown', reason: 'paste_unverified_enter' })
    expect(t.writes).toEqual(['paste A', 'enter'])
    t.show(shown(A))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    expect(t.writes).toEqual(['paste A', 'enter', 'enter'])
    t.show(empty())
    await t.attempt('B', B)
    expect(t.writes).toEqual(['paste A', 'enter', 'enter', 'paste B'])
  })
  it.each([
    ['a human edit since A\'s paste, even undone, once typing is quiet', (t: ReturnType<typeof late>, a: Inspection) => { t.show({ ...a, humanInputRevision: 1 }); t.advance(16000) }],
    ['A\'s edge revoked while B\'s origin is still connected', (t: ReturnType<typeof late>, a: Inspection) => { t.revokeA(); t.show(a) }],
    ['A\'s signal aborted', (t: ReturnType<typeof late>, a: Inspection) => { t.abortA(); t.show(a) }],
    ['another geometry', (t: ReturnType<typeof late>, a: Inspection) => { t.show({ ...a, cols: a.cols + 1 }) }]
  ])('never gives A the late Enter after %s, and still holds B', async (_case, change) => {
    const t = late()
    await t.attempt('A', A)
    change(t, shown(A))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    expect(t.writes).toEqual(['paste A'])
  })
  it('never takes an altered text as A, nor gives the Enter to a request no longer uncertain; an unseen paste settles by quiet', async () => {
    const t = late()
    await t.attempt('A', A)
    t.show(shown(A.replace('prazo', 'praz0')))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    t.close()
    t.show(shown(A))
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    expect(t.writes).toEqual(['paste A'])
    // The user cleared it: ready, but only a quiet settle period releases the agent.
    t.show(empty())
    expect(await t.attempt('B', B)).toEqual({ state: 'not_ready', reason: 'previous_paste_unsettled' })
    t.advance(5000)
    await t.attempt('B', B)
    expect(t.writes).toEqual(['paste A', 'paste B'])
  })
})

describe('shared delivery host', () => {
  it('accepts exact proof after Enter even if permission or pause changed', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      h.revoke()
      h.controller.abort()
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      expect(h.host.confirm(hook())).toBe(true)
    } }
    expect(await h.host.attempt(adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('returns persisted confirmation when an eligibility change ends observation', async () => {
    const h = harness()
    let persisted = false
    h.input.isConfirmed = () => persisted
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      persisted = true
      h.revoke()
    } }
    expect(await h.host.attempt(adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('records before bracketed paste, waits two samples and confirms an exact hook without a human turn', async () => {
    const h = harness({ confirm: true })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log).toEqual(['prepare', 'written', 'paste', 'enter', 'confirmed'])
  })
  it('never interprets focus activity as typing', async () => {
    const h = harness({ confirm: true, change: raw => ({ ...raw, lastHumanInputAt: 100100 }) })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('confirmed')
  })
  for (const [label, change] of [
    ['modal', (raw: Inspection) => { raw.lines[0] = '❯ 1. Yes'; return raw }],
    ['no output received yet', (raw: Inspection) => ({ ...raw, lastOutputAt: null })],
    ['exited', (raw: Inspection) => ({ ...raw, exited: true })],
    ['new shell prompt', (raw: Inspection) => ({ ...raw, promptRevision: 2 })],
    ['bracketed paste disabled', (raw: Inspection) => ({ ...raw, bracketedPaste: false })],
    ['generation changed', (raw: Inspection) => ({ ...raw, generation: 2 })],
    ['recent typing', (raw: Inspection) => ({ ...raw, humanInputRevision: 1 })]
  ] as const) {
    it(`writes nothing when ${label}`, async () => {
      const h = harness({ change })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
      expect(h.log).toEqual([])
    })
  }
  it('writes nothing while the target still writes output, though two samples look idle (D41)', async () => {
    const h = harness({ confirm: true, change: (raw, _stage, clock) => ({ ...raw, lastOutputAt: clock - 400 }) })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'not_ready', reason: 'not_settled' })
    expect(h.log).toEqual([])
    const quiet = harness({ confirm: true, change: (raw, _stage, clock) => ({ ...raw, lastOutputAt: clock - 1200 }) })
    expect((await quiet.host.attempt(quiet.adapter, quiet.input)).state).toBe('confirmed')
  })
  // D61: idle = output quiet for 1 s and the visible screen's hash unchanged for 2 s; a Stop hook only speeds it up.
  it('pastes only once the screen hash held for 2 s, or at once after a Stop with the screen unchanged since', async () => {
    const at = (changed: number) => (raw: Inspection, stage: string, clock: number) => stage === 'empty' ? { ...raw, lastOutputAt: clock - 1200, hash: 'h', hashChangedAt: changed } : raw
    const moving = harness({ confirm: true, change: (raw, stage, clock) => at(clock - 1500)(raw, stage, clock) })
    expect(await moving.host.attempt(moving.adapter, moving.input)).toEqual({ state: 'not_ready', reason: 'not_settled' })
    expect(moving.log).toEqual([])
    const stable = harness({ confirm: true, change: (raw, stage, clock) => at(clock - 2500)(raw, stage, clock) })
    expect((await stable.host.attempt(stable.adapter, stable.input)).state).toBe('confirmed')
    const stopped = harness({ confirm: true, change: at(99000) })
    stopped.host.stop(binding.agentId)
    stopped.advance(100)
    expect((await stopped.host.attempt(stopped.adapter, stopped.input)).state).toBe('confirmed')
  })
  it('revalidates a modal or human input appearing between stable samples', async () => {
    for (const typing of [false, true]) {
      const h = harness({ change: (raw, _stage, clock) => {
        if (clock > 100000) {
          if (typing) raw.humanInputRevision++
          else raw.lines[0] = '❯ 1. Yes'
        }
        return raw
      } })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
      expect(h.log).toEqual([])
    }
  })
  it('rejects unsafe envelopes and a failed persistence operation before writes', async () => {
    const h = harness()
    expect((await h.host.attempt(h.adapter, { ...h.input, envelope: 'x\x1b[201~' })).state).toBe('failed')
    h.input.prepare = () => { throw new Error('db_unavailable') }
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('rechecks permissions after synchronous persistence and does not send', async () => {
    const h = harness()
    h.input.prepare = h.revoke
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('distinguishes failed write-intent persistence from an actual PTY failure', async () => {
    const h = harness()
    h.input.written = () => { throw new Error('private database path') }
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'unknown', reason: 'persist_failed_before_write' })
    expect(h.log).toEqual(['prepare', 'unknown:persist_failed_before_write'])
  })
  it('does not send Enter for a truncated paste, modal, human key or prompt after paste', async () => {
    for (const kind of ['truncated', 'modal', 'typing', 'prompt']) {
      const h = harness({ change: (raw, stage) => {
        if (stage !== 'empty') {
          if (kind === 'truncated') return pasted('partial')
          if (kind === 'modal') raw.lines[0] = '❯ 1. Yes'
          if (kind === 'typing') raw.humanInputRevision++
          if (kind === 'prompt') raw.promptRevision++
        }
        return raw
      } })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
      expect(h.log.filter(line => line === 'paste')).toHaveLength(1)
      expect(h.log).not.toContain('enter')
    }
  })
  it('submits a proved collapsed paste and waits for confirmation', async () => {
    const collapsed = harness({ collapsed: true })
    expect(await collapsed.host.attempt(collapsed.adapter, collapsed.input)).toEqual({ state: 'unknown', reason: 'confirmation_timeout' })
    expect(collapsed.log).toContain('enter')
    const exact = harness({ collapsed: true, confirm: true })
    expect((await exact.host.attempt(exact.adapter, exact.input)).state).toBe('confirmed')
  })
  it('serializes by card, even for different execution ids', async () => {
    const h = harness()
    const first = h.host.attempt(h.adapter, h.input)
    expect(await h.host.attempt(h.adapter, { ...h.input, binding: { ...binding, agentId: binding.nodeId } })).toEqual({ state: 'not_ready', reason: 'card_busy' })
    await first
  })
  it('disallows writes from asynchronous adapters using stale observations', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async paste(context) {
      await Promise.resolve()
      context.writePaste(context.envelope)
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('rechecks the screen again after proof and before Enter', async () => {
    let inspectedPastes = 0
    const h = harness({ change: (raw, stage) => {
      if (stage === 'pasted' && ++inspectedPastes > 2) raw.lines[0] = '❯ 1. Yes'
      return raw
    } })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
    expect(h.log).not.toContain('enter')
  })
  it('ignores nonexact/old-generation hooks and handles a failed confirmation persistence', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      expect(h.host.confirm(hook({ generation: 2 }))).toBe(false)
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      ctx.writeEnter()
      h.input.confirmed = () => { throw new Error('sqlite unavailable') }
      expect(h.host.confirm(hook())).toBe(false)
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('unknown')
  })
  it('never changes a confirmed attempt back to unknown when the adapter later throws', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      h.host.confirm(hook())
      throw new Error('late adapter error')
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('confirmed')
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('does not repeat Enter when a manual submit hook arrives synchronously during paste', async () => {
    const h = harness()
    h.input.written = () => { h.host.confirm(hook()) }
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('confirmed')
    expect(h.log).not.toContain('enter')
  })
  it('keeps unknown persistent and requires the caller to refuse a retry', async () => {
    const db = new DatabaseSync(':memory:')
    const requests = new Requests(db)
    const origin = binding.workspaceId
    const row = requests.delivery.send(origin, binding, 'body', 'test-request')
    const h = harness()
    h.input.prepare = () => { requests.delivery.transition(row.id, 'prepare') }
    h.input.written = () => { requests.delivery.transition(row.id, 'write') }
    h.input.unknown = reason => { requests.delivery.transition(row.id, 'ambiguous', reason) }
    h.input.eligible = () => requests.delivery.blockedBy(binding.workspaceId, binding.nodeId).length ? 'delivery_unknown' : null
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
    expect(requests.get(row.id).delivery_phase).toBe('unknown')
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log.filter(line => line === 'paste')).toHaveLength(1)
    db.close()
  })
})
