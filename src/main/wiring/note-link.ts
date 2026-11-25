import { ipcMain, shell, type BrowserWindow } from 'electron'
import { NOTE_OPEN_LINK, type NoteLinkResult } from '../../../packages/protocol/note-link'

export function wireNoteLink(window: BrowserWindow) {
  ipcMain.handle(NOTE_OPEN_LINK, async (event, raw: unknown): Promise<NoteLinkResult> => {
    if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, reason: 'sender' }

    // Check the original string before URL can discard controls or repair a missing authority.
    if (typeof raw !== 'string' || raw.length > 8192 || /\p{Cc}/u.test(raw) || !/^https:\/\/[^/?#\\]/i.test(raw))
      return { ok: false, reason: 'url' }
    let url: URL
    try { url = new URL(raw) } catch { return { ok: false, reason: 'url' } }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password)
      return { ok: false, reason: 'url' }

    try {
      await shell.openExternal(url.href)
      return { ok: true }
    } catch { return { ok: false, reason: 'open-failed' } }
  })
}
