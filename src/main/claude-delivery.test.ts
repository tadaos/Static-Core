import { describe, expect, it } from 'vitest'
import { createClaudeDelivery, type ClaudeDeliveryInput } from './claude-delivery'
import type { Inspection } from './terminals'
import fixtures from './fixtures/claude-2.1.305.json'

const ID = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const RULE = '─'.repeat(120)
const envelope = 'STCORE_REQUEST_V1 {"version":1,"requestId":"r-12345678","body":"ação"}\nReply with stcore reply.'
const screen = (base: { lines: string[]; cursor: { x: number; y: number } }, extra: Partial<Inspection> = {}): Inspection => ({
  sessionId: ID, generation: 1, seq: 1, exited: false, cols: 120, rows: 36, bracketedPaste: true, altScreen: false,
  lastOutputAt: 0, lastHumanInputAt: null, humanInputRevision: 0, promptRevision: 0, promptSeq: 0, lines: base.lines, cursor: base.cursor, ...extra
})
const idle = screen(fixtures.doneIdle)
const busy = screen(fixtures.busyEmptyBox)
// The doneIdle screen with our envelope pasted literally into the box.
function pasted(text = envelope, extra: Partial<Inspection> = {}) {
  const box = text.split('\n').map((line, i) => (i ? '  ' : '❯ ') + line)
  const above = fixtures.doneIdle.lines.slice(0, fixtures.doneIdle.lines.length - 4)
  const lines = [...above, RULE, ...box, RULE, '  [Opus 5.5] | t6c'].slice(box.length - 1)
  return screen({ lines, cursor: { x: 10, y: lines.length - 3 } }, extra)
}
function harness(screens: (Inspection | Error)[], options: { version?: string | null; writeFails?: number } = {}) {
  const log: string[] = []
  let clock = 100000, index = 0
  const terminals = {
    async inspect() { const next = screens[Math.min(index++, screens.length - 1)]; if (next instanceof Error) throw next; return next },
    write(_id: string, data: string) { log.push('write:' + JSON.stringify(data)); if (options.writeFails !== undefined && log.filter(e => e.startsWith('write')).length > options.writeFails) throw new Error('pty gone') }
  }
  const deliver = createClaudeDelivery({ terminals, version: () => options.version === undefined ? '2.1.305' : options.version, now: () => clock, sleep: async ms => { clock += ms } })
  const controller = new AbortController()
  const input = (over: Partial<ClaudeDeliveryInput> = {}): ClaudeDeliveryInput => ({ sessionId: ID, generation: 1, envelope, signal: controller.signal, onAttempt: () => log.push('attempt'), ...over })
  return { deliver, input, log, controller, time: () => clock }
}
const writes = (log: string[]) => log.filter(entry => entry.startsWith('write'))

describe('deliverToClaude: before any write', () => {
  it('pastes, confirms and sends Enter, recording the attempt right before the first write', async () => {
    const h = harness([idle, pasted(), pasted()])
    expect(await h.deliver(h.input())).toEqual({ state: 'attempted' })
    expect(h.log).toEqual(['attempt', 'write:' + JSON.stringify('\x1b[200~' + envelope + '\x1b[201~'), 'write:"\\r"'])
  })
  const refusals: [string, () => ReturnType<typeof harness>, Partial<ClaudeDeliveryInput>, string][] = [
    ['busy turn with an empty box', () => harness([busy]), {}, 'claude_not_ready:busy-spinner'],
    ['unknown version', () => harness([idle], { version: '2.2.0' }), {}, 'claude_not_ready:unknown-version'],
    ['no version known', () => harness([idle], { version: null }), {}, 'claude_not_ready:unknown-version'],
    ['recent human keystroke', () => harness([screen(fixtures.doneIdle, { lastHumanInputAt: 99000 })]), {}, 'human_control'],
    ['another process generation', () => harness([screen(fixtures.doneIdle, { generation: 2 })]), {}, 'generation_changed'],
    ['exited target', () => harness([screen(fixtures.doneIdle, { exited: true })]), {}, 'target_exited'],
    ['missing session', () => harness([new Error('Terminal não existe')]), {}, 'target_exited'],
    ['bracketed paste off', () => harness([screen(fixtures.doneIdle, { bracketedPaste: false })]), {}, 'no_bracketed_paste'],
    ['ESC inside the envelope', () => harness([idle]), { envelope: 'x\x1b[201~\r rm -rf' }, 'unsafe_envelope'],
    ['carriage return inside the envelope', () => harness([idle]), { envelope: 'x\ry' }, 'unsafe_envelope'],
  ]
  for (const [label, make, over, reason] of refusals) it(`refuses without writing: ${label}`, async () => {
    const h = make()
    expect(await h.deliver(h.input(over))).toEqual({ state: 'not_ready', reason })
    expect(h.log).toEqual([])
  })
  it('accepts a human keystroke older than the quiet period', async () => {
    const h = harness([screen(fixtures.doneIdle, { lastHumanInputAt: 1000 }), pasted(), pasted()])
    expect((await h.deliver(h.input())).state).toBe('attempted')
  })
  it('refuses when already cancelled', async () => {
    const h = harness([idle]); h.controller.abort()
    expect(await h.deliver(h.input())).toEqual({ state: 'not_ready', reason: 'cancelled' })
    expect(h.log).toEqual([])
  })
  it('does not write when the attempt cannot be recorded', async () => {
    const h = harness([idle])
    expect(await h.deliver(h.input({ onAttempt: () => { throw new Error('db') } }))).toEqual({ state: 'not_ready', reason: 'attempt_not_recorded' })
    expect(writes(h.log)).toEqual([])
  })
})

describe('deliverToClaude: after the paste, never not_ready and never Enter on doubt', () => {
  it('reports unknown when the paste write fails', async () => {
    const h = harness([idle], { writeFails: 0 })
    expect(await h.deliver(h.input())).toEqual({ state: 'unknown', reason: 'write_failed' })
    expect(h.log[0]).toBe('attempt')
  })
  it('withholds Enter when the paste never shows up', async () => {
    const h = harness([idle, idle])
    expect(await h.deliver(h.input())).toMatchObject({ state: 'unknown', reason: expect.stringMatching(/^paste_not_confirmed/) })
    expect(writes(h.log)).toHaveLength(1)
  })
  it('withholds Enter after a human keystroke between paste and Enter', async () => {
    const h = harness([idle, pasted(), pasted(envelope, { lastHumanInputAt: 100500 })])
    expect(await h.deliver(h.input())).toEqual({ state: 'unknown', reason: 'human_input_before_enter' })
    expect(writes(h.log)).toHaveLength(1)
  })
  it('withholds Enter when the box changed on the final revalidation', async () => {
    const h = harness([idle, pasted(), pasted(envelope + ' extra')])
    expect(await h.deliver(h.input())).toMatchObject({ state: 'unknown', reason: expect.stringMatching(/^changed_before_enter/) })
    expect(writes(h.log)).toHaveLength(1)
  })
  it('withholds Enter when cancelled, the target exits or the generation changes after the paste', async () => {
    const cancelled = harness([idle, pasted()])
    // Cancellation arriving once the attempt is recorded: the paste is already committed.
    expect(await cancelled.deliver(cancelled.input({ onAttempt: () => { cancelled.log.push('attempt'); cancelled.controller.abort() } }))).toEqual({ state: 'unknown', reason: 'cancelled_after_paste' })
    const exited = harness([idle, screen(fixtures.doneIdle, { exited: true })])
    expect(await exited.deliver(exited.input())).toEqual({ state: 'unknown', reason: 'target_exited_after_paste' })
    const restarted = harness([idle, pasted(envelope, { generation: 2 })])
    expect(await restarted.deliver(restarted.input())).toEqual({ state: 'unknown', reason: 'generation_changed_after_paste' })
    for (const h of [cancelled, exited, restarted]) expect(writes(h.log)).toHaveLength(1)
  })
  it('reports unknown when Enter cannot be written', async () => {
    const h = harness([idle, pasted(), pasted()], { writeFails: 1 })
    expect(await h.deliver(h.input())).toEqual({ state: 'unknown', reason: 'enter_write_failed' })
  })
})
