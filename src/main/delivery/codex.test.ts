import { expect, it } from 'vitest'
import { createCodexAdapter } from './codex'
import { DeliveryHost, deliveryScreen, type HostAttempt } from './host'
import { context, hook } from './test-screens'
import { UPDATE_MENU, codex164Inspection, codexInspection, codexMenuInspection } from './codex.test-screens'
import { renderEnvelope, type Request } from '../requests'
import hooksReview from '../fixtures/delivery/codex/hooks-review.synthetic.json'
// D49, delivery capture of the live test 6 (Codex 0.164): a long multi-line ask left without Enter.
import scrolled from '../fixtures/delivery/codex/d49-scrolled-composer.json'
// D50, the same test: a one-line ask of 1756 characters Codex showed as a marker.
import pasted from '../fixtures/delivery/codex/d50-pasted-content.json'
import type { DeliveryScreen } from './adapter'

const realEnvelope = renderEnvelope({ id: '666d35fa-0000-4000-8000-000000000001', origin: 'claude-card', target: 'codex-card', body: 'diga oi; preserve  dois espaços e confira a ação; ' + 'conteúdo longo para testar omissão real. '.repeat(8), body_hash: 'a'.repeat(64) } as Request)
const collapsed = realEnvelope.replace(/\n/g, '').slice(0, 96) + '[…]' + realEnvelope.replace(/\n/g, '').slice(-96)

it.each([realEnvelope, collapsed])('recognizes synthetic Codex 0.164.0 wrapped/collapsed paste without mistaking it for a human draft (%#)', text => {
  const adapter = createCodexAdapter(), ctx = context()
  ctx.envelope = realEnvelope
  ctx.baseline = deliveryScreen(codex164Inspection(), 0, null)
  const screen = deliveryScreen(codex164Inspection(text), 150, null)
  const start = screen.lines.findIndex(line => line.startsWith('› '))
  expect(screen.lines.slice(start, screen.cursor.y + 1).map(line => line.slice(2)).join('')).toBe(text.replace(/\n/g, ''))
  expect(adapter.ready(screen).ready).toBe(false)
  expect(adapter.verify(screen, ctx)).toMatchObject({ ok: true, reason: null, proof: text === realEnvelope ? 'full-text' : 'collapsed-marker' })
  const noFooter = structuredClone(screen)
  noFooter.lines[noFooter.rows - 1] = ''
  expect(adapter.verify(noFooter, ctx).ok).toBe(true)
  expect(adapter.verify({ ...screen, humanInputRevision: 1 }, ctx)).toMatchObject({ ok: false, reason: 'human_input_changed' })
  ctx.baseline = screen
  expect(adapter.verify({ ...screen, seq: screen.seq + 1 }, ctx)).toMatchObject({ ok: false, reason: 'baseline_not_ready' })
})

it('rejects truncated endpoints, altered spaces and guessed collapsed markers on 0.164.0', () => {
  const adapter = createCodexAdapter(), ctx = context()
  ctx.envelope = realEnvelope; ctx.baseline = deliveryScreen(codex164Inspection(), 0, null)
  // The envelope ends in a space no screen shows; truncation drops its last visible character.
  for (const text of [realEnvelope.trimEnd().slice(0, -1), realEnvelope.replace('  dois', ' dois'), collapsed + 'extra', 'wrong' + collapsed, '[Pasted Content 1000 chars]', realEnvelope.slice(0, 20) + '…' + realEnvelope.slice(-20)]) {
    expect(adapter.verify(deliveryScreen(codex164Inspection(text), 150, null), ctx).ok).toBe(false)
  }
})

it('tolerates spaces trimmed by terminal inspection only at visual wrap boundaries', () => {
  const adapter = createCodexAdapter(), ctx = context()
  ctx.envelope = 'STCORE_REQUEST_V1 ' + 'a'.repeat(52) + ' ' + 'b'.repeat(100) + '\nReply exactly to this request.'
  ctx.baseline = deliveryScreen(codex164Inspection(), 0, null)
  const raw = codex164Inspection(ctx.envelope)
  raw.lines = raw.lines.map(line => line.trimEnd())
  expect(adapter.verify(deliveryScreen(raw, 150, null), ctx).proof).toBe('full-text')
})

it.each(['wrapped', 'collapsed', 'no-footer', 'human-draft', 'human-edit'] as const)('Codex 0.164.0 host sends Enter only for its visible paste: %s', async mode => {
  let clock = 100000, stage: 'empty' | 'pasted' | 'entered' = 'empty'
  const writes: string[] = []
  const host = new DeliveryHost({
    now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 300, confirmationTimeoutMs: 300,
    inspect: async () => {
      const raw = codex164Inspection(stage === 'pasted' ? mode === 'collapsed' ? collapsed : realEnvelope : mode === 'human-draft' ? 'texto humano antes do pedido' : undefined, { seq: stage === 'empty' ? 1 : stage === 'pasted' ? 2 : 3 })
      if (mode === 'human-edit' && stage === 'pasted') raw.humanInputRevision = 1
      if (mode === 'no-footer') raw.lines[raw.rows - 1] = ''
      return raw
    },
    write: (_id, text) => { writes.push(text); stage = text === '\r' ? 'entered' : 'pasted' }
  })
  const input: HostAttempt = {
    binding: context().binding, requestId: 'd15', envelope: realEnvelope, signal: new AbortController().signal,
    launch: { promptRevision: 1, promptSeq: 1 }, hooks: false, eligible: () => null,
    prepare() {}, written() {}, confirmed() {}, unknown() {}
  }
  const result = await host.attempt(createCodexAdapter(), input)
  if (mode === 'human-draft') { expect(result.state).toBe('not_ready'); expect(writes).toHaveLength(0) }
  else if (mode === 'human-edit') { expect(result.state).toBe('unknown'); expect(writes).toHaveLength(1) }
  else { expect(result.state).toBe('confirmed'); expect(writes).toEqual(['\x1b[200~' + realEnvelope + '\x1b[201~', '\r']) }
})

it('enables screen submission and recognizes only an empty, styled, idle composer', () => {
  const adapter = createCodexAdapter()
  expect(adapter.ready(deliveryScreen(codexInspection(), 0, null)).ready).toBe(true)
  for (const draft of ['human draft', '/model', '@file']) {
    expect(adapter.ready(deliveryScreen(codexInspection(draft), 0, null)).ready).toBe(false)
  }
  for (const modal of ['Allow once', 'Enter to select', 'Esc to cancel']) {
    const raw = codexInspection()
    raw.lines[0] = modal
    expect(adapter.ready(deliveryScreen(raw, 0, null)).ready).toBe(false)
  }
  // D61: a running turn is a label, not a blocker; the settled screen (host.ts) decides when to paste.
  const working = codexInspection()
  working.lines[0] = '• Working (3s • esc to interrupt)'
  expect(adapter.ready(deliveryScreen(working, 0, null)).ready).toBe(true)
  const overlay = codexInspection()
  overlay.styled![0].runs[0].inverse = true
  expect(adapter.ready(deliveryScreen(overlay, 0, null)).ready).toBe(false)
})

it('proves full text with whitespace and LF intact, never a truncated or guessed collapsed marker', () => {
  const adapter = createCodexAdapter()
  const ctx = context()
  ctx.baseline = deliveryScreen(codexInspection(), 0, null)
  expect(adapter.verify(deliveryScreen(codexInspection(ctx.envelope), 0, null), ctx).proof).toBe('full-text')
  for (const text of [ctx.envelope.slice(0, -1), ctx.envelope.replace('  ', ' '), '[Pasted text #1 +1 lines]']) {
    expect(adapter.verify(deliveryScreen(codexInspection(text), 0, null), ctx).ok).toBe(false)
  }
  expect(adapter.verify(ctx.baseline, ctx).ok).toBe(false)
  expect(adapter.confirm(hook(), ctx).ok).toBe(true)
  expect(adapter.confirm(hook({generation:2}), ctx).ok).toBe(false)
  expect(adapter.confirm(hook({prompt:ctx.envelope + 'x'}), ctx).ok).toBe(false)
  expect(adapter.confirm({kind:'screen', beforeEnter:ctx.baseline, afterEnter:ctx.baseline}, ctx).ok).toBe(false)
})

function hooksReviewInspection() {
  return codexInspection(undefined, {
    lines: hooksReview.lines, rows: hooksReview.lines.length, cols: hooksReview.cols, cursor: hooksReview.cursor,
    styled: hooksReview.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: row === 3 }] }))
  })
}

it('classifies synthetic hook review before overlay/composer guards and never treats it as ready', () => {
  const adapter = createCodexAdapter()
  const screen = deliveryScreen(hooksReviewInspection(), 0, null)
  expect(adapter.ready(screen)).toEqual({ ready: false, reason: 'hooks_review' })
  expect(adapter.verify(screen, context())).toMatchObject({ ok: false, reason: 'hooks_review' })
  const ordinary = codexInspection('Please review hooks in the project')
  expect(adapter.ready(deliveryScreen(ordinary, 0, null)).reason).toBe('cursor_not_at_start')
})

it('recognizes the update menu and other numbered choices as waiting for the user, never as ready, and never a past prompt (D52)', () => {
  const adapter = createCodexAdapter()
  for (const menu of [UPDATE_MENU, UPDATE_MENU.map(line => line.replace('enter continue · esc skip', 'Press enter to continue'))]) {
    const screen = deliveryScreen(codexMenuInspection(menu), 0, null)
    expect(adapter.ready(screen)).toEqual({ ready: false, reason: 'update_choice' })
    expect(adapter.verify(screen, context())).toMatchObject({ ok: false, reason: 'update_choice' })
  }
  const other = deliveryScreen(codexMenuInspection(['  Allow Codex to work in this folder?', '', '› 1. Yes, continue', '  2. No, quit', '', '  Press enter to confirm']), 0, null)
  expect(adapter.ready(other)).toEqual({ ready: false, reason: 'numbered_choice' })
  // A prompt of the user's that began "1." stays in the history above an idle composer: ready.
  const history = codex164Inspection()
  history.lines.splice(3, 4, '› 1. compare as metas', '  2. press enter to continue', '', '• Done.')
  expect(adapter.ready(deliveryScreen(history, 0, null))).toEqual({ ready: true, reason: null })
})

it('does not classify a human draft or historical review text as the hooks review panel', () => {
  const adapter = createCodexAdapter()
  for (const draft of ['request\nreview hooks\napprove', 'request\nReview hooks\n1. Trust these hooks\nEnter to confirm · Esc to cancel']) {
    const verdict = adapter.ready(deliveryScreen(codexInspection(draft), 0, null))
    expect(verdict.ready).toBe(false)
    expect(verdict.reason).not.toBe('hooks_review')
  }
  const historical = codexInspection()
  historical.lines.splice(0, hooksReview.lines.length, ...hooksReview.lines)
  expect(adapter.ready(deliveryScreen(historical, 0, null)).reason).not.toBe('hooks_review')
})

it('proves the end of a long paste in a scrolled composer, past the dim ↑ Codex paints on its first visible row, never a changed text (D49)', () => {
  const adapter = createCodexAdapter(), ctx = context()
  ctx.envelope = scrolled.envelope; ctx.baseline = deliveryScreen(codex164Inspection(), 0, null)
  const screen: DeliveryScreen = { ...scrolled, rows: scrolled.viewport.rows, cols: scrolled.viewport.cols, bracketedPaste: true, altScreen: true, parsedAt: 150, lastTypedAt: null, humanInputRevision: 0, promptRevision: 0, promptSeq: 0, exited: false }
  expect(adapter.verifyPrefix!(screen, ctx)).toMatchObject({ ok: true, proof: 'prefix' })
  // The same ↑ in the text's own style is text: it does not match the envelope.
  const plain = structuredClone(screen)
  plain.styled[11].cells[1].dim = false
  expect(adapter.verifyPrefix!(plain, ctx).ok).toBe(false)
  // Any changed character of what is visible, the first row's included, is another text.
  for (const [row, from, to] of [[11, 'código', 'codigo'], [12, 'tadao', 'tadeu'], [23, 'aprovada', 'aprovado']] as const) {
    const changed = structuredClone(screen)
    changed.lines[row] = changed.lines[row].replace(from, to)
    expect(adapter.verifyPrefix!(changed, ctx).ok).toBe(false)
  }
  // An arrow anywhere else on the row is not the indicator.
  const moved = structuredClone(screen)
  moved.lines[11] = moved.lines[11].replace('em C: ↑', 'em ↑ C:')
  expect(adapter.verifyPrefix!(moved, ctx).ok).toBe(false)
})

it('proves a long paste Codex collapsed into "[Pasted Content N chars]", counted without the arrows it drops, only when new and alone on the composer row (D50)', () => {
  const adapter = createCodexAdapter(), ctx = context()
  ctx.envelope = pasted.envelope; ctx.baseline = deliveryScreen(codex164Inspection(), 0, null)
  const screen: DeliveryScreen = { ...pasted, rows: pasted.viewport.rows, cols: pasted.viewport.cols, bracketedPaste: true, altScreen: true, parsedAt: 150, lastTypedAt: null, humanInputRevision: 0, promptRevision: 0, promptSeq: 0, exited: false }
  // The capture: 1756 characters, four of them '→', shown as 1752.
  expect([...pasted.envelope].length).toBe(1756)
  expect(adapter.verify(screen, ctx)).toMatchObject({ ok: true, proof: 'collapsed-marker' })
  const shown = (text: string) => { const s = structuredClone(screen); s.lines[24] = s.lines[24].replace('[Pasted Content 1752 chars]', text); return s }
  expect(adapter.verify(shown('[Pasted Content 1756 chars]'), ctx).ok).toBe(true)
  for (const text of ['[Pasted Content 1751 chars]', '[Pasted Content 1753 chars]', '[Pasted Content 1752 chars] x', '[Pasted text #1]', '[Pasted Content chars]']) {
    expect(adapter.verify(shown(text), ctx)).toMatchObject({ ok: false, reason: 'paste_mismatch' })
  }
  // A marker the baseline already showed (in history or a draft) is not this paste.
  const before = codex164Inspection()
  before.lines[0] = '› [Pasted Content 1752 chars]'
  expect(adapter.verify(screen, { ...ctx, baseline: deliveryScreen(before, 0, null) })).toMatchObject({ ok: false, reason: 'paste_mismatch' })
  // Another envelope with the same marker does not count.
  expect(adapter.verify(screen, { ...ctx, envelope: pasted.envelope.replace('→', '-') })).toMatchObject({ ok: false })
  expect(adapter.verify(screen, { ...ctx, envelope: pasted.envelope + 'x' })).toMatchObject({ ok: false })
})
