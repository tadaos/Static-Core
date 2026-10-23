import type { DeliveryAdapter, DeliveryScreen, PasteEvidence } from './adapter'

function composer(screen: DeliveryScreen) {
  // Synthetic negative fixture only. Recognition can stop an observer, never approve a hook.
  const title = screen.lines.findLastIndex(line => /^\s*(?:[╭│┃]\s*)?(?:review (?:your )?hooks|hooks? (?:review|require approval|need approval))\s*[.!?:]?\s*$/i.test(line))
  const panel = title < 0 ? [] : screen.lines.slice(title + 1, title + 9)
  const choice = panel.findIndex(line => /^\s*(?:[›❯]\s*)?\d+\.\s+(?:trust|approve|enable|allow)\b/i.test(line))
  const controls = panel.findIndex(line => /^\s*Enter to confirm\s*[·•|]\s*Esc to cancel\s*$/i.test(line))
  // Require the panel's numbered choice, exact controls and cursor within it. A title in
  // history or a multiline composer containing "review hooks" / "approve" is not a review panel.
  const composerRow = screen.lines.findLastIndex(line => /^› (?!\d+\.)/.test(line))
  if (title >= 0 && choice >= 0 && controls > choice && composerRow < 0 && screen.cursor.y > title && screen.cursor.y <= title + 1 + controls) {
    return { row: -1, reason: 'hooks_review' }
  }
  if (screen.styled.length !== screen.rows) return { row: -1, reason: 'styles_unavailable' }
  if (screen.styled.some(row => row.cells.some(run => run.inverse || (run.bg !== -1 && run.text.trim())))) {
    return { row: -1, reason: 'selection_or_overlay' }
  }
  if (screen.lines.some(line => /esc to (?:cancel|interrupt)|enter to (?:select|confirm)|allow once|approve|suggestions|autocomplete|working|thinking/i.test(line))) {
    return { row: -1, reason: 'modal_or_busy' }
  }
  const candidates = screen.lines.flatMap((line, row) => /^› /.test(line) ? [row] : [])
  const row = candidates.at(-1) ?? -1
  if (row < 0 || screen.cursor.y < row) return { row, reason: 'no_composer' }
  // The synthetic fixture specifies a footer below the composer. Unknown layouts stay queued.
  if (!screen.lines.slice(row + 1).some(line => /\? for shortcuts/.test(line))) return { row, reason: 'unknown_footer' }
  return { row, reason: null }
}

// No real styled Codex capture has been approved: production is paste-only.
export function createCodexAdapter(options: { submitValidated?: boolean } = {}): DeliveryAdapter {
  return {
    preset: 'codex',
    validation: options.submitValidated ? 'submit-validated' : 'paste-only',
    ready(screen) {
      const found = composer(screen)
      if (found.reason) return { ready: false, reason: found.reason }
      if (screen.cursor.y !== found.row || screen.cursor.x !== 2) return { ready: false, reason: 'cursor_not_at_start' }
      const text = screen.lines[found.row].slice(2)
      if (text) {
        const runs = screen.styled.find(row => row.row === found.row)?.cells.filter(run => run.text.trim() && !/^›\s*$/.test(run.text))
        if (!runs?.length || !runs.every(run => run.dim || run.italic)) return { ready: false, reason: 'human_draft' }
      }
      return { ready: true, reason: null }
    },
    async paste(context) {
      context.writePaste(context.envelope)
    },
    verify(screen, context): PasteEvidence {
      const no = (reason: string): PasteEvidence => ({ ok: false, proof: null, reason, seq: screen.seq })
      const found = composer(screen)
      if (found.reason) return no(found.reason)
      if (screen.seq <= context.baseline.seq) return no('paste_not_redrawn')
      const footer = screen.lines.findIndex((line, row) => row > found.row && /\? for shortcuts/.test(line))
      const input = screen.lines.slice(found.row, footer).map((line, row) => row === 0 ? line.slice(2) : line.startsWith('  ') ? line.slice(2) : line)
      if (screen.cursor.y < found.row || screen.cursor.y >= footer) return no('cursor_not_in_input')
      if (input.join('\n') !== context.envelope) return no('paste_mismatch')
      return { ok: true, proof: 'full-text', reason: null, seq: screen.seq }
    },
    async submit(context) {
      context.writeEnter()
    },
    confirm(evidence, context) {
      if (evidence.kind === 'screen') return { ok: false, reason: 'screen_confirmation_unvalidated', seq: evidence.afterEnter.seq }
      const ok = context.hooks && evidence.event === 'UserPromptSubmit' && evidence.agentId === context.binding.agentId &&
        evidence.generation === context.binding.generation && !!evidence.providerId && !!evidence.turnId && evidence.prompt === context.envelope
      return { ok, reason: ok ? null : 'hook_mismatch', seq: context.baseline.seq }
    }
  }
}
