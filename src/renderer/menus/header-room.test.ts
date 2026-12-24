import { describe, expect, it } from 'vitest'
import { hasRoom } from './header-room'

describe('hasRoom', () => {
  it('counts every part, its gap and the actions', () => {
    expect(hasRoom(300, 8, [13, 96, 20, 24, 24], 83)).toBe(true)
    expect(hasRoom(299, 8, [13, 96, 20, 24, 24], 83)).toBe(false)
  })
})
