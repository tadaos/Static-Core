import { describe, expect, it } from 'vitest'
import { normalizeTitle } from './card-title'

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
  it('accepts a repeated name with a warning, since the dispatcher refuses it as ambiguous', () => {
    const result = normalizeTitle('codex', ['claude', 'codex'])
    expect(result).toMatchObject({ title: 'codex' })
    expect('warning' in result && result.warning).toMatch(/vão falhar/)
  })
})
