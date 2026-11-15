import { expect, it } from 'vitest'
import { onScreen } from './on-screen'

it('a card is on screen only when the host shows it, it intersects the canvas and the window is visible', () => {
  expect(onScreen(true, true, true)).toBe(true)
  for (const [enabled, intersecting, page] of [[false, true, true], [true, false, true], [true, true, false]] as const) expect(onScreen(enabled, intersecting, page)).toBe(false)
})
