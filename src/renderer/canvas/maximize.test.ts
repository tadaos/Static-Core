import { describe, expect, it } from 'vitest'
import { MAXIMIZED_BAND, MAXIMIZED_MARGIN, ignoresDoubleClick, maximizedRect } from './maximize'

describe('maximizedRect', () => {
  it('centers ~90% × ~88% below the toolbar band', () => {
    const rect = maximizedRect({ x: 0, y: 0, width: 1000, height: 800 })
    expect(rect.width).toBe(900)
    expect(rect.x).toBe(50)
    expect(rect.y).toBeGreaterThanOrEqual(MAXIMIZED_BAND)
    expect(rect.y + rect.height).toBeLessThanOrEqual(800 - MAXIMIZED_MARGIN)
  })
  it('keeps the margins and the band when 88% would not fit', () => {
    const rect = maximizedRect({ x: 0, y: 0, width: 1000, height: 300 })
    expect(rect.height).toBe(300 - MAXIMIZED_BAND - MAXIMIZED_MARGIN)
    expect(rect.y).toBe(MAXIMIZED_BAND)
  })
  it('grows to the minimum when the area allows, never past it', () => {
    expect(maximizedRect({ x: 0, y: 0, width: 300, height: 300 }, [260, 200]).width).toBe(268)
    expect(maximizedRect({ x: 0, y: 0, width: 300, height: 400 }, [200, 330]).height).toBe(336)
    expect(maximizedRect({ x: 0, y: 0, width: 300, height: 400 }, [200, 300]).height).toBe(336)
  })
  it('never goes negative', () => {
    expect(maximizedRect({ x: 0, y: 0, width: 0, height: 0 })).toEqual({ x: 0, y: MAXIMIZED_BAND, width: 0, height: 0 })
  })
})

describe('ignoresDoubleClick', () => {
  const at = (match: boolean) => ({ closest: (selector: string) => (match && selector.includes('button') ? {} : null) }) as unknown as EventTarget
  it('ignores the header controls', () => { expect(ignoresDoubleClick(at(true))).toBe(true) })
  it('takes the rest of the header', () => { expect(ignoresDoubleClick(at(false))).toBe(false) })
  it('takes a target without closest (text node) as header', () => { expect(ignoresDoubleClick({} as EventTarget)).toBe(false); expect(ignoresDoubleClick(null)).toBe(false) })
})
