import { claudeLayoutReadiness } from '../claude-readiness'
import type { DeliveryScreen } from './adapter'
import { liveStatus } from './busy'
import { AGENT_SETTLE, settled, type SettleTimes } from './settle'

export type ReplyWaiting = 'user_permission' | 'user_choice'

// D59: a reply is read from the echo of the request's own text down to the screen's end, scrollback included.
export const REPLY_ROWS = 2000
export const REPLY_BYTES = 65536
// The last echo of the envelope: its first line (or the start of it, as a TUI wraps it) after a prompt glyph, or the
// marker a TUI shows for a long paste. -1 when none is found; the caller keeps the viewport then.
export function replyStart(history: string[], envelope: string): number {
  const first = envelope.split('\n')[0].trim()
  for (let row = history.length - 1; row >= 0; row--) {
    const shown = /^(?:>|›|❯)[  ](.*)$/.exec(history[row])?.[1].trim()
    if (!shown) continue
    if (/^\[Pasted (?:text #\d+|Content \d+ chars)/.test(shown)) return row
    if (shown.length >= Math.min(16, first.length) && first.startsWith(shown)) return row
  }
  return -1
}
export function replyFrom(history: string[], start: number): string {
  const text = history.slice(start).join('\n').trimEnd()
  if (Buffer.byteLength(text) <= REPLY_BYTES) return text
  const marker = '\n[stcore: resposta cortada em 64 KB; o resto ficou na tela do alvo]'
  const bytes = Buffer.from(text)
  let end = REPLY_BYTES - Buffer.byteLength(marker)
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8') + marker
}
// D61 (as the Maestri does): the reply is the screen once it settled (settle.ts) after at least one change of its hash
// since the Enter was confirmed, the proof the turn ran. A screen that never changes is returned anyway after
// REPLY_FALLBACK_MS, as the Maestri does with a quiet shell. A status line (busy.ts) is only a label (`working`), never
// a lock. A permission prompt or a picker the turn stopped at is never the reply: `waiting` says the user must answer
// it, and observation goes on.
export const REPLY_FALLBACK_MS = 10000
export class ScreenReplyObserver {
  private previous?: string
  private first?: { hash: string; at: number }
  private stableSince = 0
  private humanRevision?: number
  private started: boolean
  interrupted = false
  working = false
  waiting: ReplyWaiting | null = null
  // started: the turn is known to have begun (an observer recreated after its first one was lost).
  private times: SettleTimes
  constructor(options: { started?: boolean; times?: SettleTimes } = {}) {
    this.started = !!options.started
    this.times = options.times ?? AGENT_SETTLE
  }
  // stoppedAt: a Stop hook's time, settling the screen at once while it stays the same.
  observe(preset: string, screen: DeliveryScreen, stoppedAt?: number | null): string | null {
    this.humanRevision ??= screen.humanInputRevision
    // D68 (as the Maestri does): a person typing in the card does not end the wait; the reply is still the screen once it
    // settles. `interrupted` only records that someone typed meanwhile.
    if (screen.humanInputRevision !== this.humanRevision) { this.interrupted = true; this.humanRevision = screen.humanInputRevision }
    // The terminal's own hash when it tracks one; otherwise the rows, compared between observations.
    const hash = screen.hash ?? JSON.stringify([screen.lines, screen.cursor, screen.cols, screen.rows])
    if (hash !== this.previous) this.stableSince = screen.parsedAt
    this.previous = hash
    this.first ??= { hash, at: screen.parsedAt }
    if (hash !== this.first.hash) this.started = true
    if (screen.exited) return null
    const text = screen.lines.join('\n')
    const box = preset === 'claude' ? claudeLayoutReadiness(screen).box : null
    const row = screen.lines.findLastIndex(line => /^› (?!\d+[.)]\s)/.test(line))
    const top = preset === 'claude' ? box?.top ?? -1 : row
    const footer = preset === 'claude' ? box && box.bottom + 1 : row < 0 ? null : Math.max(row, screen.cursor.y) + 1
    this.working = !!liveStatus(screen.lines, top, footer ?? undefined)
    const empty = preset === 'claude' ? !!box && screen.lines.slice(box.top + 1, box.bottom).every((line, i) =>
      i === 0 ? /^[❯>]\s*(?:Try ".*")?$/.test(line) : !line.trim()) :
      row >= 0 && /^›\s*(?:Ask Codex[^\n]*)?$/.test(screen.lines[row]) && screen.cursor.y === row && screen.cursor.x === 2
    this.waiting = null
    if (!empty) {
      // A dialog or picker drawn in place of the composer: the user decides; the request keeps waiting for its reply.
      const permission = /Do you want to (?:proceed|make this edit|create|run)|Would you like to run|allow once|permission required|approve this/i.test(text)
      const picker = preset === 'claude' ? claudeLayoutReadiness(screen).reasons.some(reason => ['numbered-choice', 'picker', 'modal'].includes(reason)) :
        screen.lines.some(line => /^\s*› \d+[.)]\s+\S/.test(line))
      this.waiting = permission && !box && row < 0 ? 'user_permission' : picker ? 'user_choice' : null
      if (this.waiting) return null
    }
    if (!this.started) return screen.parsedAt - this.first.at >= REPLY_FALLBACK_MS ? text : null
    const state = { lastOutputAt: screen.lastOutputAt ?? null, hashChangedAt: screen.hashChangedAt ?? this.stableSince }
    return settled(state, screen.parsedAt, this.times, stoppedAt) ? text : null
  }
}
