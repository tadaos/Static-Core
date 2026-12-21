import { expect, it } from 'vitest'
import { createCodexAdapter } from './codex'
import { DeliveryHost, deliveryScreen, type HostAttempt } from './host'
import { context, hook } from './test-screens'
import { tailBeforeCursor } from './plan'
import { UPDATE_MENU, codex164Inspection, codexInspection, codexMenuInspection } from './codex.test-screens'
import { renderEnvelope, type Request } from '../requests'
import hooksReview from '../fixtures/delivery/codex/hooks-review.synthetic.json'
// D49, delivery capture of the live test 6 (Codex 0.164): a long multi-line ask left without Enter.
import scrolled from '../fixtures/delivery/codex/d49-scrolled-composer.json'
// D50, the same test: a one-line ask of 1756 characters Codex showed as a marker.
import pasted from '../fixtures/delivery/codex/d50-pasted-content.json'

const realEnvelope = renderEnvelope({ id: '666d35fa-0000-4000-8000-000000000001', origin: 'claude-card', target: 'codex-card', body: 'diga oi; preserve  dois espaços e confira a ação; ' + 'conteúdo longo para testar omissão real. '.repeat(8), body_hash: 'a'.repeat(64) } as Request)
const collapsed = realEnvelope.replace(/\n/g, '').slice(0, 96) + '[…]' + realEnvelope.replace(/\n/g, '').slice(-96)

it.each([realEnvelope, collapsed])('draws a synthetic Codex 0.164.0 wrapped/collapsed paste that is never an empty composer (%#)', text => {
  const adapter = createCodexAdapter()
  const screen = deliveryScreen(codex164Inspection(text), 150, null)
  const start = screen.lines.findIndex(line => line.startsWith('› '))
  expect(screen.lines.slice(start, screen.cursor.y + 1).map(line => line.slice(2)).join('')).toBe(text.replace(/\n/g, ''))
  expect(adapter.ready(screen).ready).toBe(false)
})

it.each(['wrapped', 'collapsed', 'no-footer', 'human-draft', 'human-edit'] as const)('Codex 0.164.0 host sends Enter only for its visible paste: %s', async mode => {
  let clock = 100000, stage: 'empty' | 'pasted' | 'entered' = 'empty'
  const writes: string[] = []
  const host = new DeliveryHost({
    now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 300,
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

it('confirms only the exact correlated hook; an unchanged screen proves nothing', () => {
  const adapter = createCodexAdapter()
  const ctx = context()
  ctx.baseline = deliveryScreen(codexInspection(), 0, null)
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
  const ordinary = codexInspection('Please review hooks in the project')
  expect(adapter.ready(deliveryScreen(ordinary, 0, null)).reason).toBe('cursor_not_at_start')
})

it('recognizes the update menu and other numbered choices as waiting for the user, never as ready, and never a past prompt (D52)', () => {
  const adapter = createCodexAdapter()
  for (const menu of [UPDATE_MENU, UPDATE_MENU.map(line => line.replace('enter continue · esc skip', 'Press enter to continue'))]) {
    const screen = deliveryScreen(codexMenuInspection(menu), 0, null)
    expect(adapter.ready(screen)).toEqual({ ready: false, reason: 'update_choice' })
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

// D62: a long paste scrolls Codex's composer to its last rows (D49 capture); the Enter confirmation reads only the end
// before the cursor, so the scrolled-out start does not matter, and a changed end is another text.
it('finds the end of a long paste in a scrolled composer before the cursor, never a changed one (D49 capture)', () => {
  const text = scrolled.envelope.trimEnd(), last = scrolled.lines[23].trimEnd()
  expect(tailBeforeCursor(last, text)).toBe(true)
  expect(tailBeforeCursor(last.replace('aprovada', 'aprovado'), text)).toBe(false)
  // Once sent, the cursor's line is the empty composer.
  expect(tailBeforeCursor('› ', text)).toBe(false)
})

// D50: a long one-line paste Codex collapsed into "[Pasted Content N chars]" (1756 characters, four of them '→', shown
// as 1752): the marker before the cursor is the text still in the composer.
it('finds the marker of a long paste Codex collapsed before the cursor (D50 capture)', () => {
  const before = pasted.lines[pasted.cursor.y].slice(0, pasted.cursor.x)
  expect(before).toBe('› [Pasted Content 1752 chars]')
  expect(tailBeforeCursor(before, pasted.envelope)).toBe(true)
  expect(tailBeforeCursor(before + ' x', pasted.envelope)).toBe(false)
})
