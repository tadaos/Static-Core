import { claudeLayoutReadiness } from '../claude-readiness'
import type { DeliveryScreen } from './adapter'

// Completion is deliberately more permissive than readiness to WRITE. A permission
// prompt can complete an ask; it can never authorize Enter or another paste.
export class ScreenReplyObserver {
  private previous?: DeliveryScreen
  private stableSince = 0
  private humanRevision?: number
  interrupted = false
  observe(preset: string, screen: DeliveryScreen): string | null {
    const previous = this.previous
    this.humanRevision ??= screen.humanInputRevision
    if (screen.humanInputRevision !== this.humanRevision) { this.interrupted = true; return null }
    this.previous = structuredClone(screen)
    const same = previous && previous.humanInputRevision === screen.humanInputRevision &&
      previous.cols === screen.cols && previous.rows === screen.rows &&
      previous.cursor.x === screen.cursor.x && previous.cursor.y === screen.cursor.y &&
      JSON.stringify(previous.lines) === JSON.stringify(screen.lines)
    if (!same) this.stableSince = screen.parsedAt
    if (!previous || screen.exited || screen.humanInputRevision !== previous.humanInputRevision) return null
    const text = screen.lines.join('\n')
    // Even a motionless spinner is ongoing work. This guard applies to BOTH
    // positive recognition and the two-second fallback, including permission UI.
    const busy = screen.lines.some(line => /esc to interrupt|running \w+ hooks/i.test(line) ||
      /^\s*(?:[•●]\s*)?(?:working|thinking)\b/i.test(line) ||
      !/^✻\s+.*·\s*done\b/i.test(line.trim()) && /^[·✢✳✶✻✽*]\s+\S.*(?:…|\.\.\.)/.test(line.trim()))
    if (busy) return null
    const permission = /Do you want to (?:proceed|make this edit|create|run)|Would you like to run|allow once|permission required|approve this/i.test(text)
    const box = preset === 'claude' ? claudeLayoutReadiness(screen).box : null
    const row = screen.lines.findLastIndex(line => /^› /.test(line) && !(permission && /^› \d+[.)]\s/.test(line)))
    const empty = preset === 'claude' ? !!box && screen.lines.slice(box.top + 1, box.bottom).every((line, i) =>
      i === 0 ? /^❯\s*(?:Try ".*")?$/.test(line) : !line.trim()) :
      row >= 0 && /^›\s*(?:Ask Codex[^\n]*)?$/.test(screen.lines[row]) && screen.cursor.y === row && screen.cursor.x === 2
    // A picker without a composer is also a stopped turn, not permission to act.
    if (!empty && !(permission && !box && row < 0)) return null
    const positive = preset === 'claude' ? claudeLayoutReadiness(screen, same ? previous : undefined).ready :
      empty && /Worked for\b/i.test(text) && /› Ask Codex/.test(text) && !/esc to interrupt|\bthinking\b|\bworking[.…]/i.test(text)
    if (same && ((screen.parsedAt - previous.parsedAt >= 150 && positive) || screen.parsedAt - this.stableSince >= 2000)) return text
    return null
  }
}
