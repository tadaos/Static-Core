import { describe, expect, it } from 'vitest'
import { snapViewport, wholePosition } from './snap'

describe('snapViewport', () => {
  it('puts a fractional translation on whole pixels and keeps the zoom', () => {
    expect(snapViewport({ x: 120.4, y: -33.6, zoom: 0.8 }, 1)).toEqual({ x: 120, y: -34, zoom: 0.8 })
  })
  it('uses the device-pixel grid of a scaled display', () => {
    expect(snapViewport({ x: 10.3, y: 10.6, zoom: 1 }, 1.25)).toEqual({ x: 10.4, y: 10.4, zoom: 1 })
    expect(snapViewport({ x: 10.4, y: 10.4, zoom: 1 }, 1.25)).toBeNull()
  })
  it('answers null when nothing has to move (no second move is asked)', () => {
    expect(snapViewport({ x: 120, y: -34, zoom: 1.5 }, 1)).toBeNull()
    expect(snapViewport({ x: 0.5, y: 0, zoom: 1 }, 2)).toBeNull()
  })
  it('treats a bad ratio as 1', () => {
    expect(snapViewport({ x: 1.2, y: 0, zoom: 1 }, Number.NaN)).toEqual({ x: 1, y: 0, zoom: 1 })
  })
})

describe('wholePosition', () => {
  it('rounds a card position', () => {
    expect(wholePosition({ x: 10.49, y: -3.5 })).toEqual({ x: 10, y: -3 })
  })
})
