// Claude Code TUI readiness, ported from the M0 T3 detector (spike/claude/t3/detector.cjs, progress/m0/t3-readiness-claude.md).
// Positive recognition only: anything unrecognized is NOT ready, and the caller must not write.
// Fingerprint is per version; an unknown version is never ready (opt-in per version comes later).
import type { Inspection } from './terminals'

export const CLAUDE_VERSIONS: readonly string[] = ['2.1.305']
// Revision of these rules. Bump it whenever the detector or the paste check changes: it invalidates every
// "trust this version" opt-in (claude-trust.ts), which then needs a new T3 run.
export const CLAUDE_ADAPTER = 'claude-tui-2'
export type ClaudeScreen = Pick<Inspection, 'lines' | 'cursor' | 'exited'>
export type InputBox = { top: number; bottom: number }
export type Readiness = { ready: boolean; reasons: string[]; box: InputBox | null }

const RULE = /^─{20,}\s*$/
const BLOCKERS: [RegExp, string][] = [
  [/esc to interrupt/i, 'busy'],
  [/Do you want to (proceed|make this edit|create|run)/i, 'permission'],
  // Permission and AskUserQuestion pickers. The permission dialog preselects "1. Yes": a blind Enter approves it.
  [/^\s*❯\s*\d+\.\s/m, 'numbered-choice'],
  [/Enter to (confirm|select)|↑\/↓ to (navigate|select)|Esc to cancel/i, 'picker'],
  // The folder trust dialog preselects "No, exit": a blind Enter ends the session.
  [/trust this folder|Quick safety check/i, 'trust-dialog'],
  [/Press .* to (continue|exit)/i, 'modal'],
]
const SPINNER = /^[·✢✳✶✻✽*]\s+\S.*…/
const EFFORT = /^\s{8,}\S{1,2}\s+\w+ · \/effort\s*$/

function findBox(lines: string[]): InputBox | null {
  // Last pair of rules near the bottom; the prompt sits between them.
  for (let bottom = lines.length - 1; bottom >= 2; bottom--) {
    if (!RULE.test(lines[bottom])) continue
    for (let top = bottom - 1; top >= 0 && bottom - top <= 12; top--) if (RULE.test(lines[top])) return { top, bottom }
  }
  return null
}

export function claudeReadiness(screen: ClaudeScreen, version: string | null): Readiness {
  if (!version || !CLAUDE_VERSIONS.includes(version)) return { ready: false, reasons: ['unknown-version'], box: null }
  return claudeLayoutReadiness(screen)
}

// v5 uses positive layout recognition; version/trust are diagnostic metadata only.
export function claudeLayoutReadiness(screen: ClaudeScreen): Readiness {
  if (screen.exited) return { ready: false, reasons: ['exited'], box: null }
  const { lines, cursor } = screen, reasons: string[] = []
  const text = lines.join('\n')
  for (const [pattern, reason] of BLOCKERS) if (pattern.test(text)) reasons.push(reason)
  const box = findBox(lines)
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
  // While a turn runs the box stays EMPTY and "esc to interrupt" is absent; only the status line above the box differs.
  // Idle needs a positive signal: the finished-turn line, or the startup banner with no spinner.
  // 2.1.306 draws a right-aligned effort indicator ("◐ medium · /effort") between that line and the box; it is
  // chrome, not a status, so it is skipped and never counts as idle by itself.
  let k = box.top - 1; while (k > 0 && (!lines[k].trim() || EFFORT.test(lines[k]))) k--
  const above = (lines[k] ?? '').trim()
  const before = lines.slice(0, box.top)
  const spinner = SPINNER.test(above) || /running \w+ hooks/i.test(above)
  const done = /^✻ .+ for \d+[smh].* · done\b/.test(above)
  const startup = before.some(l => /Claude Code v\d/.test(l)) && !before.some(l => SPINNER.test(l.trim()))
  if (spinner) reasons.push('busy-spinner')
  else if (!done && !(startup && placeholder)) reasons.push('idle-not-positively-recognized')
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
