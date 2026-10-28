import { claudeLayoutReadiness } from '../claude-readiness'
import { normalizePrompt } from '../requests'
import { pasteProof, pastePrefix } from './paste-text'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen, Evidence, PasteEvidence } from './adapter'

const tolerated = new Set(['input-not-empty', 'idle-not-positively-recognized', 'cursor-not-in-input', 'cursor-not-at-start'])
function composer(screen: DeliveryScreen, pasted: boolean, previous?: DeliveryScreen) {
  const verdict = claudeLayoutReadiness(screen, previous)
  if (!verdict.box) return { reason: 'no_input_box', box: null }
  const reasons = pasted ? verdict.reasons.filter(reason => !tolerated.has(reason) && !reason.startsWith('multiline-input')) : verdict.reasons
  if (reasons.length) return { reason: reasons.join(','), box: verdict.box }
  if (screen.styled.length !== screen.rows) return { reason: 'styles_unavailable', box: verdict.box }
  if (screen.styled.some(row => row.cells.some(run => run.inverse))) return { reason: 'selection_or_popup', box: verdict.box }
  // A non-default background can be a modal or a selected completion even without inverse video.
  // Themes with colored panels need their own captured fixture before this rule can be relaxed. Only the box and what
  // draws below it count: Claude 2.1.312 paints the user's own prompts in the transcript above with a background
  // (live test 2026-10-27, a request waited 89 s for one to scroll away).
  if (screen.styled.some(row => row.row >= verdict.box!.top && row.cells.some(run => run.text.trim() && run.bg !== -1))) {
    return { reason: 'overlay_style_unrecognized', box: verdict.box }
  }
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
  let previous: DeliveryScreen | undefined
  return {
    preset: 'claude',
    ready(screen) {
      // Repeated calls for the same inspection are not independent samples.
      const same = previous && screen.humanInputRevision === previous.humanInputRevision && screen.cols === previous.cols && screen.rows === previous.rows && screen.altScreen === previous.altScreen && JSON.stringify(screen.styled) === JSON.stringify(previous.styled) && JSON.stringify(screen.lines) === JSON.stringify(previous.lines) && screen.cursor.x === previous.cursor.x && screen.cursor.y === previous.cursor.y
      const prior = same && screen.parsedAt - previous!.parsedAt >= 150 ? previous : undefined
      const found = composer(screen, false, prior)
      if (!same) previous = structuredClone(screen)
      if (found.reason || !found.box) return { ready: false, reason: found.reason }
      const row = found.box.top + 1
      const content = (screen.lines[row] ?? '').slice(2).trimEnd()
      if (content) {
        // Cursor alone cannot distinguish a user's draft from an unstyled prediction.
        // Require an explicitly styled prediction; unknown themes stay queued.
        const runs = screen.styled.find(line => line.row === row)?.cells
        const placeholder = runs?.filter(run => run.text.trim() && !/^❯\s*$/.test(run.text))
        if (!placeholder?.length || !placeholder.every(run => (run.dim || run.italic) && !run.inverse)) {
          return { ready: false, reason: 'placeholder_style_unrecognized' }
        }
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
