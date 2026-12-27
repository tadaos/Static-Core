import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { forwardShortcuts } from './resources'

const input = (key: string, more: object = {}) => ({ type: 'keyDown', key, control: true, shift: false, alt: false, meta: false, isAutoRepeat: false, ...more })
function setup() {
  const mainFrame = {}
  const embedder = Object.assign(new EventEmitter(), { mainFrame, focusedFrame: mainFrame as object | null, focus: vi.fn(), send: vi.fn(), isDestroyed: () => false })
  forwardShortcuts(embedder as unknown as WebContents)
  // Whether the page still gets the key.
  const press = (contents: EventEmitter, value: object) => {
    const event = { preventDefault: vi.fn() }
    contents.emit('before-input-event', event, value)
    return !event.preventDefault.mock.calls.length
  }
  return { embedder, press }
}

it('takes only the app chords from a component frame, and leaves the window its own keys', () => {
  const { embedder, press } = setup()
  expect(press(embedder, input('k'))).toBe(true)
  embedder.focusedFrame = null
  expect(press(embedder, input('k'))).toBe(true)
  embedder.focusedFrame = {}
  for (const other of [input('k', { control: false }), input('P', { control: false, shift: true }), input('p'), input('K', { shift: true }), input('k', { alt: true }), input('k', { type: 'keyUp' }), input('c')])
    expect(press(embedder, other)).toBe(true)
  expect(embedder.send).not.toHaveBeenCalled()
  expect(press(embedder, input('k'))).toBe(false)
  expect(embedder.focus).toHaveBeenCalledOnce()
  expect(embedder.send).toHaveBeenLastCalledWith('app:shortcut', { key: 'k', shiftKey: false })
  expect(press(embedder, input('P', { shift: true }))).toBe(false)
  expect(embedder.send).toHaveBeenLastCalledWith('app:shortcut', { key: 'p', shiftKey: true })
})

it('takes them from an attached webview, once while the key is held', () => {
  const { embedder, press } = setup(), guest = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  embedder.emit('did-attach-webview', {}, guest)
  expect(press(guest, input('a', { control: false }))).toBe(true)
  // The page keeps Ctrl+K (its own search); only the palette chord leaves a guest.
  expect(press(guest, input('k'))).toBe(true)
  expect(press(guest, input('P', { shift: true }))).toBe(false)
  expect(press(guest, input('P', { shift: true, isAutoRepeat: true }))).toBe(false)
  expect(embedder.focus).toHaveBeenCalledOnce()
  expect(embedder.send).toHaveBeenCalledExactlyOnceWith('app:shortcut', { key: 'p', shiftKey: true })
})
