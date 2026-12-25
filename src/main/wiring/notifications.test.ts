import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dir: '', shown: [] as unknown[] }))
vi.mock('electron', () => ({ app: { getPath: () => state.dir }, Notification: class { static isSupported() { return true } constructor(private options: unknown) {} on() {} show() { state.shown.push(this.options) } } }))
import { wireNotifications } from './notifications'
import { removeTemp } from '../test-temp'

afterEach(() => removeTemp(state.dir))
it('gives no system notification until the person turns them on, and remembers it', () => {
  state.dir = mkdtempSync(join(tmpdir(), 'stcore-notifications-'))
  const handlers = new Map<string, (value?: unknown) => unknown>()
  const start = () => wireNotifications({ handle: (name, handler) => { handlers.set(name, handler) } })
  const push = start()
  expect(handlers.get('notifications:enabled')!()).toBe(false)
  expect(push('a', 'b')).toBe(false)
  expect(state.shown).toEqual([])
  expect(() => handlers.get('notifications:set')!('sim')).toThrow()
  expect(handlers.get('notifications:set')!(true)).toBe(true)
  expect(push('a', 'b')).toBe(true)
  expect(start()('c', 'd')).toBe(true)
  expect(state.shown).toEqual([{ title: 'a', body: 'b' }, { title: 'c', body: 'd' }])
})
