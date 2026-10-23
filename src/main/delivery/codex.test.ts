import { expect, it } from 'vitest'
import { createCodexAdapter } from './codex'
import { deliveryScreen } from './host'
import { context, hook } from './test-screens'
import { codexInspection } from './codex.test-screens'
import hooksReview from '../fixtures/delivery/codex/hooks-review.synthetic.json'

it('enables screen submission and recognizes only an empty, styled, idle composer', () => {
  const adapter = createCodexAdapter()
  expect(adapter.validation).toBe('submit-validated')
  expect(adapter.ready(deliveryScreen(codexInspection(), 0, null)).ready).toBe(true)
  for (const draft of ['human draft', '/model', '@file']) {
    expect(adapter.ready(deliveryScreen(codexInspection(draft), 0, null)).ready).toBe(false)
  }
  for (const modal of ['Allow once', 'Enter to select', 'Working', 'Esc to cancel']) {
    const raw = codexInspection()
    raw.lines[0] = modal
    expect(adapter.ready(deliveryScreen(raw, 0, null)).ready).toBe(false)
  }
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
  const adapter = createCodexAdapter({ submitValidated: true })
  const screen = deliveryScreen(hooksReviewInspection(), 0, null)
  expect(adapter.ready(screen)).toEqual({ ready: false, reason: 'hooks_review' })
  expect(adapter.verify(screen, context())).toMatchObject({ ok: false, reason: 'hooks_review' })
  const ordinary = codexInspection('Please review hooks in the project')
  expect(adapter.ready(deliveryScreen(ordinary, 0, null)).reason).toBe('cursor_not_at_start')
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
