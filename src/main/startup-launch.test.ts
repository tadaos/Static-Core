import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
    // Bare Claude/Codex use their own invocation; a compound/wrapper or no lifecycle reserves nothing.
    for (const [preset, command, withLifecycle] of [['claude', 'claude', true], ['codex', 'codex', true], ['opencode', 'opencode; calc', true], ['opencode', 'npx opencode', true], ['opencode', 'opencode', false]] as const) {
      const other = fake(ok)
      await launcher(other.terminals, withLifecycle ? { lifecycle: other.lifecycle() } : {})(card(preset), command)
      expect(other.calls.events, `${preset}: ${command}`).toEqual([`enter ${command}`])
    }
  })
  it('uses the actual command identity despite a different or removed UI preset',async()=>{
    for(const [preset,command] of [['gone','opencode'],['claude','agy'],['shell','"C:\\tools\\codex.exe"'],['opencode','C:\\tools\\claude.exe']] as const) {
      const run=fake(ok)
      expect(await launcher(run.terminals,{lifecycle:run.lifecycle()})(card(preset),command)).toMatchObject({submitted:true})
      expect(run.calls.events).toEqual(['reserve',`enter ${command}`,'submitted 9'])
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
  it('a cancel or a deadline stops it with no Enter afterwards: before, during the prefill, while waiting for the echo, right before the Enter', async () => {
    const changed: SubmitResult = { submitted: false, reason: 'changed' }
    // Already cancelled: nothing typed.
    const before = fake(ok), aborted = new AbortController(); aborted.abort('cancelled')
    expect(await launcher(before.terminals)(card('claude'), 'claude', { signal: aborted.signal })).toEqual({ prefilled: false, submitted: false, reason: 'cancelled' })
    expect(before.calls.prefill).toEqual([])
    // During the prefill: the signal reaches it (Terminals.prefill checks it right before its write).
    const during = fake(ok), cancel = new AbortController()
    let seen: AbortSignal | undefined
    during.terminals.prefill = async (_, __, options) => { seen = options?.signal; cancel.abort('cancelled'); return options?.signal?.aborted ? { ok: false, reason: 'cancelled' } : ok }
    expect(await launcher(during.terminals)(card('claude'), 'claude', { signal: cancel.signal })).toEqual({ prefilled: false, submitted: false, reason: 'cancelled' })
    expect(seen).toBe(cancel.signal)
    expect(during.calls.submit).toBe(0)
    // While the echo is awaited: the echo arriving afterwards writes no Enter (and reserves nothing).
    const echo = fake(ok, [changed, 'enter', 'enter']), waiting = new AbortController()
    const submit = echo.terminals.submit
    echo.terminals.submit = (...args) => { const result = submit(...args); waiting.abort('cancelled'); return result }
    expect(await launcher(echo.terminals, { lifecycle: echo.lifecycle() })(card('opencode'), 'opencode', { signal: waiting.signal })).toEqual({ prefilled: true, submitted: false, reason: 'cancelled' })
    expect(echo.calls.events).toEqual([])
    // Between submit's checks and its write: beforeEnter refuses, no reservation and no Enter.
    const last = fake(ok), late = new AbortController()
    last.terminals.prefill = async () => { late.abort('cancelled'); return ok }
    expect(await launcher(last.terminals, { lifecycle: last.lifecycle() })(card('opencode'), 'opencode', { signal: late.signal })).toEqual({ prefilled: true, submitted: false, reason: 'cancelled' })
    expect(last.calls.events).toEqual([])
    // The deadline (an AbortSignal.timeout of the boot item) while the echo is awaited.
    const slow = fake(ok, Array(100).fill(changed))
    expect(await launcher(slow.terminals, { echo: { timeout: 2000, interval: 10 } })(card('claude'), 'claude', { signal: AbortSignal.timeout(40) })).toEqual({ prefilled: true, submitted: false, reason: 'cancelled' })
    expect(slow.calls.events).toEqual([])
  })
  it('a change of the card’s options during the launch makes the attempt stale: config_changed, no Enter', async () => {
    const changed: SubmitResult = { submitted: false, reason: 'changed' }
    const stale = fake(ok)
    expect(await launcher(stale.terminals)(card('claude'), 'claude', { current: () => false })).toEqual({ prefilled: false, submitted: false, reason: 'config_changed' })
    expect(stale.calls.prefill).toEqual([])
    let configured = true
    const during = fake(ok, [changed, 'enter'])
    const submit = during.terminals.submit
    during.terminals.submit = (...args) => { const result = submit(...args); configured = false; return result }
    expect(await launcher(during.terminals)(card('claude'), 'claude', { current: () => configured })).toEqual({ prefilled: true, submitted: false, reason: 'config_changed' })
    expect(during.calls.events).toEqual([])
  })
  it('a resize right after the prefill of a wrapped prompt (a long cwd) waits for the Enter, then applies', async () => {
    const deep = join(mkdtempSync(join(tmpdir(), 'stcore-wrap-')), 'a-folder-long-enough-for-the-prompt-to-wrap-at-ninety-columns', 'and-one-more-long-segment', 'projeto com espaço')
    mkdirSync(deep, { recursive: true })
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', deep, { args: ISOLATED_SHELL })
      // The card's fit arrives just after the line was typed (the boot's race): without the hold, the wrapped prompt
      // is redrawn garbled at the new width and the line never matches again.
      const fitted: StartupDeps['terminals'] = {
        prefill: async (...args) => { const result = await terminals.prefill(...args); await terminals.resize(id, 77, 20); return result },
        submit: (...args) => terminals.submit(...args)
      }
      const launch = startupLauncher({ terminals: fitted, noAutorun: false, presets: () => DEFAULT_PRESETS })
      expect(await launch({ workspaceId: 'w', nodeId: 'n', sessionId: id, preset: 'shell' }, 'echo WRAP_OK')).toMatchObject({ prefilled: true, submitted: true })
      for (const start = Date.now(); Date.now() - start < 10000; await new Promise(resolve => setTimeout(resolve, 100))) {
        const screen = await terminals.inspect(id)
        if (screen.lines.includes('WRAP_OK') && screen.cols === 77) return
      }
      throw new Error('O Enter não rodou ou o tamanho retido não foi aplicado: ' + JSON.stringify(await terminals.inspect(id)))
    } finally { await terminals.close() }
  }, 30000)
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
