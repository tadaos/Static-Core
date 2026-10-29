// launchStartup (contract §6.1 §4): the only place that types a card's startup command with Enter. It pre-types the
// command at the shell's idle prompt (terminals.prefill), waits for its echo, and presses Enter (terminals.submit) only
// if nothing changed since: no typing, no new prompt, the same PTY and the line exactly the prompt plus the command.
// A preset other than Claude and Codex whose command starts with its binary gets a raw execution reserved right before the Enter
// (lifecycle, §6.2); Claude and Codex are identified by their own `stcore agent` invocation instead. Never retried.
import type { Preset, StartupResult } from '../../packages/protocol'
import { splitCommand } from './presets'
import { agentIdentity, commandToken } from './identity'
import type { PrefillTicket, Terminals } from './terminals'
// Not the hooks flag: Codex runs without hooks by default (5.10) and still goes through its `stcore agent` invocation.
const INVOKED: readonly string[] = ['claude', 'codex']

export type StartupCard = { workspaceId: string; nodeId: string; sessionId: string; preset: string; command?: string }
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
  // signal: the boot item's cancel and deadline; current: whether the card's options are still the ones this line was
  // composed from (card:configure may change them meanwhile). Both are checked synchronously before the prefill's write
  // (in prefill), before the reservation and right before the Enter: once either says stop, nothing more is written.
  return async function launchStartup(card: StartupCard, command: string, options: { enter?: boolean; signal?: AbortSignal; current?: () => boolean } = {}): Promise<StartupResult> {
    if (command === '') return { prefilled: false, submitted: false, reason: 'empty' }
    const stop = (): 'cancelled' | 'config_changed' | null => options.signal?.aborted ? 'cancelled' : options.current && !options.current() ? 'config_changed' : null
    const early = stop()
    if (early) return { prefilled: false, submitted: false, reason: early }
    let prefilled
    // holdResize only when an Enter may follow: a resize then would garble a wrapped prompt (terminals.prefill).
    try { prefilled = await deps.terminals.prefill(card.sessionId, command, { ...deps.prefill, signal: options.signal, holdResize: !deps.noAutorun && options.enter !== false }) } catch { return { prefilled: false, submitted: false, reason: 'rejected' } }
    if (!prefilled.ok) return { prefilled: false, submitted: false, reason: prefilled.reason }
    if (deps.noAutorun) return { prefilled: true, submitted: false, reason: 'no_autorun' }
    if (options.enter === false) return { prefilled: true, submitted: false, reason: 'opt_out' }
    const { ticket } = prefilled
    const identity = agentIdentity(command), parsed = splitCommand(command)
    const wrapped = INVOKED.includes((commandToken(command) ?? '').toLowerCase())
    const raw = !!deps.lifecycle && identity.isAgent && !wrapped && !parsed.compound && !parsed.unclosed
    let reservation: RawReservation | undefined, stopped: 'cancelled' | 'config_changed' | null = null
    // After every check of submit and right before its write: a stop here keeps the Enter (and the reservation) out.
    const beforeEnter = () => {
      stopped = stop()
      if (stopped) throw new Error(stopped)
      if (raw) reservation = deps.lifecycle!.reserve({ ...card, preset: identity.preset!, command }, ticket)
    }
    const attempt = () => {
      const result = deps.terminals.submit(card.sessionId, command, ticket, beforeEnter)
      return stopped && result.submitted === false && result.reason === 'reserve_failed' ? { submitted: false as const, reason: stopped } : result
    }
    // submit reads the screen as parsed: until the prefill's echo is, the line differs ('changed') and nothing is
    // written, so asking again is safe. Any other refusal is final; so is a stop while waiting for the echo.
    let result = attempt()
    for (const deadline = Date.now() + echo.timeout; result.submitted === false && result.reason === 'changed' && Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, echo.interval))
      const waiting = stop()
      result = waiting ? { submitted: false, reason: waiting } : attempt()
    }
    if (reservation) {
      if (result.submitted === true) deps.lifecycle!.submitted(reservation, { seq: result.seq })
      else deps.lifecycle!.cancelled(reservation, { reason: result.reason, mayHaveBeenSent: result.submitted === 'unknown' })
    }
    return result.submitted === true ? { prefilled: true, submitted: true, seq: result.seq } : { prefilled: true, ...result }
  }
}
export type LaunchStartup = ReturnType<typeof startupLauncher>
