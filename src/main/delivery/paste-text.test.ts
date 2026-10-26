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
  it('accepts a prefix without the dropped symbol', () => {
    const visible = envelope.replace('→', '').slice(0, 90)
    expect(pastePrefix([visible], envelope)).toBe(true)
    expect(pastePrefix([visible.replace('Passo', 'Paso')], envelope)).toBe(false)
  })
})
