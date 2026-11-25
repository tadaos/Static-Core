import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { wireNoteLink } from './note-link'

const electron = vi.hoisted(() => ({ ipcMain: { handle: vi.fn() }, shell: { openExternal: vi.fn() } }))
vi.mock('electron', () => electron)
const contents = { mainFrame: {} }
const event = { sender: contents, senderFrame: contents.mainFrame }
function invoke(raw: unknown, sender = event) {
  const [channel, handler] = electron.ipcMain.handle.mock.lastCall!
  expect(channel).toBe('note:open-link')
  return handler(sender, raw)
}
beforeEach(() => {
  vi.resetAllMocks()
  wireNoteLink({ webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow)
})

it('opens canonical HTTPS from the main frame, including at the length limit', async () => {
  const raw = 'HtTpS://EXAMPLE.org/'.padEnd(8192, 'x')
  expect(await invoke(raw)).toEqual({ ok: true })
  expect(electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith(new URL(raw).href)
})

it.each([null, {}, 'http://host', 'file:///dir', 'javascript:alert(1)', 'data:text/plain,a',
  './relative', '//host', '\\\\host\\share', 'https://', 'https:///path', 'https://user@host',
  'https://:password@host', 'https://ho\tst', '\nhttps://host', 'https://host/\u007f',
  'https://host/'.padEnd(8193, 'x')])('refuses invalid input %#', async raw => {
  expect(await invoke(raw)).toEqual({ ok: false, reason: 'url' })
  expect(electron.shell.openExternal).not.toHaveBeenCalled()
})

it('refuses subframes and the main frame of another window', async () => {
  const other = { mainFrame: {} }
  for (const sender of [{ ...event, senderFrame: {} }, { sender: other, senderFrame: other.mainFrame }])
    expect(await invoke('https://example.org', sender)).toEqual({ ok: false, reason: 'sender' })
  expect(electron.shell.openExternal).not.toHaveBeenCalled()
})

it('reports a system browser failure', async () => {
  electron.shell.openExternal.mockRejectedValueOnce(new Error('unavailable'))
  expect(await invoke('https://example.org')).toEqual({ ok: false, reason: 'open-failed' })
})
