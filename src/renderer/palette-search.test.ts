import { describe, expect, it } from 'vitest'
import { matches, rank, type Command } from './palette-search'

const command = (label: string): Command => ({ id: label, group: 'g', label, run() {} })
describe('command palette search', () => {
  it('ignores accents and case, by substring or subsequence', () => {
    expect(matches('Ações rápidas', 'acoes')).toBe(true)
    expect(matches('Ajustar zoom', 'ZOOM')).toBe(true)
    expect(matches('Ajustar zoom', 'ajz')).toBe(true)
    expect(matches('Ajustar zoom', 'zj')).toBe(false)
    expect(matches('Nota', '')).toBe(true)
  })
  it('puts substring matches before subsequence ones', () => {
    expect(rank([command('Tela de erro mista'), command('Novo term')], 'term').map(c => c.label)).toEqual(['Novo term', 'Tela de erro mista'])
  })
})
