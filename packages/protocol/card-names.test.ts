import { describe, expect, it } from 'vitest'
import { cleanName, dedupeTitles, nameError, nameKey, uniqueName } from './card-names'

describe('card names', () => {
  it('compares by NFC, collapsed spaces and case', () => {
    expect(nameKey('  Claúde   X ')).toBe(nameKey('claúde x'))
    expect(cleanName('a\n\tb   c ')).toBe('a b c')
  })
  it('validates', () => {
    expect(nameError('')).toBeTruthy()
    expect(nameError('x'.repeat(81))).toBeTruthy()
    expect(nameError('😀'.repeat(80))).toBeUndefined()
    expect(nameError('123e4567-e89b-12d3-a456-426614174000')).toBeTruthy()
  })
  it('keeps a free base, numbers from #2 with the smallest free N', () => {
    expect(uniqueName('Claude', [])).toBe('Claude')
    expect(uniqueName('Claude', ['claude'])).toBe('Claude #2')
    expect(uniqueName('Claude', ['Claude', 'Claude #2', 'Claude #4'])).toBe('Claude #3')
  })
  it('strips a final #N (N>=2) only when numbering', () => {
    expect(uniqueName('Claude #2', ['Claude', 'Claude #2'])).toBe('Claude #3')
    expect(uniqueName('Claude #2', ['Claude'])).toBe('Claude #2')
    expect(uniqueName('Sala #1', ['Sala #1'])).toBe('Sala #1 #2')
    expect(uniqueName('X #02', ['X #02'])).toBe('X #02 #2')
    expect(uniqueName('#2', ['#2'])).toBe('#2 #2')
  })
  it('cuts to 80 code points by the real suffix length, without splitting surrogates', () => {
    const long = 'a'.repeat(80)
    expect(uniqueName(long, [long])).toBe(`${'a'.repeat(77)} #2`)
    const emoji = '😀'.repeat(80), named = uniqueName(emoji, [emoji])
    expect([...named].length).toBe(80)
    expect(named).toBe(`${'😀'.repeat(77)} #2`)
    const taken = [long, `${'a'.repeat(77)} #2`]
    expect(uniqueName(long, taken)).toBe(`${'a'.repeat(77)} #3`)
    const many = [long, ...Array.from({ length: 8 }, (_, i) => `${'a'.repeat(77)} #${i + 2}`)]
    expect(uniqueName(long, many)).toBe(`${'a'.repeat(76)} #10`)
  })
  it('dedupes reserving every existing name first', () => {
    expect(dedupeTitles([{ type: 'note', title: 'A' }, { type: 'note', title: 'A' }, { type: 'note', title: 'A #2' }])).toEqual(['A', 'A #3', 'A #2'])
    expect(dedupeTitles([{ type: 'note', title: '' }, { type: 'note', title: undefined }, { type: 'portal', title: 'x' }, { type: 'terminal', title: 'X' }])).toEqual(['Nota', 'Nota #2', 'x', 'X #2'])
    const once = dedupeTitles([{ type: 'note', title: 'B' }, { type: 'note', title: 'b' }])
    expect(dedupeTitles(once.map(title => ({ type: 'note', title })))).toEqual(once)
  })
})
