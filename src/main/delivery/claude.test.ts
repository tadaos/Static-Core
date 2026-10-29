import { describe, expect, it } from 'vitest'
import { createClaudeAdapter } from './claude'
import { deliveryScreen } from './host'
import { context, envelope, hook, inspection, pasted } from './test-screens'
import real308 from '../fixtures/delivery/claude/diag-2.1.308-1.json'

const adapter = createClaudeAdapter()
const screen = (raw = inspection()) => deliveryScreen(raw, 0, null)
describe('Claude v5 positive styled recognition', () => {
  // D61: idle is the settled screen (settle.ts, host.ts), not a done marker; a running turn is a label, not a blocker.
  it('needs no done marker and does not wait on a status line', () => {
    const adapter = createClaudeAdapter(), raw = inspection()
    raw.lines = raw.lines.map(line => /^✻/.test(line.trim()) ? 'unrecognized status' : line)
    raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
    const first = deliveryScreen(raw, 1000, null)
    expect(adapter.ready(first)).toEqual({ ready: true, reason: null })
    first.lines[0] = '✶ Thinking…'
    expect(adapter.ready(first)).toEqual({ ready: true, reason: null })
  })
  // Real capture (Claude 2.1.308, idle, no done marker): the screen that used to stay queued as
  // idle-not-positively-recognized is ready under D61; whether it settled is the host's (settle.ts).
  it('is ready on the real 2.1.308 idle screen with no done marker (D61)', () => {
    const raw = inspection(undefined, { lines: real308.lines, rows: real308.viewport.rows, cols: real308.viewport.cols, cursor: { x: real308.cursor.x, y: real308.cursor.y },
      styled: real308.styled as never, altScreen: real308.modes.altScreen })
    expect(adapter.ready(screen(raw))).toEqual({ ready: true, reason: null })
  })
  it('enables production submission based on screen evidence', () => {
    expect(adapter.ready(screen())).toEqual({ ready: true, reason: null })
  })
  it('needs no styles nor a known background, and rejects inverse selections, human drafts and permission pickers', () => {
    expect(adapter.ready(screen(inspection(undefined, { styled: undefined })))).toEqual({ ready: true, reason: null })
    const inverse = inspection()
    inverse.styled![0].runs[0].inverse = true
    expect(adapter.ready(screen(inverse)).reason).toBe('selection_or_popup')
    const colored = inspection(), below = colored.rows - 1
    colored.styled![below].runs[0] = { text: 'selected completion', fg: 15, bg: 4, dim: false, italic: false, inverse: false }
    expect(adapter.ready(screen(colored))).toEqual({ ready: true, reason: null })
    // Claude 2.1.312 paints the user's own prompts in the transcript with a background: not an overlay.
    const transcript = inspection()
    transcript.lines[0] = '❯ Troquei o modelo do Codex.'
    transcript.styled![0].runs[0] = { text: transcript.lines[0], fg: -1, bg: 3618615, dim: false, italic: false, inverse: false }
    expect(adapter.ready(screen(transcript))).toEqual({ ready: true, reason: null })
    // Text in the box with nobody having typed is Claude's own suggestion; once a human typed, it is a draft.
    expect(adapter.ready(screen(pasted('human draft')))).toEqual({ ready: true, reason: null })
    expect(adapter.ready(screen(pasted('human draft', { humanInputRevision: 1 })))).toEqual({ ready: false, reason: 'human_draft' })
    const modal = inspection()
    modal.lines[0] = '❯ 1. Yes'
    expect(adapter.ready(screen(modal)).reason).toContain('numbered-choice')
  })
  it('distinguishes dim prediction from identical plain user text', () => {
    const raw = inspection()
    raw.lines[29] = ' ▐▛███▛█   Claude Code v99.0.0'
    raw.lines[32] = '❯ Try "write a test"'
    raw.styled![32].runs = [
      { text: '❯ ', fg: -1, bg: -1, dim: false, italic: false, inverse: false },
      { text: 'Try "write a test"', fg: -1, bg: -1, dim: true, italic: false, inverse: false }
    ]
    expect(adapter.ready(screen(raw)).ready).toBe(true)
    raw.humanInputRevision = 1
    expect(adapter.ready(screen(raw)).ready).toBe(true)
    raw.styled![32].runs[1].dim = false
    expect(adapter.ready(screen(raw)).reason).toBe('human_draft')
    raw.humanInputRevision = 0
    expect(adapter.ready(screen(raw)).ready).toBe(true)
  })
  it('rejects slash and @ overlays outside the input box', () => {
    for (const label of ['Suggestions for @file', 'Enter to select /command']) {
      const raw = inspection()
      raw.lines[0] = label
      expect(adapter.ready(screen(raw)).ready).toBe(false)
    }
  })
  it('accepts visual line breaks while preserving spaces inside rows', () => {
    expect(adapter.verify(screen(pasted()), context()).proof).toBe('full-text')
    expect(adapter.verify(screen(pasted(envelope.replace('\n', ''))), context()).ok).toBe(true)
    for (const text of [envelope.replace('  ', ' '), envelope.slice(0, -1), envelope + ' extra']) {
      expect(adapter.verify(screen(pasted(text)), context()).ok).toBe(false)
    }
  })
  it('finds a composer grown past 12 rows by a long paste, as Claude draws it with the fullscreen renderer off (D40)', () => {
    const long = Array.from({ length: 13 }, (_, i) => `Linha ${i + 1} da delegação: implemente a tarefa e mande ao GPT-Sol.`).join('\n')
    expect(adapter.verify(screen(pasted(long)), { ...context(), envelope: long }).proof).toBe('full-text')
  })
  it('accepts the line-count-free marker Claude shows for a long single-line paste, and only for one (D45)', () => {
    const long = 'Aqui é o GPT-Sol. Tarefa 10: ajustes bloqueantes; '.repeat(18).trim()
    expect(adapter.verify(screen(pasted('[Pasted text #1]')), { ...context(), envelope: long }).proof).toBe('collapsed-marker')
    expect(adapter.verify(screen(pasted('[Pasted text #1]')), { ...context(), envelope: 'curta' }).ok).toBe(false)
    expect(adapter.verify(screen(pasted('[Pasted text #1]')), context()).ok).toBe(false)
    const ctx = { ...context(), envelope: long }
    ctx.baseline = { ...ctx.baseline, lines: ['[Pasted text #1]', ...ctx.baseline.lines.slice(1)] }
    expect(adapter.verify(screen(pasted('[Pasted text #1]')), ctx).ok).toBe(false)
  })
  it('accepts only a new compatible collapsed marker with or without hooks', () => {
    const collapsed = screen(pasted('[Pasted text #2 +1 lines]'))
    expect(adapter.verify(collapsed, context()).proof).toBe('collapsed-marker')
    expect(adapter.verify(collapsed, { ...context(), hooks: false }).ok).toBe(true)
    expect(adapter.verify(screen(pasted('[Pasted text #2 +2 lines]')), context()).ok).toBe(false)
    const ctx = context()
    ctx.baseline.lines[0] = '[Pasted text #2 +1 lines]'
    expect(adapter.verify(collapsed, ctx).ok).toBe(false)
    expect(adapter.verify(screen(pasted(undefined, { seq: 1 })), context()).ok).toBe(false)
  })
  it('confirms only exact correlated hooks; an empty composer proves nothing', () => {
    expect(adapter.confirm(hook(), context()).ok).toBe(true)
    for (const bad of [hook({ prompt: envelope + 'x' }), hook({ generation: 2 }), hook({ turnId: '' }), hook({ agentId: 'another-agent' })]) {
      expect(adapter.confirm(bad, context()).ok).toBe(false)
    }
    expect(adapter.confirm(hook({ prompt: '<pasted_content id="p1">\n' + envelope + '\n</pasted_content id="p1">' }), context()).ok).toBe(true)
    expect(adapter.confirm({ kind: 'screen', beforeEnter: screen(pasted()), afterEnter: screen() }, context()).ok).toBe(false)
  })
})
