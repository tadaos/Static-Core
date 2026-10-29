import { claudeLayoutReadiness } from '../claude-readiness'
import type { DeliveryScreen } from './adapter'
import { liveStatus } from './busy'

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
// Completion is deliberately more permissive than readiness to WRITE, but it needs proof of the turn's cycle (D57): a
// running status seen since the Enter, or the screen moved on from the one the Enter left. A permission prompt or a
// picker the turn stopped at is never the reply: `waiting` says the user must answer it, and observation goes on.
export class ScreenReplyObserver {
  private previous?: DeliveryScreen
  private first?: string
  private stableSince = 0
  private humanRevision?: number
  private sawBusy = false
  private started: boolean
  interrupted = false
  waiting: ReplyWaiting | null = null
  // started: the turn is known to have begun (an observer recreated after its first one was lost).
  constructor(options: { started?: boolean } = {}) {
    this.started = !!options.started
  }
  observe(preset: string, screen: DeliveryScreen): string | null {
    const previous = this.previous
    this.humanRevision ??= screen.humanInputRevision
    if (screen.humanInputRevision !== this.humanRevision) { this.interrupted = true; return null }
    this.previous = structuredClone(screen)
    const lines = JSON.stringify(screen.lines)
    this.first ??= lines
    const same = previous && previous.humanInputRevision === screen.humanInputRevision &&
      previous.cols === screen.cols && previous.rows === screen.rows &&
      previous.cursor.x === screen.cursor.x && previous.cursor.y === screen.cursor.y &&
      JSON.stringify(previous.lines) === lines
    if (!same) this.stableSince = screen.parsedAt
    if (screen.exited) return null
    const text = screen.lines.join('\n')
    const box = preset === 'claude' ? claudeLayoutReadiness(screen).box : null
    const row = screen.lines.findLastIndex(line => /^› (?!\d+[.)]\s)/.test(line))
    // Even a motionless spinner is ongoing work, but only a status where one is drawn (busy.ts).
    const top = preset === 'claude' ? box?.top ?? -1 : row
    const footer = preset === 'claude' ? box && box.bottom + 1 : row < 0 ? null : Math.max(row, screen.cursor.y) + 1
    if (liveStatus(screen.lines, top, footer ?? undefined)) {
      this.sawBusy = this.started = true
      this.waiting = null
      return null
    }
    if (!this.started && lines !== this.first) this.started = true
    const permission = /Do you want to (?:proceed|make this edit|create|run)|Would you like to run|allow once|permission required|approve this/i.test(text)
    const empty = preset === 'claude' ? !!box && screen.lines.slice(box.top + 1, box.bottom).every((line, i) =>
      i === 0 ? /^❯\s*(?:Try ".*")?$/.test(line) : !line.trim()) :
      row >= 0 && /^›\s*(?:Ask Codex[^\n]*)?$/.test(screen.lines[row]) && screen.cursor.y === row && screen.cursor.x === 2
    if (!empty) {
      // A dialog or picker drawn in place of the composer: the user decides; the request keeps waiting for its reply.
      const picker = preset === 'claude' ? claudeLayoutReadiness(screen).reasons.some(reason => ['numbered-choice', 'picker', 'modal'].includes(reason)) :
        screen.lines.some(line => /^\s*› \d+[.)]\s+\S/.test(line))
      this.waiting = permission && !box && row < 0 ? 'user_permission' : picker ? 'user_choice' : null
      return null
    }
    this.waiting = null
    if (!previous || !this.started) return null
    const positive = this.sawBusy && (preset === 'claude' ? claudeLayoutReadiness(screen, same ? previous : undefined).ready :
      /Worked for\b/i.test(text) && /› Ask Codex/.test(text))
    if (same && ((screen.parsedAt - previous.parsedAt >= 150 && positive) || screen.parsedAt - this.stableSince >= 2000)) return text
    return null
  }
}
