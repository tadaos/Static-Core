// Claude Code TUI readiness, ported from the M0 T3 detector (spike/claude/t3/detector.cjs, progress/m0/t3-readiness-claude.md).
// Positive recognition only: anything unrecognized is NOT ready, and the caller must not write.
// Version and binary trust are informational; layout recognition controls readiness.
import type { Inspection } from './terminals'
import { liveStatus } from './delivery/busy'

export type ClaudeScreen = Pick<Inspection, 'lines' | 'cursor' | 'exited'>
export type InputBox = { top: number; bottom: number }
export type Readiness = { ready: boolean; reasons: string[]; box: InputBox | null }

const RULE = /^─{20,}\s*$/
const BLOCKERS: [RegExp, string][] = [
  [/Do you want to (proceed|make this edit|create|run)/i, 'permission'],
  // Permission and AskUserQuestion pickers. The permission dialog preselects "1. Yes": a blind Enter approves it.
  [/^\s*❯\s*\d+\.\s/m, 'numbered-choice'],
  [/Enter to (confirm|select)|↑\/↓ to (navigate|select)|Esc to cancel/i, 'picker'],
  // The folder trust dialog preselects "No, exit": a blind Enter ends the session.
  [/trust this folder|Quick safety check/i, 'trust-dialog'],
  [/Press .* to (continue|exit)/i, 'modal'],
]
const DONE = /^✻\s+.*·\s*done\b/i

function findBox(lines: string[]): InputBox | null {
  // Last pair of rules near the bottom; the prompt sits between them. Its height has no fixed limit: with the fullscreen
  // renderer off, the box grows to hold a whole long paste (D40, live test 2026-10-28: 13 rows); the closest rule above wins.
  for (let bottom = lines.length - 1; bottom >= 2; bottom--) {
    if (!RULE.test(lines[bottom])) continue
    for (let top = bottom - 1; top >= 0; top--) if (RULE.test(lines[top])) return { top, bottom }
  }
  return null
}

export function claudeReadiness(screen: ClaudeScreen, _version: string | null): Readiness {
  return claudeLayoutReadiness(screen)
}

// v5 uses positive layout recognition; version/trust are diagnostic metadata only.
export function claudeLayoutReadiness(screen: ClaudeScreen, previous?: ClaudeScreen): Readiness {
  if (screen.exited) return { ready: false, reasons: ['exited'], box: null }
  const { lines, cursor } = screen, reasons: string[] = []
  const text = lines.join('\n')
  for (const [pattern, reason] of BLOCKERS) if (pattern.test(text)) reasons.push(reason)
  const box = findBox(lines)
  // D57: a status counts only where one is drawn (busy.ts), never quoted in the transcript or in the prompt's echo.
  const live = (kinds: Parameters<typeof liveStatus>[3]) => liveStatus(lines, box ? box.top : -1, box ? box.bottom + 1 : undefined, kinds)
  if (live(['interrupt'])) reasons.push('busy')
  if (!box) return { ready: false, reasons: [...reasons, 'no-input-box'], box }
  const inner = box.bottom - box.top - 1
  if (inner !== 1) reasons.push(`multiline-input(${inner})`)
  const row = box.top + 1, line = lines[row] ?? ''
  if (!line.startsWith('❯')) reasons.push('no-prompt-glyph')
  const content = line.slice(1).trim()
  // 2.1.305 draws the placeholder (Try "...") in plain color; the reliable signal is the cursor parked right after "❯ ".
  const placeholder = /^Try ".*"$/.test(content) && cursor.x === 2
  if (content && !placeholder) reasons.push(content.startsWith('/') ? 'slash-command' : 'input-not-empty')
  if (cursor.y !== row) reasons.push('cursor-not-in-input')
  if (!content && cursor.x !== 2) reasons.push('cursor-not-at-start')
  // Status chrome can sit between the spinner/done line and the composer.
  const spinner = !!live(['hooks', 'spinner'])
  if (spinner) reasons.push('busy-spinner')
  const done = lines.slice(0, box.top).some(line => DONE.test(line.trim()))
  const stable = previous && !previous.exited && previous.cursor.x === cursor.x && previous.cursor.y === cursor.y && JSON.stringify(previous.lines) === JSON.stringify(lines)
  if (!spinner && !done && !stable) reasons.push('idle-not-positively-recognized')
  return { ready: reasons.length === 0, reasons, box }
}

// Reasons expected while our own paste sits in the input box.
const PASTE_TOLERATED = new Set(['input-not-empty', 'idle-not-positively-recognized', 'cursor-not-in-input', 'cursor-not-at-start'])

// Confirms the box holds our paste and nothing else, before Enter. This proves the format, not byte equality:
// equality is proven only by the envelope in UserPromptSubmit (submitted).
export function claudePasteLanded(screen: ClaudeScreen, text: string, version: string | null): { ok: boolean; mode: 'collapsed' | 'literal' | null; reason: string | null } {
  const verdict = claudeReadiness(screen, version)
  if (!verdict.box) return { ok: false, mode: null, reason: verdict.reasons.join(',') }
  const hard = verdict.reasons.filter(reason => !PASTE_TOLERATED.has(reason) && !reason.startsWith('multiline-input'))
  if (hard.length) return { ok: false, mode: null, reason: hard.join(',') }
  const { top, bottom } = verdict.box
  const input = screen.lines.slice(top + 1, bottom).map(line => line.replace(/^❯\s?/, '').trimEnd()).filter(line => line.trim())
  const extra = text.split('\n').length - 1
  // Large multi-line pastes collapse to "[Pasted text #N +K lines]"; smaller ones render literally, soft-wrapped,
  // with an NBSP after ❯ and a 2-space continuation indent, so whitespace is presentation there.
  const collapsed = extra > 0 && input.length === 1 && screen.cursor.y === top + 1 && new RegExp(`^\\[Pasted text #\\d+ \\+${extra} lines?\\]$`).test(input[0].trim())
  const squash = (value: string) => value.replace(/\s+/g, '')
  const literal = squash(input.join('')) === squash(text) && screen.cursor.y === bottom - 1
  if (collapsed) return { ok: true, mode: 'collapsed', reason: null }
  if (literal) return { ok: true, mode: 'literal', reason: null }
  return { ok: false, mode: null, reason: `input=${JSON.stringify(input).slice(0, 160)}` }
}
