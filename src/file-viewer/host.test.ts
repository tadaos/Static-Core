import { describe, expect, it } from 'vitest'
import { FILE_VIEW_COMMAND_EVENT, FILE_VIEW_EVENT_PREFIX, FileViewEvent } from '../../packages/protocol/file'
import { COMMAND_EVENT, EVENT_PREFIX, parseCommand, searchResults, selection } from './host'
import { findMatches } from './search'

describe('viewer transport', () => {
  it('uses the protocol names', () => {
    expect(COMMAND_EVENT).toBe(FILE_VIEW_COMMAND_EVENT)
    expect(EVENT_PREFIX).toBe(FILE_VIEW_EVENT_PREFIX)
  })
  it('takes only the contract commands', () => {
    expect(parseCommand({ type: 'zoom', scale: 1.5 })).toEqual({ type: 'zoom', scale: 1.5 })
    expect(parseCommand({ type: 'zoom', scale: 9 })).toBeNull()
    expect(parseCommand({ type: 'search', query: '' })).toEqual({ type: 'search', query: '' })
    expect(parseCommand({ type: 'search', query: 'x'.repeat(513) })).toBeNull()
    expect(parseCommand({ type: 'goTo', page: 3 })).toEqual({ type: 'goTo', page: 3 })
    expect(parseCommand({ type: 'goTo', page: 0 })).toBeNull()
    expect(parseCommand({ type: 'goTo', page: 1.5 })).toBeNull()
    expect(parseCommand('goTo')).toBeNull()
  })
  it('search results are 1-based, capped and valid for main', () => {
    const many = findMatches(['a'.repeat(150)], 'a', 101), event = searchResults(many)
    expect(event.truncated).toBe(true)
    expect(event.matches).toHaveLength(100)
    expect(event.matches[0].page).toBe(1)
    expect(FileViewEvent.parse(event)).toEqual(event)
    const long = searchResults(findMatches([`${'x'.repeat(300)} alvo ${'y'.repeat(300)}`], 'alvo'))
    expect(long.matches[0].text.length).toBeLessThanOrEqual(240)
    expect(long.matches[0].text).toContain('alvo')
    expect(FileViewEvent.parse(long)).toEqual(long)
  })
  it('selection is clipped and an empty one clears', () => {
    expect(selection('', 3)).toEqual({ type: 'selection', text: '', page: null })
    expect(selection('x'.repeat(9000), 2).text).toHaveLength(8192)
    expect(FileViewEvent.parse(selection('abc', 2))).toEqual({ type: 'selection', text: 'abc', page: 2 })
  })
})
