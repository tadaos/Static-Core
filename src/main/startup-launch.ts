// The only place that enters a command line in a Terminal by itself: a card's startup command (contract §6.1 §4) and the
// line an agent card sends to a shell (terminal-typing.ts). It pre-types the command at the shell's idle prompt
// (terminals.prefill), waits for its echo, and presses Enter (terminals.submit) only if nothing changed since: no typing,
// no new prompt, the same PTY and the line exactly the prompt plus the command. Never retried.
import type { StartupResult } from '../../packages/protocol'
import type { Terminals } from './terminals'

export type StartupDeps = {
  terminals: Pick<Terminals, 'prefill' | 'submit'>
  // STCORE_NO_AUTORUN=1, read once at boot: the command is typed, never entered.
  noAutorun: boolean
  // How long the echo of the prefill may take to be parsed before the line counts as changed.
  echo?: { timeout: number; interval: number }
  prefill?: { timeout?: number; quiet?: number }
}
export function startupLauncher(deps: StartupDeps) {
  const echo = deps.echo ?? { timeout: 3000, interval: 50 }
  // enter false (a card restored at boot that does not run its command by itself): typed only.
  // signal: the boot item's cancel; current: whether the card's options are still the ones this line came from
  // (card:configure may change them meanwhile). Both are checked synchronously before the prefill's write (in prefill)
  // and right before the Enter: once either says stop, nothing more is written.
  return async function launchStartup(sessionId: string, command: string, options: { enter?: boolean; signal?: AbortSignal; current?: () => boolean } = {}): Promise<StartupResult> {
    if (command === '') return { prefilled: false, submitted: false, reason: 'empty' }
    const stop = (): 'cancelled' | 'config_changed' | null => options.signal?.aborted ? 'cancelled' : options.current && !options.current() ? 'config_changed' : null
    const early = stop()
    if (early) return { prefilled: false, submitted: false, reason: early }
    let prefilled
    // holdResize only when an Enter may follow: a resize then would garble a wrapped prompt (terminals.prefill).
    try { prefilled = await deps.terminals.prefill(sessionId, command, { ...deps.prefill, signal: options.signal, holdResize: !deps.noAutorun && options.enter !== false }) } catch { return { prefilled: false, submitted: false, reason: 'rejected' } }
    if (!prefilled.ok) return { prefilled: false, submitted: false, reason: prefilled.reason }
    if (deps.noAutorun) return { prefilled: true, submitted: false, reason: 'no_autorun' }
    if (options.enter === false) return { prefilled: true, submitted: false, reason: 'opt_out' }
    const { ticket } = prefilled
    let stopped: 'cancelled' | 'config_changed' | null = null
    // After every check of submit and right before its write: a stop here keeps the Enter out.
    const beforeEnter = () => { stopped = stop(); if (stopped) throw new Error(stopped) }
    const attempt = () => {
      const result = deps.terminals.submit(sessionId, command, ticket, beforeEnter)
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
    return result.submitted === true ? { prefilled: true, submitted: true, seq: result.seq } : { prefilled: true, ...result }
  }
}
export type LaunchStartup = ReturnType<typeof startupLauncher>
