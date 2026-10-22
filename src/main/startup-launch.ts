// launchStartup (contract §6.1 §4): the only place that types a card's startup command with Enter. It pre-types the
// command at the shell's idle prompt (terminals.prefill), waits for its echo, and presses Enter (terminals.submit) only
// if nothing changed since: no typing, no new prompt, the same PTY and the line exactly the prompt plus the command.
// A preset without hooks whose command starts with its binary gets a raw execution reserved right before the Enter
// (lifecycle, §6.2); Claude and Codex are identified by their own `stcore agent` invocation instead. Never retried.
import type { Preset, StartupResult } from '../../packages/protocol'
import { startsPreset } from './presets'
import type { PrefillTicket, Terminals } from './terminals'

export type StartupCard = { workspaceId: string; nodeId: string; sessionId: string; preset: string }
export type RawReservation = { launchId: string; binding: { workspaceId: string; nodeId: string; cardId: string; agentId: string; generation: number } }
export type StartupLifecycle = {
  // Synchronous; a throw keeps the Enter from being written.
  reserve(card: StartupCard, ticket: PrefillTicket): RawReservation
  submitted(reservation: RawReservation, info: { seq: number }): void
  cancelled(reservation: RawReservation, info: { reason: string; mayHaveBeenSent: boolean }): void
}
export type StartupDeps = {
  terminals: Pick<Terminals, 'prefill' | 'submit'>
  // STCORE_NO_AUTORUN=1, read once at boot: the command is typed, never entered, and nothing is reserved.
  noAutorun: boolean
  presets: () => readonly Preset[]
  lifecycle?: StartupLifecycle
  // How long the echo of the prefill may take to be parsed before the line counts as changed.
  echo?: { timeout: number; interval: number }
  prefill?: { timeout?: number; quiet?: number }
}
export function startupLauncher(deps: StartupDeps) {
  const echo = deps.echo ?? { timeout: 3000, interval: 50 }
  // enter false (a card restored at boot with autoResume off, §6.5 §3): typed only, nothing reserved.
  return async function launchStartup(card: StartupCard, command: string, options: { enter?: boolean } = {}): Promise<StartupResult> {
    if (command === '') return { prefilled: false, submitted: false, reason: 'empty' }
    let prefilled
    try { prefilled = await deps.terminals.prefill(card.sessionId, command, deps.prefill) } catch { return { prefilled: false, submitted: false, reason: 'rejected' } }
    if (!prefilled.ok) return { prefilled: false, submitted: false, reason: prefilled.reason }
    if (deps.noAutorun) return { prefilled: true, submitted: false, reason: 'no_autorun' }
    if (options.enter === false) return { prefilled: true, submitted: false, reason: 'opt_out' }
    const { ticket } = prefilled
    const preset = deps.presets().find(preset => preset.id === card.preset)
    const raw = !!deps.lifecycle && !!preset && !preset.hooks && preset.delivery === 'tui' && startsPreset(command, preset.binary)
    let reservation: RawReservation | undefined
    const beforeEnter = () => { if (raw) reservation = deps.lifecycle!.reserve(card, ticket) }
    // submit reads the screen as parsed: until the prefill's echo is, the line differs ('changed') and nothing is
    // written, so asking again is safe. Any other refusal is final.
    let result = deps.terminals.submit(card.sessionId, command, ticket, beforeEnter)
    for (const deadline = Date.now() + echo.timeout; result.submitted === false && result.reason === 'changed' && Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, echo.interval))
      result = deps.terminals.submit(card.sessionId, command, ticket, beforeEnter)
    }
    if (reservation) {
      if (result.submitted === true) deps.lifecycle!.submitted(reservation, { seq: result.seq })
      else deps.lifecycle!.cancelled(reservation, { reason: result.reason, mayHaveBeenSent: result.submitted === 'unknown' })
    }
    return result.submitted === true ? { prefilled: true, submitted: true, seq: result.seq } : { prefilled: true, ...result }
  }
}
export type LaunchStartup = ReturnType<typeof startupLauncher>
