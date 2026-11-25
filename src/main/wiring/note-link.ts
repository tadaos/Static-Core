import { ipcMain, shell, type BrowserWindow } from 'electron'
import { NOTE_OPEN_LINK, type NoteLinkResult } from '../../../packages/protocol/note-link'
import { noteHttpsUrl } from './note-url'

export function wireNoteLink(window: BrowserWindow) {
  ipcMain.handle(NOTE_OPEN_LINK, async (event, raw: unknown): Promise<NoteLinkResult> => {
    if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, reason: 'sender' }

    const url = noteHttpsUrl(raw)
    if (!url) return { ok: false, reason: 'url' }

    try {
      await shell.openExternal(url.href)
      return { ok: true }
    } catch { return { ok: false, reason: 'open-failed' } }
  })
}
