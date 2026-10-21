// One guarded delivery attempt into a Claude Code TUI. Queueing, ordering and retry policy live in the central
// dispatcher; this never retries. Contract: 'not_ready' only before any write; once the paste is written the
// result is 'attempted' (Enter sent) or 'unknown' (Enter withheld), never 'not_ready' again.
import { performance } from 'node:perf_hooks'
import { claudePasteLanded, claudeReadiness } from './claude-readiness'
import type { Inspection, Terminals } from './terminals'

export type ClaudeDeliveryInput = { sessionId: string; generation: number; envelope: string; signal: AbortSignal; onAttempt: () => void }
export type ClaudeDeliveryResult = { state: 'not_ready' | 'attempted' | 'unknown'; reason?: string }
export type ClaudeDeliveryDeps = {
  terminals: Pick<Terminals, 'inspect' | 'write'>
  // Version of the binary the launcher started for this session; null = unknown, never delivered to.
  version: (sessionId: string) => string | null
  humanQuietMs?: number
  confirmTimeoutMs?: number
  pollMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}
const PASTE_START = '\x1b[200~', PASTE_END = '\x1b[201~'

export function createClaudeDelivery(deps: ClaudeDeliveryDeps) {
  const { terminals, humanQuietMs = 15000, confirmTimeoutMs = 3000, pollMs = 150, now = () => performance.now(), sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = deps
  const inspect = (id: string) => terminals.inspect(id).catch(() => null)
  // Checks that must hold right before every write; returns the reason to stop, if any.
  const guard = (screen: Inspection | null, input: ClaudeDeliveryInput, humanSince: number) => {
    if (input.signal.aborted) return 'cancelled'
    if (!screen || screen.exited) return 'target_exited'
    if (screen.generation !== input.generation) return 'generation_changed'
    if (screen.lastHumanInputAt !== null && screen.lastHumanInputAt >= humanSince) return 'human_input'
    return null
  }
  return async function deliverToClaude(input: ClaudeDeliveryInput): Promise<ClaudeDeliveryResult> {
    const { sessionId, envelope } = input
    // An ESC inside the body could close bracketed paste early and turn the rest into keystrokes.
    if (!envelope || /[\x00-\x09\x0b-\x1f\x7f]/.test(envelope)) return { state: 'not_ready', reason: 'unsafe_envelope' }
    const version = deps.version(sessionId)
    const screen = await inspect(sessionId)
    // Human keystrokes hand the session to the human until the quiet period has passed.
    const stop = guard(screen, input, now() - humanQuietMs)
    if (stop) return { state: 'not_ready', reason: stop === 'human_input' ? 'human_control' : stop }
    if (!screen!.bracketedPaste) return { state: 'not_ready', reason: 'no_bracketed_paste' }
    const verdict = claudeReadiness(screen!, version)
    if (!verdict.ready) return { state: 'not_ready', reason: 'claude_not_ready:' + verdict.reasons.join(',') }
    // No await between the last validation, the attempt record and the first write.
    try { input.onAttempt() } catch { return { state: 'not_ready', reason: 'attempt_not_recorded' } }
    const attemptAt = now()
    try { terminals.write(sessionId, PASTE_START + envelope + PASTE_END) } catch { return { state: 'unknown', reason: 'write_failed' } }
    let last = 'not_checked'
    for (const deadline = now() + confirmTimeoutMs; now() < deadline;) {
      await sleep(pollMs)
      const after = await inspect(sessionId)
      const changed = guard(after, input, attemptAt)
      if (changed) return { state: 'unknown', reason: `${changed}_after_paste` }
      const landed = claudePasteLanded(after!, envelope, version)
      if (!landed.ok) { last = landed.reason ?? 'not_landed'; continue }
      // Revalidate once more immediately before Enter (a human key may land between paste and Enter).
      const final = await inspect(sessionId)
      const late = guard(final, input, attemptAt)
      if (late) return { state: 'unknown', reason: `${late}_before_enter` }
      const still = claudePasteLanded(final!, envelope, version)
      if (!still.ok) return { state: 'unknown', reason: 'changed_before_enter:' + still.reason }
      try { terminals.write(sessionId, '\r') } catch { return { state: 'unknown', reason: 'enter_write_failed' } }
      return { state: 'attempted' }
    }
    return { state: 'unknown', reason: 'paste_not_confirmed:' + last }
  }
}
