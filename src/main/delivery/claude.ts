import { claudeLayoutReadiness } from '../claude-readiness'
import { normalizePrompt } from '../requests'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen, Evidence } from './adapter'

// A running turn is a label, not a blocker (D61: idle is the settled screen, settle.ts).
const informative = new Set(['busy', 'busy-spinner'])
// What text in the box can look like before a paste: a draft or Claude's own suggestion (ready).
const drafted = new Set(['input-not-empty', 'cursor-not-at-start'])
function composer(screen: DeliveryScreen) {
  const verdict = claudeLayoutReadiness(screen)
  if (!verdict.box) return { reason: 'no_input_box', box: null }
  const reasons = verdict.reasons.filter(reason => !informative.has(reason) &&
    !(drafted.has(reason) || reason.startsWith('multiline-input')))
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
  if (!/^[❯>](?:[ \u00a0]|$)/.test(lines[0] ?? '')) return null
  return lines.map((line, index) => index === 0 ? line.slice(2) : line.startsWith('  ') ? line.slice(2) : line)
}

// Maestri mode submits by screen evidence, independent of version fixtures.
export function createClaudeAdapter(): DeliveryAdapter {
  return {
    preset: 'claude',
    ready(screen) {
      const found = composer(screen)
      if (found.reason || !found.box) return { ready: false, reason: found.reason }
      const { top, bottom } = found.box
      const content = (inputLines(screen, top, bottom) ?? []).join('\n').trim()
      if (content) {
        // Text in the box with nobody having typed in this terminal is Claude's own suggestion or placeholder (in
        // whatever style its theme draws it); a paste replaces it. Once a human typed, only dim or italic text is.
        const runs = screen.styled.filter(line => line.row > top && line.row < bottom).flatMap(line => line.cells)
          .filter(run => run.text.trim() && !/^[❯>]\s*$/.test(run.text))
        const suggestion = runs.length > 0 && runs.every(run => (run.dim || run.italic) && !run.inverse)
        if (screen.humanInputRevision > 0 && !suggestion) return { ready: false, reason: 'human_draft' }
      }
      return { ready: true, reason: null }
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
