import { ipcMain, type BrowserWindow } from 'electron'
import { get } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import { NOTE_LOAD_IMAGE, type NoteImageResult } from '../../../packages/protocol/note-image'
import { resolvePublicAddress } from '../components/http'
import { noteHttpsUrl } from './note-url'

const maxBytes = 5 * 1024 * 1024
const signatures: Record<string, (body: Buffer) => boolean> = {
  'image/png': body => body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': body => body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  'image/gif': body => ['GIF87a', 'GIF89a'].includes(body.toString('latin1', 0, 6)),
  'image/webp': body => body.toString('latin1', 0, 4) === 'RIFF' && body.toString('latin1', 8, 12) === 'WEBP',
}

function requestImage(url: URL, address: string, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    // Keep the URL hostname for Host, SNI and certificate verification. Use only the approved IP for the socket.
    get(url, {
      agent: false, signal, family: isIP(address),
      lookup: (_name, _options, callback) => callback(null, address, isIP(address)),
    }, resolve).on('error', reject)
  })
}

async function fetchImage(url: URL, signal: AbortSignal): Promise<NoteImageResult> {
  let address: string
  try { address = await resolvePublicAddress(url) } catch { return { ok: false, reason: 'destination' } }
  signal.throwIfAborted()
  const response = await requestImage(url, address, signal)
  try {
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400) return { ok: false, reason: 'redirect' }
    if (status !== 200) return { ok: false, reason: 'http' }
    const mime = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() ?? ''
    if (!Object.hasOwn(signatures, mime)) return { ok: false, reason: 'type' }
    if (Number(response.headers['content-length']) > maxBytes) return { ok: false, reason: 'size' }

    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > maxBytes) return { ok: false, reason: 'size' }
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks, size)
    if (!signatures[mime](body)) return { ok: false, reason: 'type' }
    return { ok: true, dataUrl: 'data:' + mime + ';base64,' + body.toString('base64') }
  } finally { response.destroy() }
}

export function wireNoteImage(window: BrowserWindow) {
  let busy = false
  ipcMain.handle(NOTE_LOAD_IMAGE, async (event, raw: unknown): Promise<NoteImageResult> => {
    if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
      return { ok: false, reason: 'sender' }
    const url = noteHttpsUrl(raw)
    if (!url) return { ok: false, reason: 'url' }
    if (busy) return { ok: false, reason: 'busy' }
    busy = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      // DNS lookup itself cannot be aborted. A late result checks the signal before opening a socket.
      return await Promise.race([
        fetchImage(url, controller.signal),
        new Promise<NoteImageResult>(resolve => controller.signal.addEventListener('abort',
          () => resolve({ ok: false, reason: 'timeout' }), { once: true })),
      ])
    } catch { return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'network' } }
    finally { clearTimeout(timer); busy = false }
  })
}
