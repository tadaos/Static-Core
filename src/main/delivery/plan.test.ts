import { describe, expect, it } from 'vitest'
import { PLAN_CHUNK, PLAN_CHUNK_DELAY_MS, planDelivery, tailBeforeCursor } from './plan'

// D62 (progress/v5/maestri-referencia-2026-10-29.md §3.2).
describe('planDelivery', () => {
  it('writes the whole text once between the paste markers with bracketed paste on, never an Enter', () => {
    const text = 'Aqui é o Opus. Tarefa 3:\nliste os arquivos.'
    expect(planDelivery({ text, bracketed: true, agentBinary: 'claude' })).toEqual({ writes: [{ data: '\x1b[200~' + text + '\x1b[201~', delayMs: 0 }] })
  })
  it('writes 1 KB pieces 30 ms apart without it, split by code point', () => {
    const text = 'ação 🙂 '.repeat(400)
    const { writes } = planDelivery({ text, bracketed: false })
    expect(writes.map(write => write.data).join('')).toBe(text)
    expect(writes.length).toBe(Math.ceil(Array.from(text).length / PLAN_CHUNK))
    expect(writes.map(write => write.delayMs)).toEqual(writes.map((_, i) => i ? PLAN_CHUNK_DELAY_MS : 0))
    for (const write of writes) expect(Array.from(write.data).length).toBeLessThanOrEqual(PLAN_CHUNK)
    expect(writes.some(write => write.data.includes('\r'))).toBe(false)
  })
  it('5.62: a text ending in a line break left the cursor on an empty row, so the dispatcher plans it without one', () => {
    const text = 'Tarefa 4: rode os testes.\n'
    // The cursor's row after the break holds nothing of the text: never confirmed, paste_not_shown.
    expect(tailBeforeCursor('', text)).toBe(false)
    const trimmed = text.replace(/[\r\n]+$/, '')
    expect(planDelivery({ text: trimmed, bracketed: true }).writes[0].data).toBe('\x1b[200~Tarefa 4: rode os testes.\x1b[201~')
    expect(tailBeforeCursor('❯ Tarefa 4: rode os testes.', trimmed)).toBe(true)
  })
})

describe('tailBeforeCursor', () => {
  const text = 'Aqui é o GPT-Sol. Tarefa 9: confira o prazo das metas.\nNão editei arquivos e respondo com o resumo ao final.'
  it('finds the last 40 characters before the cursor, wrapped and indented as a TUI draws them', () => {
    expect(tailBeforeCursor('❯ ' + text.replace('\n', ' '), text)).toBe(true)
    expect(tailBeforeCursor('  Não editei arquivos e respondo com o resumo ao final.', text)).toBe(true)
    // A composer drawn row by row: the cursor's row holds only the text's last characters.
    expect(tailBeforeCursor('  ao final.', text)).toBe(true)
    expect(tailBeforeCursor('  final.', 'curto e final.')).toBe(true)
  })
  it('tells the empty composer, a placeholder, a changed end and the text\'s start from its end', () => {
    for (const before of ['❯ ', '› ', '› Ask Codex to do anything', '❯ Try "write a test"', '  Não editei arquivos e respondo com o resumo ao fina1.', '❯ Aqui é o GPT-Sol. Tarefa 9: confira o prazo das metas.', ''])
      expect(tailBeforeCursor(before, text)).toBe(false)
  })
  it('accepts the marker a TUI shows for a long paste, and the end without the symbols it dropped (D46)', () => {
    expect(tailBeforeCursor('❯ [Pasted text #2 +1 lines]', text)).toBe(true)
    expect(tailBeforeCursor('› [Pasted Content 1800 chars]', text)).toBe(true)
    expect(tailBeforeCursor('  reload() usa token incremental  aspas', 'reload() usa token incremental — “aspas”')).toBe(true)
    expect(tailBeforeCursor('  reload() usa token incremental  aspaz', 'reload() usa token incremental — “aspas”')).toBe(false)
  })
})
