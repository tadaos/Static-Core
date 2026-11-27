import { describe, expect, it } from 'vitest'
import { findMatches, fold } from './search'
import { CSS_UNITS, fitScale, fitWidth, pageAt, stack, stepZoom, visibleRange } from './layout'
import { decodeText, splitLines } from './text-decode'
import { lineRange } from './txt-view'

describe('search', () => {
  it('ignores case and accents and keeps the original offsets', () => {
    const [match] = findMatches(['Uma AÇÃO de cobrança'], 'acao')
    expect(match).toMatchObject({ unit: 0, start: 4, end: 8, hit: 'AÇÃO', before: 'Uma ', after: ' de cobrança' })
  })
  it('maps offsets through accents and surrogate pairs', () => {
    const { folded, origin } = fold('ã𝐀x')
    expect(folded).toBe('a𝐀x')
    expect(origin[folded.indexOf('x')]).toBe(3)
    expect(findMatches(['ã𝐀x'], 'X')[0]).toMatchObject({ start: 3, end: 4, hit: 'x' })
  })
  it('finds every hit in order across units and stops at the limit', () => {
    expect(findMatches(['ab ab', '', 'xab'], 'ab').map(m => [m.unit, m.start])).toEqual([[0, 0], [0, 3], [2, 1]])
    expect(findMatches(['aaaa'], 'a', 3)).toHaveLength(3)
  })
  it('a blank query finds nothing', () => { expect(findMatches(['abc'], '   ')).toEqual([]) })
  it('quotes context in one line', () => {
    expect(findMatches(['linha um\n\ndois alvo três'], 'alvo')[0].before).toBe('linha um dois ')
  })
})

describe('layout', () => {
  const sizes = [{ width: 600, height: 800 }, { width: 600, height: 400 }, { width: 800, height: 800 }]
  it('stacks pages with gaps at the scale', () => {
    expect(stack(sizes, 0.5, 10)).toEqual({ tops: [10, 420, 630], total: 1040 })
  })
  it('finds the page under a scroll position and the range to draw', () => {
    const { tops } = stack(sizes, 1, 10), heights = sizes.map(s => s.height)
    expect(pageAt(tops, heights, 0)).toBe(0)
    expect(pageAt(tops, heights, 815)).toBe(1)
    expect(pageAt(tops, heights, 99999)).toBe(2)
    expect(visibleRange(tops, heights, 815, 100, 0)).toEqual([1, 1])
    expect(visibleRange(tops, heights, 815, 100, 1)).toEqual([0, 2])
    expect(visibleRange([], [], 0, 100)).toEqual([0, -1])
  })
  it('steps zoom from between steps and clamps', () => {
    expect(stepZoom(1, 1)).toBe(1.1)
    expect(stepZoom(1.03, -1)).toBe(1)
    expect(stepZoom(4, 1)).toBe(5)
    expect(stepZoom(5, 1)).toBe(5)
    expect(stepZoom(0.25, -1)).toBe(0.25)
  })
  it('fits the widest page to the width', () => { expect(fitWidth(sizes, 824, 12)).toBe(1) })
  it('fits PDF points in CSS pixels and never overflows the width', () => {
    const a4 = [{ width: 595.28, height: 841.89 }]
    const scale = fitScale(a4, 460)
    expect(scale).toBeCloseTo((460 - 24) / (595.28 * CSS_UNITS), 2)
    expect(Math.floor(595.28 * CSS_UNITS * scale) + 24).toBeLessThanOrEqual(460)
    expect(fitScale(a4, 10)).toBe(0.25)
  })
})

describe('txt lines', () => {
  it('draws only the lines near the viewport', () => {
    expect(lineRange(0, 100, 20, 1000, 2)).toEqual([0, 7])
    expect(lineRange(1000, 100, 20, 1000, 2)).toEqual([48, 57])
    expect(lineRange(19990, 100, 20, 1000, 2)).toEqual([997, 999])
    expect(lineRange(0, 100, 20, 0)).toEqual([0, -1])
  })
})

describe('text decoding', () => {
  it('reads UTF-8 with and without BOM, UTF-16 by BOM and falls back to Windows-1252', () => {
    expect(decodeText(new TextEncoder().encode('Ação\nfim'))).toEqual({ lines: ['Ação', 'fim'], encoding: 'utf-8' })
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])).lines).toEqual(['a'])
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00, 0x62, 0x00]))).toEqual({ lines: ['a', 'b'], encoding: 'utf-16le' })
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x61]))).toEqual({ lines: ['a'], encoding: 'utf-16be' })
    expect(decodeText(new Uint8Array([0x41, 0xe7, 0xe3, 0x6f]))).toEqual({ lines: ['Ação'], encoding: 'windows-1252' })
  })
  it('splits CRLF, LF and CR without a phantom last line', () => {
    expect(splitLines('a\r\nb\nc\rd\n')).toEqual(['a', 'b', 'c', 'd'])
    expect(splitLines('')).toEqual([''])
    expect(splitLines('\n')).toEqual([''])
  })
})
