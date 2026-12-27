import { app, BrowserWindow, session, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import {
  FILE_EXTRACT_OBJECT_BYTES, FILE_EXTRACT_SLICE_CHARS, FILE_EXTRACT_TEXT_BYTES, FILE_EXTRACT_UNITS, FILE_OBJECTS_BYTES, FileExtractSlice, FileObjects,
  XLSX_MAX_SHEETS, XLSX_PAGE_CELLS, XlsxCell, XlsxPageNext, XlsxSheet,
  type FileExtractionError, type XlsxReadQuery
} from '../../../packages/protocol/file'
import { xlsxPoint } from '../../../packages/protocol/xlsx-address'
import type { FileCards } from './service'
import type { FileSnapshots } from './snapshots'

export const extractorScheme = { scheme: 'stcore-extract', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
export type ExtractionRevision = NonNullable<ReturnType<FileCards['extractRevision']>>
export type ExtractedSheet = {
  info: XlsxSheet
  cells: Map<string, XlsxCell>
  ordered: Array<{ row: number; column: number; cell: XlsxCell }>
  nextCell?: string
}
export type ExtractedText = {
  units: string[]; bytes: number; noText: boolean; anchors?: string[]; sheets?: ExtractedSheet[]
  // The charts, pictures and other objects of the units that have them, by unit number.
  objects?: Map<number, FileObjects>
}
type OpenBytes = () => ReturnType<FileSnapshots['open']>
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
  private serial: Promise<unknown> = Promise.resolve()

  constructor(private assetRoot: string, private open: FileSnapshots['open']) {}

  extract(revision: ExtractionRevision, signal: AbortSignal, current: () => boolean, query?: XlsxReadQuery): Promise<ExtractedText> {
    return this.enqueue(revision, signal, current, () => this.open(revision, revision.hash, revision.bytes), false, query)
  }

  async validate(revision: Pick<ExtractionRevision, 'format' | 'bytes'>, signal: AbortSignal, open: OpenBytes): Promise<void> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    await this.enqueue(revision, deadline, () => !deadline.aborted, open, true)
  }

  private enqueue(revision: Pick<ExtractionRevision, 'format' | 'bytes'>, signal: AbortSignal, current: () => boolean, open: OpenBytes, validationOnly = false, query?: XlsxReadQuery): Promise<ExtractedText> {
    const task = this.serial.then(() => this.run(revision, signal, current, open, validationOnly, query))
    this.serial = task.catch(() => {})
    return task
  }

  private async run(revision: Pick<ExtractionRevision, 'format' | 'bytes'>, jobSignal: AbortSignal, current: () => boolean, open: OpenBytes, validationOnly: boolean, query?: XlsxReadQuery): Promise<ExtractedText> {
    jobSignal.throwIfAborted()
    const abort = new AbortController()
    const signal = AbortSignal.any([jobSignal, abort.signal])
    const allowed = () => !signal.aborted && current()
    const partition = this.partition ??= this.isolatedSession()
    const base = extractorScheme.scheme + '://job-' + randomUUID() + '/'
    const spreadsheet = revision.format === 'xlsx'
    const args = new URLSearchParams({ format: revision.format })
    if (validationOnly) args.set('validate', '1')
    if (query) args.set('xlsx', JSON.stringify(query))
    const url = base + 'extractor/index.html?' + args
    const window = new BrowserWindow({
      show: false, focusable: false, paintWhenInitiallyHidden: false,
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
      partition.protocol.handle(extractorScheme.scheme, request => this.respond(request, base, url, { bytes: revision.bytes, open }, signal, allowed))
      monitor = setInterval(() => {
        if (guest.isDestroyed()) return
        const pid = guest.getOSProcessId()
        if (pid && app.getAppMetrics().some(metric => metric.pid === pid && metric.memory.workingSetSize > RSS_LIMIT_KIB))
          abort.abort(new ExtractionFailure('file_limit_exceeded'))
      }, 250)
      await within(guest.loadURL(url), signal, 8000)
      const units: string[] = []
      const office = revision.format === 'docx' || revision.format === 'pptx'
      const anchors: string[] = []
      const sheets: ExtractedSheet[] = []
      const objects = new Map<number, FileObjects>()
      // Each unit may also say only that its objects were left out.
      const objectLimit = FILE_EXTRACT_OBJECT_BYTES + 32 * FILE_EXTRACT_UNITS
      let objectParts: string[] = [], objectBytes = 0, unitObjectBytes = 0
      let cellCount = 0
      let bytes = 0, noText = true, parts: string[] = []
      const sliceDeadline = spreadsheet ? 45_000 : 2500
      while (allowed() && guest.mainFrame.url === url) {
        const raw: unknown = await within(guest.mainFrame.executeJavaScript('window.stcoreExtractSlice()'), signal, sliceDeadline)
        if (!allowed() || guest.mainFrame.url !== url) break
        if (typeof raw !== 'string' || Buffer.byteLength(raw) > FILE_EXTRACT_SLICE_CHARS * 6 + 16384)
          throw new ExtractionFailure('file_extraction_failed')
        const parsed = FileExtractSlice.safeParse(JSON.parse(raw))
        if (!parsed.success) throw new ExtractionFailure('file_extraction_failed')
        const slice = parsed.data
        if ('error' in slice) throw new ExtractionFailure(slice.error)
        for (const fragment of slice.fragments) {
          if (fragment.anchor !== undefined && (!office || !fragment.end) ||
            office && fragment.end && (!fragment.anchor || (revision.format === 'pptx') !== fragment.anchor.startsWith('slide:')))
            throw new ExtractionFailure('file_extraction_failed')
          if (fragment.objects) {
            const size = Buffer.byteLength(fragment.text, 'utf8')
            unitObjectBytes += size
            // One unit's list with its wrapper, in the few pieces the page cuts it into.
            if (!office || validationOnly || fragment.end || !size || unitObjectBytes > FILE_OBJECTS_BYTES + 64 || objectParts.length >= 8)
              throw new ExtractionFailure('file_extraction_failed')
            objectBytes += size
            if (objectBytes > objectLimit) throw new ExtractionFailure('file_limit_exceeded')
            objectParts.push(fragment.text)
            continue
          }
          bytes += Buffer.byteLength(fragment.text, 'utf8')
          if (bytes > FILE_EXTRACT_TEXT_BYTES || units.length >= FILE_EXTRACT_UNITS)
            throw new ExtractionFailure('file_limit_exceeded')
          if (fragment.text) parts.push(fragment.text)
          if (fragment.end) {
            const unit = parts.join('')
            if (spreadsheet) {
              const data: unknown = JSON.parse(unit)
              if (validationOnly) throw new ExtractionFailure('file_extraction_failed')
              const metadata = XlsxSheet.safeParse(data)
              if (metadata.success) {
                if (query && metadata.data.objects) throw new ExtractionFailure('file_extraction_failed')
                if (sheets.length >= XLSX_MAX_SHEETS || sheets.some(sheet => sheet.info.name === metadata.data.name) ||
                    (query && (sheets.length || metadata.data.name !== query.sheet)))
                  throw new ExtractionFailure('file_extraction_failed')
                sheets.push({ info: metadata.data, cells: new Map(), ordered: [] })
              } else {
                const sheet = sheets.at(-1)
                if (!query || !sheet || sheet.nextCell) throw new ExtractionFailure('file_extraction_failed')
                const next = XlsxPageNext.safeParse(data)
                if (next.success) {
                  if (!xlsxPoint(next.data.nextCell)) throw new ExtractionFailure('file_extraction_failed')
                  sheet.nextCell = next.data.nextCell
                  parts = []
                  continue
                }
                const cell = XlsxCell.safeParse(data)
                const point = cell.success && xlsxPoint(cell.data.cell)
                if (!cell.success || !point || sheet.cells.has(cell.data.cell))
                  throw new ExtractionFailure('file_extraction_failed')
                if (++cellCount > XLSX_PAGE_CELLS) throw new ExtractionFailure('file_limit_exceeded')
                sheet.cells.set(cell.data.cell, cell.data)
                sheet.ordered.push({ ...point, cell: cell.data })
              }
            } else {
              noText &&= !/\S/.test(unit)
              units.push(unit)
              if (fragment.anchor) anchors.push(fragment.anchor)
              if (objectParts.length) {
                const found = FileObjects.safeParse(JSON.parse(objectParts.join('')))
                if (!found.success) throw new ExtractionFailure('file_extraction_failed')
                objects.set(units.length, found.data)
                objectParts = []
                unitObjectBytes = 0
              }
            }
            parts = []
          }
        }
        if (slice.done && parts.length === 0 && objectParts.length === 0) {
          if (spreadsheet) {
            if (!validationOnly && !sheets.length) throw new ExtractionFailure('file_extraction_failed')
            for (const sheet of sheets) sheet.ordered.sort((a, b) => a.row - b.row || a.column - b.column)
            return { units, bytes, noText: cellCount === 0, sheets }
          }
          // The cache counts two bytes for each of `bytes`; parsed objects take several times their JSON.
          return office ? { units, bytes: bytes + objectBytes * 4, noText, anchors, ...(objects.size ? { objects } : {}) } : { units, bytes, noText }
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

  private async respond(request: Request, base: string, url: string, revision: { bytes: number; open: OpenBytes }, signal: AbortSignal, allowed: () => boolean): Promise<Response> {
    if (!allowed() || request.method !== 'GET' || !request.url.startsWith(base)) return deny()
    const headers = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp,
      'Cross-Origin-Resource-Policy': 'same-origin', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off'
    }
    try {
      if (request.url === base + 'revision') {
        const { bytes } = revision
        const handle = await revision.open()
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
