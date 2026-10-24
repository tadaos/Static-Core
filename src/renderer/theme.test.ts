import { describe, expect, it } from 'vitest'
import { PRESETS, parseTheme } from './theme'

describe('theme', () => {
  it('keeps a valid stored theme', () => {
    expect(parseTheme(PRESETS[2])).toEqual(PRESETS[2])
  })
  it('falls back to Sinal for bad colors and clamps radius and scanlines', () => {
    expect(parseTheme({ name: 'x', accent: 'red', accent2: '#00ff00', bg: 'url(x)', r: 40, scan: -1 })).toEqual({ name: 'x', accent: '#e6d94c', accent2: '#00ff00', bg: '#090c10', r: 12, scan: 0 })
    expect(parseTheme(null)).toEqual(PRESETS[0])
  })
})
