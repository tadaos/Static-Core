import { app, BrowserWindow, session, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import {
  FILE_EXTRACT_SLICE_CHARS, FILE_EXTRACT_TEXT_BYTES, FILE_EXTRACT_UNITS, FileExtractSlice,
  type FileExtractionError
} from '../../../packages/protocol/file'
import type { FileCards } from './service'
import type { FileSnapshots } from './snapshots'

export const extractorScheme = { scheme: 'stcore-extract', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
export type ExtractionRevision = NonNullable<ReturnType<FileCards['extractRevision']>>
export type ExtractedText = { units: string[]; bytes: number; noText: boolean }
export class ExtractionFailure extends Error {
  constructor(readonly code: FileExtractionError) { super(code) }
}
const csp = "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream'
}
const deny = () => new Response(null, { status: 403 })
const RSS_LIMIT_KIB = 512 * 1024

async function within<T>(task: Promise<T>, signal: AbortSignal, ms: number): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(ms)])
  let cancel: () => void = () => {}
  try {
    return await Promise.race([task, new Promise<never>((_resolve, reject) => {
      cancel = () => reject(deadline.reason)
      if (deadline.aborted) cancel()
      else deadline.addEventListener('abort', cancel, { once: true })
    })])
  } finally { deadline.removeEventListener('abort', cancel) }
}

export class FileExtractor {
  private partition?: Session

  constructor(private assetRoot: string, private open: FileSnapshots['open']) {}

  // Called serially by FileJobs. A fresh origin and renderer are used for each immutable revision.
  async extract(revision: ExtractionRevision, jobSignal: AbortSignal, current: () => boolean): Promise<ExtractedText> {
    jobSignal.throwIfAborted()
    const abort = new AbortController()
    const signal = AbortSignal.any([jobSignal, abort.signal])
    const allowed = () => !signal.aborted && current()
    const partition = this.partition ??= this.isolatedSession()
    const base = extractorScheme.scheme + '://job-' + randomUUID() + '/'
    const url = base + 'extractor/index.html?format=' + revision.format
    const window = new BrowserWindow({
      show: false, paintWhenInitiallyHidden: false,
      webPreferences: {
        session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInWorker: false, webSecurity: true, backgroundThrottling: false,
        webviewTag: false, devTools: false, spellcheck: false
      }
    })
    const guest = window.webContents
    let kill = false
    let monitor: NodeJS.Timeout | undefined
    try {
      guest.setWindowOpenHandler(() => ({ action: 'deny' }))
      guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      guest.on('will-frame-navigate', event => event.preventDefault())
      guest.on('will-navigate', event => event.preventDefault())
      guest.on('will-redirect', event => event.preventDefault())
      guest.on('render-process-gone', () => abort.abort(new ExtractionFailure('file_extraction_failed')))
      partition.webRequest.onBeforeRequest((details, callback) => {
        const owned = !details.webContentsId || details.webContentsId === guest.id
        const resource = details.resourceType === 'mainFrame' ? details.url === url
          : details.resourceType !== 'subFrame' && details.url.startsWith(base)
        callback({ cancel: !owned || !resource || !allowed() })
      })
      partition.protocol.handle(extractorScheme.scheme, request => this.respond(request, base, url, revision, signal, allowed))
      monitor = setInterval(() => {
        if (guest.isDestroyed()) return
        const pid = guest.getOSProcessId()
        if (pid && app.getAppMetrics().some(metric => metric.pid === pid && metric.memory.workingSetSize > RSS_LIMIT_KIB))
          abort.abort(new ExtractionFailure('file_limit_exceeded'))
      }, 250)
      await within(guest.loadURL(url), signal, 8000)
      const units: string[] = []
      let bytes = 0, noText = true, parts: string[] = []
      while (allowed() && guest.mainFrame.url === url) {
        const raw: unknown = await within(guest.mainFrame.executeJavaScript('window.stcoreExtractSlice()'), signal, 2500)
        if (!allowed() || guest.mainFrame.url !== url) break
        if (typeof raw !== 'string' || Buffer.byteLength(raw) > FILE_EXTRACT_SLICE_CHARS * 6 + 8192)
          throw new ExtractionFailure('file_extraction_failed')
        const parsed = FileExtractSlice.safeParse(JSON.parse(raw))
        if (!parsed.success) throw new ExtractionFailure('file_extraction_failed')
        const slice = parsed.data
        if ('error' in slice) throw new ExtractionFailure(slice.error)
        for (const fragment of slice.fragments) {
          bytes += Buffer.byteLength(fragment.text, 'utf8')
          if (bytes > FILE_EXTRACT_TEXT_BYTES || units.length >= FILE_EXTRACT_UNITS)
            throw new ExtractionFailure('file_limit_exceeded')
          if (fragment.text) parts.push(fragment.text)
          if (fragment.end) {
            const unit = parts.join('')
            noText &&= !/\S/.test(unit)
            units.push(unit)
            parts = []
          }
        }
        if (slice.done && parts.length === 0) {
          return { units, bytes, noText }
        }
        if (slice.done || !slice.fragments.length) throw new ExtractionFailure('file_extraction_failed')
      }
      signal.throwIfAborted()
      throw new ExtractionFailure('file_extraction_failed')
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      kill = signal.aborted || timedOut
      if (error instanceof ExtractionFailure) throw error
      throw new ExtractionFailure(timedOut ? 'file_extraction_timeout' : 'file_extraction_failed')
    } finally {
      clearInterval(monitor)
      abort.abort()
      partition.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }))
      if (partition.protocol.isProtocolHandled(extractorScheme.scheme)) partition.protocol.unhandle(extractorScheme.scheme)
      if (!window.isDestroyed()) {
        if (kill && !guest.isDestroyed()) guest.forcefullyCrashRenderer()
        window.destroy()
      }
    }
  }

  private isolatedSession(): Session {
    const isolated = session.fromPartition('stcore-file-extractor', { cache: false })
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_guest, _permission, callback) => callback(false))
    isolated.setDevicePermissionHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_request, callback) => callback(null))
    isolated.on('will-download', event => event.preventDefault())
    return isolated
  }

  private async respond(request: Request, base: string, url: string, revision: ExtractionRevision, signal: AbortSignal, allowed: () => boolean): Promise<Response> {
    if (!allowed() || request.method !== 'GET' || !request.url.startsWith(base)) return deny()
    const headers = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp,
      'Cross-Origin-Resource-Policy': 'same-origin', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off'
    }
    try {
      if (request.url === base + 'revision') {
        const { bytes, hash } = revision
        const handle = await this.open(revision, hash, bytes)
        if (!allowed()) { await handle.close(); return deny() }
        const dataHeaders = { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes) }
        if (!bytes) { await handle.close(); return new Response(null, { headers: dataHeaders }) }
        const stream = handle.createReadStream({ start: 0, end: bytes - 1, signal })
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers: dataHeaders })
      }
      const asset = request.url === url ? 'index.html' : request.url.slice((base + 'extractor/').length)
      const type = types[extname(asset)]
      if (!request.url.startsWith(base + 'extractor/') || !type ||
        !asset.split('/').every(part => /^[a-z0-9_@-][a-z0-9_.@-]*$/i.test(part)) ||
        (type.startsWith('text/html') && request.url !== url)) return deny()
      const body = await readFile(join(this.assetRoot, asset))
      if (!allowed()) return deny()
      return new Response(new Uint8Array(body), { headers: { ...headers, 'Content-Type': type } })
    } catch { return new Response(null, { status: 404, headers }) }
  }
}
