import { expect, it } from 'vitest'
import { createCodexAdapter } from './codex'
import { deliveryScreen } from './host'
import { context, hook } from './test-screens'
import { codexInspection } from './codex.test-screens'

it('defaults to paste-only and recognizes only an empty, styled, idle composer', () => {
  const adapter = createCodexAdapter()
  expect(adapter.validation).toBe('paste-only')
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
