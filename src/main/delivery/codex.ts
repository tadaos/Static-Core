import type { DeliveryAdapter, DeliveryScreen, PasteEvidence } from './adapter'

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
  if (screen.styled.length !== screen.rows) return { row: -1, reason: 'styles_unavailable' }
  if (screen.styled.some(row => row.cells.some(run => run.inverse || (run.bg !== -1 && run.text.trim())))) {
    return { row: -1, reason: 'selection_or_overlay' }
  }
  if (screen.lines.some(line => /esc to cancel|enter to (?:select|confirm)|^\s*(?:allow once|suggestions|autocomplete)\b/i.test(line)) ||
      !confirming && screen.lines.some(line => /esc to interrupt|^\s*(?:[•●]\s*)?(?:working|thinking)\s*(?:[.…]|$)/i.test(line))) {
    return { row: -1, reason: 'modal_or_busy' }
  }
  const candidates = screen.lines.flatMap((line, row) => /^› /.test(line) ? [row] : [])
  const row = candidates.at(-1) ?? -1
  if (row < 0 || screen.cursor.y < row) return { row, reason: 'no_composer' }
  return { row, reason: null }
}

function pasteProof(lines: string[], envelope: string): PasteEvidence['proof'] {
  // Terminal wrapping adds visual line breaks; retain spaces inside each row.
  // Empty padding below the cursor is chrome, not an extra logical newline.
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  if (lines.join('\n') === envelope) return 'full-text'
  const visible = lines.join(''), expected = envelope.replace(/\n/g, '')
  if (visible === expected) return 'full-text'
  // inspect() trims trailing terminal cells. Only at visual row boundaries may
  // spaces/newlines therefore be absent; spaces inside a row remain exact.
  const pattern = (value: string) => value.split('\n').map(row => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\n]*')
  if (new RegExp('^' + pattern(lines.join('\n')) + '$').test(envelope)) return 'full-text'
  // A bare paste counter cannot identify our request. A collapsed rendering must
  // show substantial, exact beginning AND ending evidence, with an explicit gap.
  const gaps = /\[…\]|\[\.\.\.\]|\[\d+ (?:lines?|characters?) (?:omitted|hidden)\]|…|\.{3}/g
  const rendered = lines.join('\n')
  for (const match of rendered.matchAll(gaps)) {
    const prefix = rendered.slice(0, match.index), suffix = rendered.slice(match.index! + match[0].length)
    if (prefix.replace(/\n/g, '').length < 64 || suffix.replace(/\n/g, '').length < 64) continue
    const start = new RegExp('^' + pattern(prefix)).exec(envelope)
    const end = new RegExp(pattern(suffix) + '$').exec(envelope)
    if (start && end && start[0].length + end[0].length < envelope.length) return 'collapsed-marker'
  }
  return null
}

// Maestri mode submits by screen evidence, independent of version fixtures.
export function createCodexAdapter(options: { submitValidated?: boolean } = {}): DeliveryAdapter {
  return {
    preset: 'codex',
    validation: options.submitValidated === false ? 'paste-only' : 'submit-validated',
    ready(screen) {
      const found = composer(screen)
      if (found.reason) return { ready: false, reason: found.reason }
      if (screen.cursor.y !== found.row || screen.cursor.x !== 2) return { ready: false, reason: 'cursor_not_at_start' }
      const text = screen.lines[found.row].slice(2)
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
      const input = screen.lines.slice(found.row, screen.cursor.y + 1).map((line, row) => row === 0 ? line.slice(2) : line.startsWith('  ') ? line.slice(2) : line)
      const proof = pasteProof(input, context.envelope)
      if (!proof) return no('paste_mismatch')
      return { ok: true, proof, reason: null, seq: screen.seq }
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
