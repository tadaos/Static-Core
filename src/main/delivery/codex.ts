import type { DeliveryAdapter, DeliveryScreen, PasteEvidence } from './adapter'
import { pastedCounts, pasteProof, pastePrefix } from './paste-text'
import { liveStatus } from './busy'

function composer(screen: DeliveryScreen, confirming = false) {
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
  // D52 (live test 7, Codex 0.164): a menu that waits for the user's choice, e.g. "Update available" with "› 1. Update
  // now / 2. Skip / 3. Skip until next version". Its own reason, so the card and the senders tell the user; never
  // answered here (no Esc, no Skip).
  // A prompt of the user's own that began "1." echoes in the history the same way: only the last such row counts, with
  // another numbered option next to it, the menu's controls below it and no composer after it.
  const selected = screen.lines.findLastIndex(line => /^\s*› \d+\.\s+\S/.test(line))
  const below = selected < 0 ? [] : screen.lines.slice(selected + 1)
  if (selected >= 0 && screen.lines.some((line, index) => Math.abs(index - selected) <= 3 && index !== selected && /^\s+\d+\.\s+\S/.test(line)) &&
      below.some(line => /\benter\b.*\b(?:continue|confirm|select)\b|\besc\b.*\bskip\b/i.test(line)) && !below.some(line => /^› (?!\d+\.)/.test(line))) {
    const update = screen.lines.some(line => /^\s*(?:[✨•]\s*)?Update available\b/i.test(line)) && screen.lines.some(line => /\bUpdate now\b/i.test(line))
    return { row: -1, reason: update ? 'update_choice' : 'numbered_choice' }
  }
  if (screen.styled.length !== screen.rows) return { row: -1, reason: 'styles_unavailable' }
  if (screen.styled.some(row => row.cells.some(run => run.inverse || (run.bg !== -1 && run.text.trim())))) {
    return { row: -1, reason: 'selection_or_overlay' }
  }
  // D57: a running turn only by a status where one is drawn, never by a reply or a prompt that quotes one (busy.ts).
  const footer = composerRow < 0 ? undefined : Math.max(composerRow, screen.cursor.y) + 1
  if (screen.lines.some(line => /esc to cancel|enter to (?:select|confirm)|^\s*(?:allow once|suggestions|autocomplete)\b/i.test(line)) ||
      !confirming && liveStatus(screen.lines, composerRow, footer)) {
    return { row: -1, reason: 'modal_or_busy' }
  }
  const candidates = screen.lines.flatMap((line, row) => /^› /.test(line) ? [row] : [])
  const row = candidates.at(-1) ?? -1
  if (row < 0 || screen.cursor.y < row) return { row, reason: 'no_composer' }
  return { row, reason: null }
}

// The composer's rows, from its first to the cursor's, without the "› " and the continuation indent. A composer
// scrolled past its first rows (a long paste) ends its first visible row with a dim "↑" (D49, Codex 0.164 capture
// 2026-10-28): only that run, the row's last visible one and dim, is dropped; the same character in any other place
// or style is text.
function input(screen: DeliveryScreen, row: number): string[] {
  const rows = screen.lines.slice(row, screen.cursor.y + 1).map((line, index) => index === 0 ? line.slice(2) : line.startsWith('  ') ? line.slice(2) : line)
  const last = screen.styled.find(styled => styled.row === row)?.cells.filter(run => run.text.trim()).at(-1)
  if (rows.length && last?.dim && last.text.trim() === '↑' && /↑\s*$/.test(rows[0])) rows[0] = rows[0].replace(/↑\s*$/, '')
  return rows
}

// Maestri mode submits by screen evidence, independent of version fixtures.
export function createCodexAdapter(): DeliveryAdapter {
  return {
    preset: 'codex',
    ready(screen) {
      const found = composer(screen)
      if (found.reason) return { ready: false, reason: found.reason }
      if (screen.cursor.y !== found.row || screen.cursor.x !== 2) return { ready: false, reason: 'cursor_not_at_start' }
      const text = screen.lines[found.row].slice(2).trimEnd()
      if (text) {
        const runs = screen.styled.find(row => row.row === found.row)?.cells.filter(run => run.text.trim() && !/^›\s*$/.test(run.text))
        if (text !== 'Ask Codex to do anything' && (!runs?.length || !runs.every(run => run.dim || run.italic))) return { ready: false, reason: 'human_draft' }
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
      if (screen.humanInputRevision !== context.humanInputRevision) return no('human_input_changed')
      // Never infer ownership from a pre-existing draft, even if it resembles us.
      if (!this.ready(context.baseline).ready) return no('baseline_not_ready')
      // The cursor bounds the visible input even when the footer is absent. A
      // footer-like string inside the envelope must not truncate our evidence.
      if (screen.cursor.y < found.row || screen.cursor.y >= screen.rows) return no('cursor_not_in_input')
      const rows = input(screen, found.row), proof = pasteProof(rows, context.envelope)
      if (proof) return { ok: true, proof, reason: null, seq: screen.seq }
      // A long paste collapses into "[Pasted Content N chars]" on the composer's row (D50). Only a marker the baseline
      // did not show, alone on that row, whose N counts this envelope.
      const marker = rows.length === 1 ? rows[0].trimEnd() : ''
      const count = /^\[Pasted Content (\d+) chars\]$/.exec(marker)?.[1]
      if (count && pastedCounts(context.envelope).includes(Number(count)) && !context.baseline.lines.some(line => line.includes(marker))) {
        return { ok: true, proof: 'collapsed-marker', reason: null, seq: screen.seq }
      }
      return no('paste_mismatch')
    },
    verifyPrefix(screen, context) {
      const found = composer(screen)
      const ok = !found.reason && screen.seq > context.baseline.seq && screen.humanInputRevision === context.humanInputRevision &&
        this.ready(context.baseline).ready && pastePrefix(input(screen, found.row), context.envelope)
      return { ok, proof: ok ? 'prefix' : null, reason: ok ? null : 'paste_prefix_mismatch', seq: screen.seq }
    },
    async submit(context) {
      context.writeEnter()
    },
    confirm(evidence, context) {
      if (evidence.kind === 'screen') {
        const after = evidence.afterEnter, found = composer(after, true)
        const text = found.row < 0 ? null : after.lines[found.row].slice(2).trim()
        const ok = after.seq > evidence.beforeEnter.seq && !after.exited && text !== null && (text === '' || text === 'Ask Codex to do anything') && !found.reason
        return { ok, reason: ok ? null : 'composer_not_cleared', seq: after.seq }
      }
      const ok = context.hooks && evidence.event === 'UserPromptSubmit' && evidence.agentId === context.binding.agentId &&
        evidence.generation === context.binding.generation && !!evidence.providerId && !!evidence.turnId && evidence.prompt === context.envelope
      return { ok, reason: ok ? null : 'hook_mismatch', seq: context.baseline.seq }
    }
  }
}
