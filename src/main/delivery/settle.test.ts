import { expect, it } from 'vitest'
import { AGENT_SETTLE, SHELL_SETTLE, SettleTracker, settled, visibleHash } from './settle'

// D61: the Maestri's idle rule (progress/v5/maestri-referencia-2026-10-29.md §3.4).
it('hashes the visible rows, skipping the 3 top ones on a screen of 12 or more, with the scroll count', () => {
  const rows = Array.from({ length: 12 }, (_, i) => `linha ${i}`)
  const clock = ['10:41', ...rows.slice(1)]
  expect(visibleHash(rows, 0)).toBe(visibleHash(clock, 0))
  expect(visibleHash(rows, 0)).not.toBe(visibleHash([...rows.slice(0, 3), 'outra', ...rows.slice(4)], 0))
  expect(visibleHash(rows, 0)).not.toBe(visibleHash(rows, 1))
  const short = rows.slice(0, 11)
  expect(visibleHash(short, 0)).not.toBe(visibleHash(['10:41', ...short.slice(1)], 0))
})

it('settles once output is quiet and the hash held, never before the first output', () => {
  expect(AGENT_SETTLE).toEqual({ quietMs: 1000, stableMs: 2000 })
  expect(SHELL_SETTLE).toEqual({ quietMs: 5000, stableMs: 5000 })
  const tracker = new SettleTracker(), lines = ['a', 'b']
  expect(tracker.settled(100000)).toBe(false)
  tracker.output(0, lines, 0)
  expect(tracker.hashChanges).toBe(1)
  // A redraw of the same screen (a cursor blink) is output, not a change.
  tracker.output(1500, lines, 0)
  expect(tracker).toMatchObject({ lastOutputAt: 1500, hashChangedAt: 0, hashChanges: 1 })
  expect(tracker.settled(2499)).toBe(false)
  expect(tracker.settled(2500)).toBe(true)
  tracker.output(3000, ['a', 'c'], 0)
  expect(tracker.settled(4999)).toBe(false)
  expect(tracker.settled(5000)).toBe(true)
  expect(tracker.settled(7999, SHELL_SETTLE)).toBe(false)
  expect(tracker.settled(8000, SHELL_SETTLE)).toBe(true)
})

it('takes a Stop hook as an accelerator only while the screen is unchanged since it', () => {
  const state = { lastOutputAt: 900, hashChangedAt: 900 }
  expect(settled(state, 1000)).toBe(false)
  expect(settled(state, 1000, AGENT_SETTLE, 950)).toBe(true)
  expect(settled(state, 1000, AGENT_SETTLE, 850)).toBe(false)
  expect(settled({ lastOutputAt: null, hashChangedAt: null }, 1000, AGENT_SETTLE, 950)).toBe(false)
  // An inspection that tracks no hash is judged by quiet output alone.
  expect(settled({ lastOutputAt: 0 }, 1000)).toBe(true)
})
