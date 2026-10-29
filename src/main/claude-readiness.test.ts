import { describe, expect, it } from 'vitest'
import { claudeLayoutReadiness, claudePasteLanded, claudeReadiness, type ClaudeScreen } from './claude-readiness'
import { renderEnvelope, type Request } from './requests'
import fixtures from './fixtures/claude-2.1.305.json'
import fixtures306 from './fixtures/claude-2.1.306.json'

const V = '2.1.305'
const real = (name: 'startupIdle' | 'doneIdle' | 'busyEmptyBox' | 'literalPastePending'): ClaudeScreen => structuredClone(fixtures[name])
const RULE = '─'.repeat(120)
// Replaces the input box of a real idle screen, keeping everything above it.
function withInput(base: ClaudeScreen, input: string[], cursor: { x: number; y?: number }): ClaudeScreen {
  const top = base.lines.findLastIndex((line, index) => line.startsWith('─') && base.lines[index + 1]?.startsWith('❯'))
  const lines = [...base.lines.slice(0, top), RULE, ...input, RULE, '  [Opus 5.5] | t6c | Used Context: 5%']
  const shifted = lines.slice(Math.max(0, lines.length - base.lines.length))
  const row = shifted.indexOf(RULE, Math.max(0, shifted.length - input.length - 3)) + 1
  return { lines: shifted, cursor: { x: cursor.x, y: cursor.y ?? row + input.length - 1 }, exited: false }
}
// Literal paste as 2.1.305 draws it: NBSP after ❯, soft wrap at the width, 2-space continuation indent.
function literal(text: string, width = 120) {
  const out: string[] = []
  for (const logical of text.split('\n')) for (let i = 0; i === 0 || i < logical.length; i += width - 2) out.push((out.length ? '  ' : '❯ ') + logical.slice(i, i + width - 2))
  return out
}
const request = (body: string, id = '0b6a2f8e-1c1d-4f7e-9a51-6c2f0d9f0e11'): Request => ({ id, origin: 'a', target: 'b', body, body_hash: 'h'.repeat(64), delivery_state: 'queued', outcome: 'pending', reason: null, result: null, late_result: null, turn: null, candidate: null, created_at: 0 })

describe('claude 2.1.305 readiness (real M0 screens)', () => {
  it('recognizes idle at startup and after a finished turn', () => {
    expect(claudeLayoutReadiness(real('startupIdle'), real('startupIdle'))).toMatchObject({ ready: true, reasons: [] })
    expect(claudeReadiness(real('doneIdle'), V)).toMatchObject({ ready: true, reasons: [] })
  })
  it('accepts the ASCII ">" prompt glyph Claude Code draws without Unicode (D65)', () => {
    const screen = real('startupIdle')
    const row = screen.lines.findIndex(line => line.startsWith('❯'))
    expect(row).toBeGreaterThan(0)
    screen.lines[row] = '>' + screen.lines[row].slice(1)
    expect(claudeLayoutReadiness(screen)).toMatchObject({ ready: true, reasons: [] })
    const typed = structuredClone(screen)
    typed.lines[row] = '> hello'
    typed.cursor = { x: 7, y: row }
    expect(claudeLayoutReadiness(typed).reasons).toEqual(['input-not-empty'])
  })
  it('never treats the empty box of a running turn as ready', () => {
    expect(claudeReadiness(real('busyEmptyBox'), V)).toMatchObject({ ready: false, reasons: ['busy-spinner'] })
  })
  it('is not ready with a pending paste, an unknown version or an exited process', () => {
    expect(claudeReadiness(real('literalPastePending'), V).reasons).toContain('input-not-empty')
    expect(claudeReadiness(real('doneIdle'), '2.1.306')).toMatchObject({ ready: true, reasons: [] })
    expect(claudeReadiness(real('doneIdle'), null).ready).toBe(true)
    expect(claudeReadiness({ ...real('doneIdle'), exited: true }, V).reasons).toEqual(['exited'])
  })
})

describe('claude readiness blockers', () => {
  it('recognizes the ledger 11:00 screen with done before recap, but rejects a spinner anywhere', () => {
    const lines = ['✻ Cooked for 5s · done 10:46', '※ recap: …', RULE, '❯ ', RULE, '[Opus 5.5] | project | Used Context: 5%', '⏵⏵ auto mode on']
    const screen: ClaudeScreen = { lines, cursor: { x: 2, y: 3 }, exited: false }
    expect(claudeLayoutReadiness(screen).ready).toBe(true)
    lines.unshift('✶ Thinking…'); screen.cursor.y++
    expect(claudeLayoutReadiness(screen).reasons).toContain('busy-spinner')
    // D61: idle is no longer read from the layout (no done marker needed): the settled screen decides it.
    lines[0] = 'unrecognized status'; lines[1] = 'unrecognized status'
    expect(claudeLayoutReadiness(screen).ready).toBe(true)
  })
  const idle = real('doneIdle')
  const cases: [string, ClaudeScreen, string][] = [
    ['partial human input', withInput(idle, ['❯ revisar o diff'], { x: 17 }), 'input-not-empty'],
    ['slash command menu', withInput(idle, ['❯ /mo'], { x: 5 }), 'slash-command'],
    ['multiline input', withInput(idle, ['❯ linha um', '  linha dois'], { x: 12 }), 'multiline-input(2)'],
    ['cursor outside the input', { ...idle, cursor: { x: 2, y: 0 } }, 'cursor-not-in-input'],
    ['cursor after an empty prompt', { ...idle, cursor: { x: 5, y: idle.cursor.y } }, 'cursor-not-at-start'],
    ['placeholder with a moved cursor', { ...real('startupIdle'), cursor: { x: 9, y: real('startupIdle').cursor.y } }, 'input-not-empty'],
    ['hooks running', { ...idle, lines: idle.lines.map(line => line.startsWith('✻') ? '✻ running stop hooks…' : line) }, 'busy-spinner'],
    ['esc to interrupt', { ...idle, lines: idle.lines.map((line, i) => i === 0 ? '  (esc to interrupt)' : line) }, 'busy'],
  ]
  for (const [label, screen, reason] of cases) it(label, () => {
    const verdict = claudeReadiness(screen, V)
    expect(verdict.ready).toBe(false)
    expect(verdict.reasons).toContain(reason)
  })
  it('blocks the permission dialog with "1. Yes" preselected by several independent signals', () => {
    const lines = [...Array(26).fill(''), ' Create file', ' notes.txt', ' Do you want to create notes.txt?', ' ❯ 1. Yes', '   2. Yes, allow all edits during this session', '   3. No, and tell Claude what to do differently', '', ' Esc to cancel']
    const verdict = claudeReadiness({ lines, cursor: { x: 0, y: 29 }, exited: false }, V)
    expect(verdict.ready).toBe(false)
    expect(verdict.reasons).toEqual(expect.arrayContaining(['permission', 'numbered-choice', 'picker', 'no-input-box']))
  })
  it('blocks the folder trust dialog with "No, exit" preselected', () => {
    const lines = [...Array(28).fill(''), ' Do you trust the files in this folder?', ' Quick safety check', ' ❯ 1. Yes, I trust this folder', '   2. No, exit', '', ' Enter to confirm · Esc to cancel']
    expect(claudeReadiness({ lines, cursor: { x: 0, y: 30 }, exited: false }, V).reasons).toEqual(expect.arrayContaining(['trust-dialog', 'numbered-choice', 'picker', 'no-input-box']))
  })
})

describe('claude paste confirmation before Enter', () => {
  const envelope = renderEnvelope(request('Revise o diff e responda com ação 🙂'))
  const idle = real('doneIdle')
  it('accepts exactly our literal paste with the cursor on its last line', () => {
    const box = literal(envelope)
    expect(claudePasteLanded(withInput(idle, box, { x: 10 }), envelope, V)).toMatchObject({ ok: true, mode: 'literal' })
  })
  it('reads the real literal rendering (NBSP, wrap, indent, cursor) of an M0 paste', () => {
    const screen = real('literalPastePending')
    const text = screen.lines.slice(25, 33).join('\n').replace(/^❯\s?/, '')
    expect(claudePasteLanded(screen, text, V)).toMatchObject({ ok: true, mode: 'literal' })
    expect(claudePasteLanded(screen, text.replace('cef9ab3a', 'cef9ab3b'), V).ok).toBe(false)
  })
  it('accepts the collapsed form only with the right line count and cursor', () => {
    // The envelope adds no LF; only newlines in the body count as extra lines.
    const multiline = renderEnvelope(request('Revise o diff\ne responda com ação 🙂'))
    const collapsed = withInput(idle, ['❯ [Pasted text #1 +1 lines]'], { x: 29 })
    expect(claudePasteLanded(collapsed, multiline, V)).toMatchObject({ ok: true, mode: 'collapsed' })
    expect(claudePasteLanded(withInput(idle, ['❯ [Pasted text #1 +3 lines]'], { x: 29 }), multiline, V).ok).toBe(false)
    expect(claudePasteLanded({ ...collapsed, cursor: { x: 29, y: collapsed.cursor.y - 1 } }, multiline, V).ok).toBe(false)
    expect(claudePasteLanded(collapsed, envelope, V).ok).toBe(false)
  })
  it('rejects a tampered body, extra human text, another body or a cursor elsewhere', () => {
    expect(claudePasteLanded(withInput(idle, literal(envelope.replace('ação', 'acao')), { x: 10 }), envelope, V).ok).toBe(false)
    expect(claudePasteLanded(withInput(idle, literal(envelope + ' e mais isto'), { x: 10 }), envelope, V).ok).toBe(false)
    expect(claudePasteLanded(withInput(idle, literal(renderEnvelope(request('Revise outro diff e responda com ação 🙂', 'ffffffff-1c1d-4f7e-9a51-6c2f0d9f0e11'))), { x: 10 }), envelope, V).ok).toBe(false)
    // With plain prompts, ids are database metadata: identical bodies render identically.
    expect(renderEnvelope(request('Revise o diff e responda com ação 🙂', 'ffffffff-1c1d-4f7e-9a51-6c2f0d9f0e11'))).toBe(envelope)
    const box = literal(envelope)
    const elsewhere = withInput(idle, box, { x: 10 })
    expect(claudePasteLanded({ ...elsewhere, cursor: { x: 10, y: elsewhere.cursor.y - 1 } }, envelope, V).ok).toBe(false)
  })
  it('rejects a paste when the turn is running or a dialog appeared', () => {
    const busy = real('busyEmptyBox')
    expect(claudePasteLanded(withInput(busy, literal(envelope), { x: 10 }), envelope, V)).toMatchObject({ ok: false, reason: 'busy-spinner' })
    expect(claudePasteLanded(real('literalPastePending'), envelope, V).ok).toBe(false)
    expect(claudePasteLanded(withInput(idle, literal(envelope), { x: 10 }), envelope, '9.9.9').ok).toBe(true)
  })
})

describe('claude 2.1.306 effort indicator (real T3 screen, progress/m1/evidence/t3-claude-2.1.306.json)', () => {
  const RULE90 = '─'.repeat(90), EFFORT = ' '.repeat(70) + '◐ medium · /effort  '
  const screen = (status: string): ClaudeScreen => {
    const lines = ['● The 6-second sleep finished.', status, EFFORT, RULE90, '❯ ', RULE90, '  [Opus 5.5] | stcore-t3 | Used Context: 5%', '  ⏸ manual mode on']
    const padded = [...Array(24 - lines.length).fill(''), ...lines]
    return { lines: padded, cursor: { x: 2, y: padded.indexOf('❯ ') }, exited: false }
  }
  it('looks past the indicator to the finished-turn line', () => {
    expect(claudeReadiness(screen('✻ Brewed for 25s · done 3:33 PM'), V)).toMatchObject({ ready: true, reasons: [] })
  })
  it('rejects a spinner behind the indicator, but accepts an empty composer without a done marker', () => {
    expect(claudeReadiness(screen('· Brewing… (12s · esc to interrupt)'), V).ready).toBe(false)
    expect(claudeReadiness(screen('✶ Spelunking… (3s)'), V).reasons).toContain('busy-spinner')
    expect(claudeReadiness(screen(''), V).ready).toBe(true)
  })
})

describe('claude 2.1.306 screens under the current rules (src/main/fixtures/claude-2.1.306.json)', () => {
  const screens = fixtures306 as unknown as Record<string, ClaudeScreen>
  it('recognizes idle at startup and after a finished turn behind the effort indicator', () => {
    expect(claudeLayoutReadiness(screens.startupIdle, screens.startupIdle)).toMatchObject({ ready: true })
    expect(claudeReadiness(screens.doneIdle, V)).toMatchObject({ ready: true })
  })
  it('blocks the running turn, dialogs, pickers and a pending paste', () => {
    expect(claudeReadiness(screens.busyEmptyBox, V).reasons).toContain('busy-spinner')
    expect(claudeReadiness(screens.permissionDialog, V).reasons).toEqual(expect.arrayContaining(['permission', 'numbered-choice']))
    expect(claudeReadiness(screens.askUserQuestion, V).reasons).toEqual(expect.arrayContaining(['numbered-choice', 'picker']))
    expect(claudeReadiness(screens.trustDialog, V).reasons).toEqual(expect.arrayContaining(['trust-dialog', 'no-input-box']))
    expect(claudeReadiness(screens.multilinePastePending, V).ready).toBe(false)
  })
  it('confirms only its own literal paste', () => {
    expect(claudePasteLanded(screens.multilinePastePending, 'linha um\nlinha dois', V).ok).toBe(true)
    expect(claudePasteLanded(screens.multilinePastePending, 'linha um\nlinha três', V).ok).toBe(false)
  })
})
