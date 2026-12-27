import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  FILE_CLI_BYTES, FileCliCommentAdd, FileCliCommentList, FileCliInfo, FileCliRead, FileReadQuery, fileCliError, fileCliJson, officeStatusErrors,
  FILE_OBJECTS_BYTES, XLSX_PAGE_CELLS, XLSX_READ_PART_BYTES, XlsxReadQuery, fileJsonString, fileObjectBytes,
  type FileAnchor, type FileCliCard, type FileCliMethod, type FileCliResult, type FileReadItem, type XlsxCell, type XlsxSheet
} from '../../../packages/protocol/file'
import { xlsxAnchorText, xlsxBounds, xlsxPoint } from '../../../packages/protocol/xlsx-address'
import type { FileRef, FileState } from '../../../packages/protocol/file'
import type { ExtractionRevision, ExtractedText, ExtractedSheet } from './extractor'
import type { FileJobs } from './jobs'
import { anchorUnit, encodeFileAnchor, fileProcessing } from './anchors'

type Actor = { workspaceId: string; agentId: string; generation: number }
type Node = Pick<FileCliCard, 'nodeId' | 'title'>
type Dependencies = {
  nodes(workspaceId: string): Node[]
  state(ref: FileRef): FileState | null
  revision(ref: FileRef, hash: string): ExtractionRevision | undefined
  live(actor: Actor): boolean
  connected(agentId: string, nodeId: string): boolean
  jobs: Pick<FileJobs, 'read'>
  comment?(actor: Actor, ref: FileRef, input: FileCliCommentAdd | { from?: number }, authorized: () => boolean): FileCliResult
}
const defaultLimit = 20
const fits = (value: FileCliResult) => Buffer.byteLength(fileCliJson(value), 'utf8') <= FILE_CLI_BYTES
const processing = (revision: string | null): FileCliResult =>
  ({ ok: true, untrusted: true, ...fileProcessing(revision) })
type ReadQuery = FileReadQuery | XlsxReadQuery
type XlsxItem = Extract<FileCliResult, { sheet: string }>['items'][number]

export class FileAgentReads {
  private secret = randomBytes(32)

  constructor(private deps: Dependencies) {}

  run(actor: Actor, method: FileCliMethod, input: unknown): FileCliResult {
    try {
      if (!this.deps.live(actor)) return fileCliError('file_unauthorized')
      const result = this.execute(actor, method, input)
      if (!this.deps.live(actor)) return fileCliError('file_unauthorized')
      return fits(result) ? result : fileCliError('file_limit_exceeded')
    } catch { return fileCliError('file_failed') }
  }

  private execute(actor: Actor, method: FileCliMethod, input: unknown): FileCliResult {
    const linked = (nodeId: string) => this.deps.connected(actor.agentId, nodeId)
    const nodes = this.deps.nodes(actor.workspaceId).filter(node => linked(node.nodeId))
    if (method === 'file.list') {
      if (input === null || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)
        return fileCliError('file_invalid_arguments')
      const files = nodes.flatMap(node => {
        const state = this.deps.state({ workspaceId: actor.workspaceId, nodeId: node.nodeId })
        return state && linked(node.nodeId) ? [publicCard(node, state)] : []
      })
      return { ok: true, untrusted: true, files }
    }
    const read = method === 'file.read' ? FileCliRead.safeParse(input) : undefined
    const comment = method === 'file.comment.add' ? FileCliCommentAdd.safeParse(input)
      : method === 'file.comment.list' ? FileCliCommentList.safeParse(input) : undefined
    const parsed = read ?? comment ?? FileCliInfo.safeParse(input)
    if (!parsed.success) return fileCliError('file_invalid_arguments')
    const { target } = parsed.data
    const byId = nodes.find(node => node.nodeId === target.toLowerCase())
    const matches = byId ? [byId] : nodes.filter(node => node.title === target)
    const node = matches[0]
    if (!node) return fileCliError('file_not_connected')
    if (matches.length > 1) return { ok: false, untrusted: true, error: 'file_ambiguous', candidates: matches.filter(match => linked(match.nodeId)) }
    const ref = { workspaceId: actor.workspaceId, nodeId: node.nodeId }
    const state = this.deps.state(ref)
    if (!state || !linked(node.nodeId)) return fileCliError('file_not_connected')
    const authorized = () => this.deps.live(actor) && linked(node.nodeId)
    if (comment?.success)
      return this.deps.comment?.(actor, ref, comment.data, authorized) ?? fileCliError('file_failed')
    const info = { ok: true, untrusted: true, file: publicCard(node, state) } as const
    if (!read?.success && state.format !== 'xlsx') return info

    const request = read?.success ? read.data : undefined
    const hash = state.revision?.hash
    const revision = hash && this.deps.revision(ref, hash)
    if (!revision) {
      if (!request) return state.status === 'capturing' ? processing(null) : info
      if ('cursor' in request) return fileCliError('file_stale_cursor')
      if (Object.hasOwn(officeStatusErrors, state.status))
        return fileCliError(officeStatusErrors[state.status as keyof typeof officeStatusErrors])
      return state.status === 'capturing' ? processing(null) : fileCliError('file_not_ready')
    }
    const binding = [revision.workspaceId, revision.nodeId, revision.generation, revision.hash].join(':')
    let query: ReadQuery | undefined
    const hasCursor = !!request && 'cursor' in request
    if (hasCursor) {
      const [bound, decoded] = this.decode(request.cursor)
      if (!decoded) return fileCliError('file_invalid_cursor')
      if (bound !== binding) return fileCliError('file_stale_cursor')
      query = decoded
    } else if (request && 'sheet' in request) {
      const range = request.range.replaceAll('$', '').toUpperCase()
      const bounds = xlsxBounds(range)
      if (!bounds) return fileCliError('file_range_invalid')
      query = { sheet: request.sheet, range, ...bounds.start, limit: request.limit ?? defaultLimit }
    } else if (request) {
      query = {
        from: 'from' in request ? request.from ?? 1 : 1,
        offset: 0,
        limit: 'limit' in request ? request.limit ?? defaultLimit : defaultLimit
      }
    }
    if (query && (('sheet' in query) !== (revision.format === 'xlsx')))
      return fileCliError(hasCursor ? 'file_stale_cursor' : 'file_invalid_arguments')
    const current = () => this.deps.revision(ref, revision.hash)?.generation === revision.generation
    const wanted = authorized
    const xlsxQuery = query && 'sheet' in query ? query : undefined
    const outcome = this.deps.jobs.read(revision, actor.agentId + ':' + actor.generation, wanted, current, xlsxQuery)
    const result = outcome === 'processing' ? processing(revision.hash) : outcome === 'full' ? fileCliError('file_queue_full')
      : 'error' in outcome ? outcome.error === 'file_xlsx_part_limit'
        ? { ...fileCliError(outcome.error), hint: 'A parte XML da aba ou da tabela de textos supera ' + (XLSX_READ_PART_BYTES / 1024 / 1024) + ' MiB descompactados.' }
        : fileCliError(outcome.error)
        : !query ? sheetList(info, outcome.document.sheets?.map(sheet => sheet.info) ?? [])
          : 'sheet' in query ? readSheet(revision, outcome.document, query, next => this.encode(binding, next))
            : readPage(revision, outcome.document, query, next => this.encode(binding, next))
    if (!wanted()) return fileCliError('file_not_connected')
    if (!current()) return fileCliError(hasCursor ? 'file_stale_cursor' : 'file_not_ready')
    return result
  }

  private mac(payload: string): Buffer {
    return createHmac('sha256', this.secret).update(payload).digest()
  }

  private encode(binding: string, query: ReadQuery): string {
    const payload = Buffer.from(JSON.stringify([binding, query])).toString('base64url')
    return payload + '.' + this.mac(payload).toString('hex')
  }

  private decode(cursor: string): [string?, ReadQuery?] {
    if (!/^[\w-]+\.[0-9a-f]{64}$/.test(cursor)) return []
    const [payload, signature] = cursor.split('.')
    if (!timingSafeEqual(this.mac(payload), Buffer.from(signature, 'hex'))) return []
    const [binding, raw] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    const query = 'sheet' in raw ? XlsxReadQuery.safeParse(raw) : FileReadQuery.safeParse(raw)
    return query.success ? [binding, query.data] : []
  }
}

// The sheets with as many of their objects as the response holds, in order; the sheets left without theirs say so.
function sheetList(info: { ok: true; untrusted: true; file: FileCliCard }, sheets: XlsxSheet[]): FileCliResult {
  const reply = (list: XlsxSheet[]): FileCliResult => ({ ...info, file: { ...info.file, sheets: list } })
  if (fits(reply(sheets))) return reply(sheets)
  const bare = sheets.map(({ objects, objectsTruncated, ...sheet }): XlsxSheet => objects ? { ...sheet, objectsTruncated: true } : sheet)
  let room = FILE_CLI_BYTES - Buffer.byteLength(fileCliJson(reply(bare)))
  if (room < 0) return reply(bare.map(({ objectsTruncated, ...sheet }) => sheet))
  return reply(sheets.map((sheet, index) => {
    if (!sheet.objects) return sheet
    const bytes = Buffer.byteLength(fileJsonString(sheet.objects)) + ',"objects":'.length
    if (bytes > room) return bare[index]
    room -= bytes
    return sheet
  }))
}

function xlsxItem(sheet: string, row: number, cell: XlsxCell): XlsxItem {
  const clip = (text: string, max: number) => text.slice(0, safeEnd(text, 0, Math.min(text.length, max)))
  const { formula, savedValue } = cell
  const boundedFormula = formula && { ...formula, text: clip(formula.text, 3500) }
  const boundedValue = savedValue && { ...savedValue, text: clip(savedValue.text, 3500) }
  const truncated = formula?.text !== boundedFormula?.text || savedValue?.text !== boundedValue?.text
  const anchor: FileAnchor = { unit: 'cell', number: row, offset: 0, quote: clip(xlsxAnchorText(cell), 160), path: sheet + '!' + cell.cell }
  return { ...cell, formula: boundedFormula, savedValue: boundedValue, truncated, anchor, anchor64: encodeFileAnchor(anchor) }
}

function lowerRow(cells: ExtractedSheet['ordered'], row: number) {
  let low = 0, high = cells.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (cells[middle].row < row) low = middle + 1
    else high = middle
  }
  return low
}

function readSheet(revision: ExtractionRevision, document: ExtractedText, query: XlsxReadQuery, cursor: (query: XlsxReadQuery) => string): FileCliResult {
  const sheet = document.sheets?.find(entry => entry.info.name === query.sheet)
  const bounds = xlsxBounds(query.range)
  if (!sheet || !bounds) return fileCliError('file_range_invalid')
  const { start, end } = bounds
  const toRow = Math.min(query.row + query.limit - 1, end.row)
  const items: XlsxItem[] = []
  const page = (lastRow: number, nextRow: number, nextColumn: number, truncated: boolean): FileCliResult => ({
    ok: true, untrusted: true, status: 'ready', revision: revision.hash, sheet: query.sheet, range: query.range,
    total: end.row - start.row + 1, fromRow: query.row, toRow: lastRow, items, truncated,
    cursor: nextRow <= end.row ? cursor({ ...query, row: nextRow, column: nextColumn }) : null
  })
  // Reserve space for a continuation within the same row when it exceeds the cell or byte limit.
  const budget = FILE_CLI_BYTES - Buffer.byteLength(fileCliJson(page(toRow, end.row, end.column, true))) - 8
  let bytes = 0, clipped = false
  for (let index = lowerRow(sheet.ordered, query.row); index < sheet.ordered.length; index++) {
    const { row, column, cell } = sheet.ordered[index]
    if (row > toRow) break
    if (column < (row === query.row ? query.column : start.column) || column > end.column) continue
    const item = xlsxItem(query.sheet, row, cell)
    bytes += Buffer.byteLength(fileJsonString(item)) + 1
    if (items.length >= XLSX_PAGE_CELLS || bytes > budget) return page(row, row, column, true)
    items.push(item)
    clipped ||= item.truncated
  }
  if (sheet.nextCell) {
    const next = xlsxPoint(sheet.nextCell)
    const last = sheet.ordered.at(-1)
    if (!next || next.row < query.row || next.row > toRow || next.column < start.column || next.column > end.column ||
        (next.row === query.row && next.column <= query.column) ||
        (last && (next.row < last.row || (next.row === last.row && next.column <= last.column))))
      return fileCliError('file_extraction_failed')
    return page(next.row, next.row, next.column, true)
  }
  return page(toRow, toRow + 1, start.column, clipped)
}

export function publicCard(node: Node, { format, status, revision }: FileState): FileCliCard {
  return { nodeId: node.nodeId, title: node.title, format, status, revision }
}

function safeEnd(text: string, offset: number, end: number): number {
  const last = text.charCodeAt(end - 1), next = text.charCodeAt(end)
  return end > offset && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? end - 1 : end
}

function readPage(revision: ExtractionRevision, doc: ExtractedText, query: FileReadQuery, cursor: (query: FileReadQuery) => string): FileCliResult {
  const total = doc.units.length, isPdf = revision.format === 'pdf'
  const items: FileReadItem[] = []
  const base = { ok: true, untrusted: true, revision: revision.hash, total, items } as const
  if (isPdf && doc.noText) return { ...base, status: 'no_text', cursor: null, truncated: false }
  if (query.from > Math.max(1, total)) return fileCliError('file_range_invalid')
  const page = (from: number, offset: number, truncated: boolean): FileCliResult => ({
    ...base, status: 'ready', truncated, cursor: from <= total ? cursor({ ...query, from, offset }) : null
  })
  const stop = Math.min(query.from + query.limit, total + 1)
  for (let number = query.from; number < stop; number++) {
    const text = doc.units[number - 1], offset = number === query.from ? query.offset : 0
    const path = doc.anchors?.[number - 1]
    const unit = anchorUnit(revision.format, path)
    // A unit's objects go with the piece that starts it, never again with the rest of a long one.
    let found = offset ? undefined : doc.objects?.get(number)
    const item = (end: number): FileReadItem => {
      const anchor: FileAnchor = { unit, number, offset, quote: text.slice(offset, safeEnd(text, offset, Math.min(offset + 160, end))), ...(path ? { path } : {}) }
      return { anchor, anchor64: encodeFileAnchor(anchor), text: text.slice(offset, end),
        ...(found?.objects.length ? { objects: found.objects } : {}), ...(found?.truncated ? { objectsTruncated: true } : {}) }
    }
    // Validated at extraction too: objects that do not leave room for text in a response would stall the cursor here.
    if (found && fileObjectBytes(found.objects) > FILE_OBJECTS_BYTES) found = { objects: [], truncated: true }
    if (text.length - offset <= FILE_CLI_BYTES) {
      items.push(item(text.length))
      // Reserve byte space for the truncation flag if another item will be attempted.
      if (fits(page(number + 1, 0, false))) continue
      items.pop()
    }
    let low = offset + 1, high = Math.min(text.length - 1, offset + FILE_CLI_BYTES), best = offset
    while (low <= high) {
      const middle = (low + high) >>> 1
      const end = safeEnd(text, offset, middle)
      items.push(item(end))
      const fitsPrefix = fits(page(number, end, true))
      items.pop()
      if (fitsPrefix) { best = end; low = middle + 1 }
      else high = middle - 1
    }
    if (best > offset) items.push(item(best))
    return page(number, best, true)
  }
  return page(stop, 0, false)
}
