import { createHash } from 'node:crypto'

// D61 (as the Maestri does, progress/v5/maestri-referencia-2026-10-29.md §3.4): an agent is idle when its output went
// quiet and its visible screen stopped changing, the same rule for every agent and no hook. The hash covers the visible
// rows (the 3 top ones skipped once the screen has 12 or more: a clock or a title there is not work) and the count of
// rows scrolled, so a screen that scrolled the same text in is still a change.
export type SettleTimes = { quietMs: number; stableMs: number }
export const AGENT_SETTLE: SettleTimes = { quietMs: 1000, stableMs: 2000 }
export const SHELL_SETTLE: SettleTimes = { quietMs: 5000, stableMs: 5000 }
export type SettleState = { lastOutputAt: number | null; hash?: string; hashChangedAt?: number | null; hashChanges?: number }

export function visibleHash(lines: string[], scrollLines: number): string {
  const shown = lines.length >= 12 ? lines.slice(3) : lines
  return createHash('sha1').update(shown.join('\n')).update('\0' + scrollLines).digest('hex')
}

// No output yet is never settled. stoppedAt: an optional accelerator (a Stop hook): settled at once while the screen
// has not changed since it. A state without a hash (an inspection that does not track one) is judged by quiet alone.
export function settled(state: SettleState, now: number, times: SettleTimes = AGENT_SETTLE, stoppedAt?: number | null): boolean {
  if (state.lastOutputAt === null) return false
  if (stoppedAt != null && state.hashChangedAt != null && state.hashChangedAt <= stoppedAt) return true
  if (now - state.lastOutputAt < times.quietMs) return false
  return state.hashChangedAt == null || now - state.hashChangedAt >= times.stableMs
}

// One per terminal, fed after each output chunk is parsed.
export class SettleTracker {
  lastOutputAt: number | null = null
  hash = ''
  hashChangedAt: number | null = null
  hashChanges = 0
  output(now: number, lines: string[], scrollLines: number): void {
    this.lastOutputAt = now
    const hash = visibleHash(lines, scrollLines)
    if (hash === this.hash) return
    this.hash = hash
    this.hashChangedAt = now
    this.hashChanges++
  }
  settled(now: number, times: SettleTimes = AGENT_SETTLE, stoppedAt?: number | null): boolean {
    return settled(this, now, times, stoppedAt)
  }
}
