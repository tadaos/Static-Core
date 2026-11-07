import { describe, expect, it } from 'vitest'
import { NO_TABS, dirty, dirtyTabs, tabsReducer, type TabAction, type Tabs } from './tabs'

const run = (...actions: TabAction[]) => actions.reduce<Tabs>(tabsReducer, NO_TABS)
const tab = (state: Tabs, name: string) => state.tabs.find(each => each.name === name)!

describe('studio tabs', () => {
  it('opens once, activates, marks dirty and clean again', () => {
    let state = run({ type: 'open', name: 'a.js', content: 'a' }, { type: 'open', name: 'b.js', content: 'b' }, { type: 'open', name: 'a.js', content: 'ignored' })
    expect(state.tabs.map(each => each.name)).toEqual(['a.js', 'b.js'])
    expect(state.active).toBe('a.js')
    expect(tab(state, 'a.js').text).toBe('a')
    state = tabsReducer(state, { type: 'edit', name: 'a.js', text: 'a2' })
    expect(dirty(tab(state, 'a.js'))).toBe(true)
    state = tabsReducer(state, { type: 'edit', name: 'a.js', text: 'a' })
    expect(dirtyTabs(state)).toEqual([])
  })
  it('saved takes the written text as the base, also when the buffer moved on', () => {
    let state = run({ type: 'open', name: 'a.js', content: 'a' }, { type: 'edit', name: 'a.js', text: 'a2' })
    state = tabsReducer(state, { type: 'edit', name: 'a.js', text: 'a3' })
    state = tabsReducer(state, { type: 'saved', name: 'a.js', text: 'a2' })
    expect(tab(state, 'a.js').base).toBe('a2')
    expect(dirty(tab(state, 'a.js'))).toBe(true)
  })
  it('a change on disk reloads a clean tab in silence (new version)', () => {
    let state = run({ type: 'open', name: 'a.js', content: 'a' })
    const same = tabsReducer(state, { type: 'disk', name: 'a.js', content: 'a' })
    expect(same).toBe(state)
    state = tabsReducer(state, { type: 'disk', name: 'a.js', content: 'b' })
    expect(tab(state, 'a.js')).toMatchObject({ base: 'b', text: 'b', version: 2, conflict: null })
  })
  it('a change on disk under a dirty tab is a conflict; keep and reload', () => {
    const start = run({ type: 'open', name: 'a.js', content: 'a' }, { type: 'edit', name: 'a.js', text: 'mine' })
    // The disk still has what the buffer started from: nothing to ask.
    expect(tabsReducer(start, { type: 'disk', name: 'a.js', content: 'a' })).toBe(start)
    // The disk caught up with the buffer: clean.
    expect(dirty(tab(tabsReducer(start, { type: 'disk', name: 'a.js', content: 'mine' }), 'a.js'))).toBe(false)
    const conflict = tabsReducer(start, { type: 'disk', name: 'a.js', content: 'theirs' })
    expect(tab(conflict, 'a.js').conflict).toEqual({ kind: 'changed', disk: 'theirs' })
    expect(tabsReducer(conflict, { type: 'disk', name: 'a.js', content: 'theirs' })).toBe(conflict)
    const kept = tabsReducer(conflict, { type: 'keep', name: 'a.js' })
    expect(tab(kept, 'a.js')).toMatchObject({ base: 'theirs', text: 'mine', conflict: null, version: 1 })
    // The same disk version does not ask again.
    expect(tab(tabsReducer(kept, { type: 'disk', name: 'a.js', content: 'theirs' }), 'a.js').conflict).toBeNull()
    const reloaded = tabsReducer(conflict, { type: 'reload', name: 'a.js' })
    expect(tab(reloaded, 'a.js')).toMatchObject({ base: 'theirs', text: 'theirs', conflict: null, version: 2 })
    // Saving over a conflict keeps the user's.
    expect(tab(tabsReducer(conflict, { type: 'saved', name: 'a.js', text: 'mine' }), 'a.js')).toMatchObject({ base: 'mine', conflict: null })
  })
  it('a file deleted on disk closes a clean tab and asks about a dirty one', () => {
    const state = run({ type: 'open', name: 'a.js', content: 'a' }, { type: 'open', name: 'b.js', content: 'b' }, { type: 'edit', name: 'b.js', text: 'b2' })
    const closed = tabsReducer(state, { type: 'deleted', name: 'a.js' })
    expect(closed.tabs.map(each => each.name)).toEqual(['b.js'])
    const asked = tabsReducer(state, { type: 'deleted', name: 'b.js' })
    expect(tab(asked, 'b.js').conflict).toEqual({ kind: 'deleted' })
    expect(tab(tabsReducer(asked, { type: 'keep', name: 'b.js' }), 'b.js')).toMatchObject({ text: 'b2', conflict: null })
    expect(tabsReducer(asked, { type: 'reload', name: 'b.js' }).tabs.map(each => each.name)).toEqual(['a.js'])
  })
  it('closing the active tab activates its neighbour; rename keeps the buffer', () => {
    let state = run({ type: 'open', name: 'a.js', content: 'a' }, { type: 'open', name: 'b.js', content: 'b' }, { type: 'open', name: 'c.js', content: 'c' }, { type: 'activate', name: 'b.js' })
    state = tabsReducer(state, { type: 'close', name: 'b.js' })
    expect(state.active).toBe('c.js')
    state = tabsReducer(state, { type: 'close', name: 'c.js' })
    expect(state.active).toBe('a.js')
    state = tabsReducer(tabsReducer(state, { type: 'edit', name: 'a.js', text: 'a2' }), { type: 'renamed', from: 'a.js', to: 'main.js' })
    expect(state).toMatchObject({ active: 'main.js', tabs: [{ name: 'main.js', text: 'a2', base: 'a' }] })
    expect(tabsReducer(state, { type: 'close', name: 'main.js' })).toEqual(NO_TABS)
    expect(tabsReducer(state, { type: 'activate', name: 'missing' })).toBe(state)
  })
})
