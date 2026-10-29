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

// taken: the composer empties once Enter is pressed (the screen's own confirmation, D62); without it only a hook
// confirms. onWrite: runs on each PTY write, after the stage moved.
function harness(options: { confirm?: boolean; collapsed?: boolean; taken?: boolean; onWrite?: (text: string) => void; change?: (raw: Inspection, stage: string, clock: number) => Inspection } = {}) {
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
    async inspect() {
      const raw = stage === 'empty' ? inspection() : stage === 'entered' && options.taken ? inspection(undefined, { seq: 3 }) : pasted(options.collapsed ? '[Pasted text #2 +1 lines]' : envelope)
      return options.change?.(raw, stage, clock) ?? raw
    },
    write(_id, text) {
      log.push(text === '\r' ? 'enter' : 'paste')
      stage = text === '\r' ? 'entered' : 'pasted'
      options.onWrite?.(text)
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

// D62 (as the Maestri does): the plan's write, then up to three Enters (500, 1500, 3000 ms apart), each only while the
// text's end still sits before the cursor. Claude 2.1.312 drew a paste late and Codex 0.164 a row at a time (live test
// 7): the Enter waits for the text, and a lost Enter is sent again.
describe.each([
  { preset: 'claude', adapter: createClaudeAdapter, empty: () => inspection(), shown: (text: string) => pasted(text) },
  { preset: 'codex', adapter: createCodexAdapter, empty: () => codexInspection(), shown: (text: string) => codexInspection(text) }
])('$preset: the Enter confirmed by the text before the cursor (D62)', ({ preset, adapter: create, empty, shown }) => {
  const A = 'Aqui é o GPT-Sol. Tarefa 9: confira o prazo das metas.\nNão editei arquivos.'
  // after: the screen after each write (the paste, then each Enter); the last one stays.
  // drawn: a screen the agent draws by itself at that time (a paste drawn late), until the next write.
  function late(after: Inspection[] = [], drawn?: { at: number; screen: Inspection }) {
    let clock = 100000, screen: Inspection = empty()
    const writes: string[] = [], results: string[] = []
    const host = new DeliveryHost({
      now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 900,
      async inspect() {
        if (drawn && clock >= drawn.at && writes.length === 1) screen = drawn.screen
        return { ...screen, sessionId: binding.agentId }
      },
      write(_id, text) {
        writes.push(text === '\r' ? 'enter' : 'paste A')
        screen = after[Math.min(writes.length, after.length) - 1] ?? screen
      }
    })
    const attempt = (requestId: string, text: string) => host.attempt(create(), {
      binding, requestId, envelope: text, signal: new AbortController().signal, launch: { promptRevision: 1, promptSeq: 1 }, hooks: true,
      eligible: () => null,
      prepare: () => {}, written: () => {}, confirmed: evidence => { results.push(`${requestId}:confirmed:${evidence.kind}`) }, unknown: reason => { results.push(`${requestId}:${reason}`) }
    })
    return { host, attempt, writes, results, show: (next: Inspection) => { screen = next }, advance: (ms: number) => { clock += ms } }
  }
  it('sends the Enter again while the text stays, and confirms on the second', async () => {
    const t = late([shown(A), shown(A), { ...empty(), seq: 3 }])
    expect(await t.attempt('A', A)).toEqual({ state: 'confirmed' })
    expect(t.writes).toEqual(['paste A', 'enter', 'enter'])
  })
  it('gives up after three Enters with the text still there: uncertain, never pasted again', async () => {
    const t = late([shown(A)])
    expect(await t.attempt('A', A)).toEqual({ state: 'unknown', reason: 'enter_not_confirmed' })
    expect(t.writes).toEqual(['paste A', 'enter', 'enter', 'enter'])
  })
  it('waits for a paste drawn late, and sends no Enter for one never drawn', async () => {
    const never = late([empty()])
    expect(await never.attempt('A', A)).toEqual({ state: 'unknown', reason: 'paste_not_shown' })
    expect(never.writes).toEqual(['paste A'])
    // Drawn a row at a time: its first row is not its end, no Enter yet; once whole, the Enter.
    const rows = late([shown(A.split('\n')[0]), { ...empty(), seq: 3 }], { at: 100700, screen: shown(A) })
    expect(await rows.attempt('A', A)).toEqual({ state: 'confirmed' })
    expect(rows.writes).toEqual(['paste A', 'enter'])
  })
  it('stops for a human typing or a new generation after the paste: uncertain, no Enter', async () => {
    const typed = late([{ ...shown(A), humanInputRevision: 1 }])
    expect(await typed.attempt('A', A)).toEqual({ state: 'unknown', reason: 'human_control' })
    expect(typed.writes).toEqual(['paste A'])
    const replaced = late([{ ...shown(A), generation: 2 }])
    expect(await replaced.attempt('A', A)).toEqual({ state: 'unknown', reason: 'agent_changed' })
    expect(replaced.writes).toEqual(['paste A'])
  })
  // D62: the text shows before the cursor, then an Enter; gone from there = sent.
  it('confirms once the first Enter takes the text, and reads its reply from its echo', async () => {
    const t = late([shown(A), { ...empty(), seq: 3 }])
    expect(await t.attempt('A', A)).toEqual({ state: 'confirmed' })
    expect(t.writes).toEqual(['paste A', 'enter'])
    expect(t.results).toEqual(['A:confirmed:screen'])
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
  })
  it('gives no Enter to a dialog drawn over the text (it would answer it)', async () => {
    const dialog = shown(A)
    dialog.lines[0] = preset === 'claude' ? '❯ 1. Yes' : 'Enter to select'
    const t = late([dialog])
    expect(await t.attempt('A', A)).toEqual({ state: 'unknown', reason: 'blocked_before_enter' })
    expect(t.writes).toEqual(['paste A'])
  })
})

describe('shared delivery host', () => {
  it('accepts exact proof after Enter even if permission or pause changed', async () => {
    const h: ReturnType<typeof harness> = harness({ onWrite: text => {
      if (text !== '\r') return
      h.revoke()
      h.controller.abort()
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      expect(h.host.confirm(hook())).toBe(true)
    } })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('returns persisted confirmation when an eligibility change ends observation', async () => {
    let persisted = false
    const h: ReturnType<typeof harness> = harness({ onWrite: text => { if (text === '\r') { persisted = true; h.revoke() } } })
    h.input.isConfirmed = () => persisted
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('confirms by the screen once the text left the composer, with no hook', async () => {
    const h = harness({ taken: true })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log).toEqual(['prepare', 'written', 'paste', 'enter', 'confirmed'])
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
  it('submits a collapsed paste and waits for confirmation', async () => {
    const collapsed = harness({ collapsed: true })
    expect(await collapsed.host.attempt(collapsed.adapter, collapsed.input)).toEqual({ state: 'unknown', reason: 'enter_not_confirmed' })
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
  it('rechecks the screen after the text showed and before Enter', async () => {
    const h = harness({ change: (raw, stage) => {
      if (stage === 'pasted') raw.lines[0] = '❯ 1. Yes'
      return raw
    } })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'unknown', reason: 'blocked_before_enter' })
    expect(h.log).not.toContain('enter')
  })
  it('ignores nonexact/old-generation hooks and handles a failed confirmation persistence', async () => {
    const h: ReturnType<typeof harness> = harness({ onWrite: text => {
      if (text !== '\r') return
      expect(h.host.confirm(hook({ generation: 2 }))).toBe(false)
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      h.input.confirmed = () => { throw new Error('sqlite unavailable') }
      expect(h.host.confirm(hook())).toBe(false)
    } })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
  })
  it('never changes a confirmed attempt back to unknown when a later write throws', async () => {
    const h: ReturnType<typeof harness> = harness({ onWrite: text => {
      if (text !== '\r') return
      h.host.confirm(hook())
      throw new Error('late write error')
    } })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('confirmed')
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  // D62: without bracketed paste a single-line text goes in 1 KB pieces 30 ms apart (plan.ts).
  it('writes a single-line text in pieces when bracketed paste is off', async () => {
    const line = 'Aqui é o Opus: '.repeat(100).trim()
    const writes: string[] = []
    const h = harness({ taken: true, onWrite: text => { writes.push(text) }, change: (raw, stage) => ({ ...(stage === 'pasted' ? pasted(line) : raw), bracketedPaste: false }) })
    expect(await h.host.attempt(h.adapter, { ...h.input, envelope: line })).toEqual({ state: 'confirmed' })
    expect(writes.slice(0, -1).join('')).toBe(line)
    expect(writes.length).toBe(3)
    expect(writes.at(-1)).toBe('\r')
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
