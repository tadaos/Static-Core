import { describe, expect, it } from 'vitest'
import { pastePrefix, pasteProof } from './paste-text'

describe('paste proof (5.35: symbols a TUI drops)', () => {
  const envelope = 'This is Claude. Passo 3: o Portal muda de generation a cada navigate (2→3), e um read com a generation antiga falha. Também você corrigiria?'
  it('still proves a paste whose arrow the TUI dropped, keeping letters and accents strict', () => {
    expect(pasteProof([envelope], envelope)).toBe('full-text')
    expect(pasteProof([envelope.replace('→', '')], envelope)).toBe('symbols-dropped')
    // A changed letter, a missing accent or an altered space is another text; a symbol-free envelope stays strict.
    expect(pasteProof([envelope.replace('→', '').replace('Também', 'Tambem')], envelope)).toBeNull()
    expect(pasteProof([envelope.replace('→', '').replace('Passo', 'Paso')], envelope)).toBeNull()
    expect(pasteProof([envelope.replace('→', '').replace('. Também', '.  Também')], envelope)).toBeNull()
    expect(pasteProof([envelope.replace('→', '').slice(0, -1)], envelope)).toBeNull()
    expect(pasteProof(['a b'], 'a  b')).toBeNull()
    expect(pasteProof([''], '→')).toBeNull()
  })
  it('ignores the padding a full-screen TUI paints after the text (live test 2026-10-27, Codex 0.164)', () => {
    const short = 'Quanto é 17*23? Responda só o número → sem explicação.', pad = (row: string) => row + ' '.repeat(74 - row.length)
    expect(pasteProof([pad('Quanto é 17*23? Responda só o número.')], 'Quanto é 17*23? Responda só o número.')).toBe('full-text')
    expect(pasteProof([pad(short.replace('→', ''))], short)).toBe('symbols-dropped')
    expect(pasteProof([pad(envelope.slice(0, 70)), pad(envelope.slice(70))], envelope)).toBe('full-text')
    expect(pasteProof([pad('Quanto é 17*23?')], 'Quanto é 17*23? Responda só o número.')).toBeNull()
    // A short envelope whose symbol was dropped is a whole prefix of itself.
    expect(pastePrefix([pad(short.replace('→', ''))], short)).toBe(true)
    expect(pastePrefix([pad('Quanto é 17*23?')], short)).toBe(false)
  })
  it('accepts the end of a long paste whose first rows scrolled out of the composer (live test 2026-10-28)', () => {
    const long = 'Rodada 3. Argumento do Codex: ' + 'Sua única linha causal demonstra sucessão, não identidade. '.repeat(6) + 'Responda em até 100 palavras, em português.'
    const rows = [long.slice(-150, -75), long.slice(-75)]
    expect(pastePrefix(rows, long)).toBe(true)
    expect(pastePrefix([long.slice(-150, -76), long.slice(-75)], long)).toBe(false)
    expect(pastePrefix(['em português.'], long)).toBe(false)
  })
  it('also proves a paste whose dash Codex dropped, never one with a changed letter (D46)', () => {
    const sent = 'Aqui é o Sonnet. Tarefa 5 corrigida. Arquivo: public/views/lancamentos.js — reload() usa token incremental; “aspas” e reticências…'
    const shown = 'Aqui é o Sonnet. Tarefa 5 corrigida. Arquivo: public/views/lancamentos.js  reload() usa token incremental; aspas e reticências'
    expect(pasteProof([shown], sent)).toBe('symbols-dropped')
    expect(pasteProof([shown.replace('reticências', 'reticencias')], sent)).toBeNull()
    expect(pasteProof([shown.replace('5', '6')], sent)).toBeNull()
    expect(pasteProof([shown.replace('reload()', 'reload')], sent)).toBeNull()
  })
  it('accepts a prefix without the dropped symbol', () => {
    const visible = envelope.replace('→', '').slice(0, 90)
    expect(pastePrefix([visible], envelope)).toBe(true)
    expect(pastePrefix([visible.replace('Passo', 'Paso')], envelope)).toBe(false)
  })
})
