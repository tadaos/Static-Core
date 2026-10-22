import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEFAULT_PRESETS } from './presets'
import { startupLauncher, type RawReservation, type StartupDeps, type StartupLifecycle } from './startup-launch'
import { Terminals, type PrefillResult, type SubmitResult } from './terminals'
import { ISOLATED_SHELL } from './test-shell'

const TICKET = { generation: 1, humanInputRevision: 0, promptRevision: 2, seq: 5 }
const card = (preset: string) => ({ workspaceId: 'w', nodeId: 'n', sessionId: 's', preset })
// submit answers in order: 'enter' runs beforeEnter and writes (unless it throws), anything else is returned as is.
function fake(prefill: PrefillResult | Error, answers: ('enter' | 'unknown' | SubmitResult)[] = ['enter']) {
  const calls = { prefill: [] as string[], submit: 0, events: [] as string[] }
  const terminals: StartupDeps['terminals'] = {
    prefill: async (_, text) => { calls.prefill.push(text); if (prefill instanceof Error) throw prefill; return prefill },
    submit: (_, text, ticket, beforeEnter) => {
      calls.submit++
      expect(ticket).toEqual(TICKET)
      const answer = answers.shift() ?? 'enter'
      if (answer !== 'enter' && answer !== 'unknown') return answer
      try { beforeEnter() } catch { return { submitted: false, reason: 'reserve_failed' } }
      calls.events.push(`enter ${text}`)
      return answer === 'unknown' ? { submitted: 'unknown', reason: 'write_failed' } : { submitted: true, seq: 9 }
    }
  }
  const reservation: RawReservation = { launchId: 'l', binding: { workspaceId: 'w', nodeId: 'n', cardId: 's', agentId: 'a', generation: 1 } }
  const lifecycle = (fail = false): StartupLifecycle => ({
    reserve: (_, ticket) => { expect(ticket).toEqual(TICKET); calls.events.push('reserve'); if (fail) throw new Error('reserva'); return reservation },
    submitted: (_, info) => { calls.events.push(`submitted ${info.seq}`) },
    cancelled: (_, info) => { calls.events.push(`cancelled ${info.reason} ${info.mayHaveBeenSent}`) }
  })
  return { terminals, calls, lifecycle }
}
const ok: PrefillResult = { ok: true, ticket: TICKET }
const launcher = (terminals: StartupDeps['terminals'], over: Partial<StartupDeps> = {}) => startupLauncher({ terminals, noAutorun: false, presets: () => DEFAULT_PRESETS, echo: { timeout: 200, interval: 10 }, ...over })

describe('launchStartup (§6.1 §4)', () => {
  it('types the command and presses Enter once the line holds; an empty startup writes nothing', async () => {
    const { terminals, calls } = fake(ok)
    expect(await launcher(terminals)(card('claude'), 'claude --model opus --advisor opus')).toEqual({ prefilled: true, submitted: true, seq: 9 })
    expect(calls.prefill).toEqual(['claude --model opus --advisor opus'])
    expect(calls.events).toEqual(['enter claude --model opus --advisor opus'])
    const empty = fake(ok)
    expect(await launcher(empty.terminals)(card('shell'), '')).toEqual({ prefilled: false, submitted: false, reason: 'empty' })
    expect(empty.calls.prefill).toEqual([])
  })
  it('passes a failed prefill on, with no Enter; a refused text is rejected', async () => {
    for (const reason of ['busy', 'timeout', 'exited', 'rejected', 'human_typed'] as const) {
      const { terminals, calls } = fake({ ok: false, reason })
      expect(await launcher(terminals)(card('claude'), 'claude')).toEqual({ prefilled: false, submitted: false, reason })
      expect(calls.submit).toBe(0)
    }
    expect(await launcher(fake(new Error('Texto pré-digitado recusado')).terminals)(card('claude'), 'claude')).toEqual({ prefilled: false, submitted: false, reason: 'rejected' })
  })
  it('STCORE_NO_AUTORUN types without Enter and reserves nothing', async () => {
    const { terminals, calls, lifecycle } = fake(ok)
    expect(await launcher(terminals, { noAutorun: true, lifecycle: lifecycle() })(card('opencode'), 'opencode')).toEqual({ prefilled: true, submitted: false, reason: 'no_autorun' })
    expect(calls.prefill).toEqual(['opencode'])
    expect(calls.submit).toBe(0)
    expect(calls.events).toEqual([])
  })
  it('enter false (autoResume off at boot) types without Enter and reserves nothing; STCORE_NO_AUTORUN still says so', async () => {
    const { terminals, calls, lifecycle } = fake(ok)
    expect(await launcher(terminals, { lifecycle: lifecycle() })(card('opencode'), 'opencode', { enter: false })).toEqual({ prefilled: true, submitted: false, reason: 'opt_out' })
    expect(calls.submit).toBe(0)
    expect(calls.events).toEqual([])
    expect(await launcher(fake(ok).terminals, { noAutorun: true })(card('claude'), 'claude', { enter: false })).toEqual({ prefilled: true, submitted: false, reason: 'no_autorun' })
  })
  it('waits for the echo (changed) without writing; any other refusal is final; the echo has a deadline', async () => {
    const changed: SubmitResult = { submitted: false, reason: 'changed' }
    const waited = fake(ok, [changed, changed, 'enter'])
    expect(await launcher(waited.terminals)(card('claude'), 'claude')).toMatchObject({ submitted: true })
    expect(waited.calls.submit).toBe(3)
    const typed = fake(ok, [changed, { submitted: false, reason: 'human_typed' }])
    expect(await launcher(typed.terminals)(card('claude'), 'claude')).toEqual({ prefilled: true, submitted: false, reason: 'human_typed' })
    expect(typed.calls.submit).toBe(2)
    const never = fake(ok, Array(100).fill(changed))
    expect(await launcher(never.terminals, { echo: { timeout: 60, interval: 10 } })(card('claude'), 'claude')).toEqual({ prefilled: true, submitted: false, reason: 'changed' })
    expect(never.calls.events).toEqual([])
  })
  it('reserves a raw run right before the Enter only for a preset without hooks whose command starts with its binary', async () => {
    const raw = fake(ok)
    expect(await launcher(raw.terminals, { lifecycle: raw.lifecycle() })(card('opencode'), 'C:\\bin\\OpenCode.exe --model x')).toMatchObject({ submitted: true })
    expect(raw.calls.events).toEqual(['reserve', 'enter C:\\bin\\OpenCode.exe --model x', 'submitted 9'])
    // Claude/Codex (their own invocation), a compound or wrapped command, a gone preset, or no lifecycle: no reservation.
    for (const [preset, command, withLifecycle] of [['claude', 'claude', true], ['codex', 'codex', true], ['opencode', 'opencode; calc', true], ['opencode', 'npx opencode', true], ['gone', 'opencode', true], ['opencode', 'opencode', false]] as const) {
      const other = fake(ok)
      await launcher(other.terminals, withLifecycle ? { lifecycle: other.lifecycle() } : {})(card(preset), command)
      expect(other.calls.events, `${preset}: ${command}`).toEqual([`enter ${command}`])
    }
  })
  it('a failed reservation writes no Enter; a failed write may have been sent and cancels the reservation', async () => {
    const refused = fake(ok)
    expect(await launcher(refused.terminals, { lifecycle: refused.lifecycle(true) })(card('opencode'), 'opencode')).toEqual({ prefilled: true, submitted: false, reason: 'reserve_failed' })
    expect(refused.calls.events).toEqual(['reserve'])
    const unknown = fake(ok, ['unknown'])
    expect(await launcher(unknown.terminals, { lifecycle: unknown.lifecycle() })(card('opencode'), 'opencode')).toEqual({ prefilled: true, submitted: 'unknown', reason: 'write_failed' })
    expect(unknown.calls.events).toEqual(['reserve', 'enter opencode', 'cancelled write_failed true'])
  })
  it('runs the command in a real shell with Enter: a fake claude CLI gets exactly the startup’s arguments', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stcore-startup-'))
    writeFileSync(join(directory, 'claude.cmd'), '@echo FAKE_CLAUDE_RAN %*\r\n')
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', directory, { args: ISOLATED_SHELL, pathPrepend: [directory] })
      const launch = startupLauncher({ terminals, noAutorun: false, presets: () => DEFAULT_PRESETS })
      expect(await launch({ workspaceId: 'w', nodeId: 'n', sessionId: id, preset: 'claude' }, 'claude --model opus --advisor opus')).toMatchObject({ prefilled: true, submitted: true })
      for (const start = Date.now(); Date.now() - start < 10000; await new Promise(resolve => setTimeout(resolve, 100))) if ((await terminals.inspect(id)).lines.includes('FAKE_CLAUDE_RAN --model opus --advisor opus')) return
      throw new Error('CLI falsa não rodou: ' + (await terminals.inspect(id)).lines.join('\n'))
    } finally { await terminals.close() }
  }, 30000)
})
