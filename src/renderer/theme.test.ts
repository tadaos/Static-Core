import { describe, expect, it, vi } from 'vitest'
import { PRESETS, contrast, parseTheme, pushTheme } from './theme'

describe('theme contrast', () => {
  it('passes for the presets and flags a light background', () => {
    for (const theme of PRESETS) { const ratios = contrast(theme); expect(ratios.text).toBeGreaterThanOrEqual(4.5); expect(ratios.accent).toBeGreaterThanOrEqual(3) }
    const light = contrast({ accent: '#e6d94c', accent2: '#4fd1c5', bg: '#ffffff' })
    expect(light.text).toBeLessThan(4.5); expect(light.accent).toBeLessThan(3)
    expect(contrast({ accent: '#ffffff', accent2: '#ffffff', bg: '#000000' }).accent).toBeCloseTo(21, 5)
  })
})
describe('component theme push', () => {
  it('sends the last of quick changes once, without the name, and only logs a failure', async () => {
    vi.useFakeTimers()
    const send = vi.fn(async () => { throw new Error('ipc down') })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    pushTheme({ ...PRESETS[1], r: 2 }, send); pushTheme({ ...PRESETS[1], r: 5 }, send)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({ accent: '#3ddc84', accent2: '#8affc1', bg: '#060b08', r: 5, scan: 0.06 })
    expect(error).toHaveBeenCalled()
    error.mockRestore(); vi.useRealTimers()
  })
})

describe('theme', () => {
  it('keeps a valid stored theme', () => {
    expect(parseTheme(PRESETS[2])).toEqual(PRESETS[2])
  })
  it('falls back to Sinal for bad colors and clamps radius and scanlines', () => {
    expect(parseTheme({ name: 'x', accent: 'red', accent2: '#00ff00', bg: 'url(x)', r: 40, scan: -1 })).toEqual({ name: 'x', accent: '#e6d94c', accent2: '#00ff00', bg: '#090c10', r: 12, scan: 0 })
    expect(parseTheme(null)).toEqual(PRESETS[0])
  })
})
