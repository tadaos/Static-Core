import { describe, expect, it } from 'vitest'
import { normalizeTitle, renamedData } from './card-title'

describe('card title', () => {
  it('keeps one trimmed line', () => {
    expect(normalizeTitle('  Revisor\tde  PR\r\n', [])).toEqual({ title: 'Revisor de PR' })
    expect(normalizeTitle('ação 🙂', [])).toEqual({ title: 'ação 🙂' })
  })
  it('refuses empty, too long and id-shaped names', () => {
    expect(normalizeTitle(' \n ', [])).toHaveProperty('error')
    expect(normalizeTitle('x'.repeat(81), [])).toHaveProperty('error')
    expect(normalizeTitle('7D1C5A52-3F0E-4A8E-9A0C-2B3C4D5E6F70', [])).toHaveProperty('error')
  })
  it('pins the program of a legacy terminal card before renaming it, and only then', () => {
    const sessionId = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
    expect(renamedData('terminal', { title: 'pwsh', sessionId }, 'Servidor')).toEqual({ title: 'Servidor', program: 'pwsh', sessionId })
    // Renamed again (or saved and reloaded): the pinned program survives a name that looks like another program.
    const reloaded = JSON.parse(JSON.stringify(renamedData('terminal', { title: 'claude' }, 'Revisor')))
    expect(renamedData('terminal', reloaded, 'pwsh')).toEqual({ title: 'pwsh', program: 'claude' })
    expect(renamedData('terminal', { title: 'Algo' }, 'X')).toEqual({ title: 'X' })
    expect(renamedData('note', { title: 'pwsh' }, 'Nota')).toEqual({ title: 'Nota' })
  })
  it('accepts a repeated name with a warning, since the dispatcher refuses it as ambiguous', () => {
    const result = normalizeTitle('codex', ['claude', 'codex'])
    expect(result).toMatchObject({ title: 'codex' })
    expect('warning' in result && result.warning).toMatch(/vão falhar/)
  })
})
