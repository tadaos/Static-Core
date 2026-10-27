import { describe, expect, it } from 'vitest'
import { harvestCodexResume } from './harvest'

describe('harvestCodexResume (D32)', () => {
  const id = '01a17f3b-1912-7ac3-8b34-f5eff892ce8f', old = '01a16709-4fa3-7751-984e-edab6d59cae6'
  const pad = (row: string) => row + ' '.repeat(Math.max(0, 76 - row.length))
  it('reads the id Codex prints on exit, after the line that launched it', () => {
    expect(harvestCodexResume(['PS C:\\p> codex -m gpt-6.1-sol', 'Token usage: total=1', 'To continue this session, run: codex resume ' + id, 'PS C:\\p> '].map(pad))).toBe(id)
    expect(harvestCodexResume(['To continue this session, run:', '  codex resume ' + id.toUpperCase()])).toBe(id)
  })
  it('joins an id wrapped at the terminal width', () => {
    const text = 'To continue this session, run: codex resume ' + id
    expect(harvestCodexResume(['PS C:\\p> codex', text.slice(0, 60), text.slice(60)])).toBe(id)
  })
  it('never takes an id an earlier session left on screen', () => {
    expect(harvestCodexResume(['To continue this session, run: codex resume ' + old, 'PS C:\\p> codex', '', 'PS C:\\p> '])).toBeNull()
    expect(harvestCodexResume(['To continue this session, run: codex resume ' + old, 'PS C:\\p> codex resume ' + old, 'To continue this session, run: codex resume ' + id])).toBe(id)
    expect(harvestCodexResume(['PS C:\\p> codex', 'codex resume not-an-id'])).toBeNull()
  })
})
