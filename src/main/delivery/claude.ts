import { claudeLayoutReadiness } from '../claude-readiness'
import { normalizePrompt } from '../requests'
import { pasteProof, pastePrefix } from './paste-text'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen, Evidence, PasteEvidence } from './adapter'

// A running turn is a label, not a blocker (D61: idle is the settled screen, settle.ts).
const informative = new Set(['busy', 'busy-spinner'])
// What text in the box can look like: our paste (pasted) or, before one, a draft or Claude's own suggestion (ready).
const tolerated = new Set(['input-not-empty', 'cursor-not-in-input', 'cursor-not-at-start'])
const drafted = new Set(['input-not-empty', 'cursor-not-at-start'])
function composer(screen: DeliveryScreen, pasted: boolean) {
  const verdict = claudeLayoutReadiness(screen)
  if (!verdict.box) return { reason: 'no_input_box', box: null }
  const reasons = verdict.reasons.filter(reason => !informative.has(reason) &&
    !((pasted ? tolerated : drafted).has(reason) || reason.startsWith('multiline-input')))
  if (reasons.length) return { reason: reasons.join(','), box: verdict.box }
  if (screen.styled.some(row => row.cells.some(run => run.inverse))) return { reason: 'selection_or_popup', box: verdict.box }
  // Slash/@ menus and permission dialogs can draw above the composer without moving its cursor.
  if (screen.lines.some(line => /(?:^|\s)(?:esc to cancel|enter to select|suggestions|autocomplete)\b/i.test(line))) {
    return { reason: 'overlay', box: verdict.box }
  }
  return { reason: null, box: verdict.box }
}

function inputLines(screen: DeliveryScreen, top: number, bottom: number): string[] | null {
  const lines = screen.lines.slice(top + 1, bottom)
  if (!/^❯(?:[ \u00a0]|$)/.test(lines[0] ?? '')) return null
  return lines.map((line, index) => index === 0 ? line.slice(2) : line.startsWith('  ') ? line.slice(2) : line)
}

// Maestri mode submits by screen evidence, independent of version fixtures.
export function createClaudeAdapter(): DeliveryAdapter {
  return {
    preset: 'claude',
    ready(screen) {
      const found = composer(screen, false)
      if (found.reason || !found.box) return { ready: false, reason: found.reason }
      const { top, bottom } = found.box
      const content = (inputLines(screen, top, bottom) ?? []).join('\n').trim()
      if (content) {
        // Text in the box with nobody having typed in this terminal is Claude's own suggestion or placeholder (in
        // whatever style its theme draws it); a paste replaces it. Once a human typed, only dim or italic text is.
        const runs = screen.styled.filter(line => line.row > top && line.row < bottom).flatMap(line => line.cells)
          .filter(run => run.text.trim() && !/^❯\s*$/.test(run.text))
        const suggestion = runs.length > 0 && runs.every(run => (run.dim || run.italic) && !run.inverse)
        if (screen.humanInputRevision > 0 && !suggestion) return { ready: false, reason: 'human_draft' }
      }
      return { ready: true, reason: null }
    },
    async paste(context) {
      context.writePaste(context.envelope)
    },
    verify(screen, context): PasteEvidence {
      const no = (reason: string): PasteEvidence => ({ ok: false, proof: null, reason, seq: screen.seq })
      const found = composer(screen, true)
      if (found.reason || !found.box) return no(found.reason ?? 'no_input_box')
      const { top, bottom } = found.box
      if (screen.cursor.y <= top || screen.cursor.y >= bottom) return no('cursor_not_in_input')
      if (screen.seq <= context.baseline.seq) return no('paste_not_redrawn')
      const input = inputLines(screen, top, bottom)
      if (!input) return no('unknown_input_layout')
      const proof = pasteProof(input, context.envelope)
      if (proof) return { ok: true, proof, reason: null, seq: screen.seq }
      const extraLines = context.envelope.split('\n').length - 1
      const match = input.length === 1 ? /^\[Pasted text #(\d+)(?: \+(\d+) lines?)?\]$/.exec(input[0]) : null
      const old = context.baseline.lines.join('\n')
      // The M0 Claude capture defines K as extra LF, not total lines. A long single-line paste collapses with no line
      // count (D45, delivery capture 2026-10-28: 882 characters, "[Pasted text #1]"). Never accept an old marker.
      const counted = match?.[2] === undefined ? extraLines === 0 && context.envelope.length >= 200 : extraLines > 0 && Number(match[2]) === extraLines
      if (match && counted && !old.includes(input[0])) {
        return { ok: true, proof: 'collapsed-marker', reason: null, seq: screen.seq }
      }
      return no('paste_mismatch')
    },
    verifyPrefix(screen, context) {
      const found = composer(screen, true), box = found.box
      const lines = box && inputLines(screen, box.top, box.bottom)
      const ok = !found.reason && !!box && screen.cursor.y > box.top && screen.cursor.y < box.bottom &&
        screen.seq > context.baseline.seq && screen.humanInputRevision === context.humanInputRevision && !!lines && pastePrefix(lines, context.envelope)
      return { ok, proof: ok ? 'prefix' : null, reason: ok ? null : 'paste_prefix_mismatch', seq: screen.seq }
    },
    async submit(context) {
      context.writeEnter()
    },
    confirm(evidence: ConfirmationInput, context: AttemptContext): Evidence {
      // Product policy: a newer, cleared composer is sufficient screen evidence.
      if (evidence.kind === 'screen') {
        const after = evidence.afterEnter, box = claudeLayoutReadiness(after).box
        const empty = !!box && inputLines(after, box.top, box.bottom)?.join('\n').trim() === ''
        const modal = claudeLayoutReadiness(after).reasons.some(reason => ['permission', 'numbered-choice', 'picker', 'trust-dialog', 'modal'].includes(reason))
        const ok = after.seq > evidence.beforeEnter.seq && !after.exited && empty && !modal && !after.styled.some(row => row.cells.some(run => run.inverse))
        return { ok, reason: ok ? null : 'composer_not_cleared', seq: after.seq }
      }
      const ok = context.hooks && evidence.event === 'UserPromptSubmit' && evidence.agentId === context.binding.agentId &&
        evidence.generation === context.binding.generation && !!evidence.providerId && !!evidence.turnId &&
        normalizePrompt('claude', evidence.prompt) === context.envelope
      return { ok, reason: ok ? null : 'hook_mismatch', seq: context.baseline.seq }
    }
  }
}
