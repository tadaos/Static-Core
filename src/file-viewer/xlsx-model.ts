// XLSX in the File card (F6): the workbook SheetJS read (in the page's worker) as the grid's model. Only saved values:
// SheetJS never calculates and nothing here does; a formula keeps its text and the value the file saved, or says the
// file saved none. Number formats are applied as saved and said in pt-BR (xlsx-cells.ts). Sizes, merges, which format
// each cell has (xlsx-scan.ts; the page reads the formats themselves, xlsx-styles.ts) and what the grid leaves out come
// from the sheet's parts, read as text (a worker has no DOMParser).
import { CFB, read, SSF, utils, type CellObject, type ParsingOptions, type WorkBook, type WorkSheet } from 'xlsx'
import {
  BOOLEAN, DEFAULT_COLUMN_PX, DEFAULT_ROW_PX, MAX_COLUMNS, MAX_ROWS, columnPx, errorText, escapeLiteral, localFormat, numberInk, parseCell, rowPx, swapSeparators,
  type GridBook, type GridCell, type GridSheet
} from './xlsx-cells'
import { attribute, columnFormats, conditionalXml, encode, rawColor, scanCells } from './xlsx-scan'

// What the first read takes, so a large workbook shows soon: rows per sheet, cells in all. The sheets it stops in are
// read again whole in the background (xlsx-worker.ts), up to FULL_CELL_CAP cells, the memory the page can hold.
export const ROW_CAP = 100_000, CELL_CAP = 1_000_000, FULL_CELL_CAP = 3_000_000, MERGE_CAP = 50_000, TEXT_CAP = 32_767, LINK_CAP = 2048
// Margin of empty rows and columns after the used range, as a sheet looks in Excel.
const MARGIN_ROWS = 20, MARGIN_COLUMNS = 5

// The options the worker reads with: one workbook in memory, formulas and formats kept, sizes, no macros,
// the parts kept to read what SheetJS does not say.
export const READ_OPTIONS = {
  type: 'array', dense: true, cellFormula: true, cellNF: true, cellStyles: true, cellHTML: false, cellText: true, cellDates: false,
  // Stubs: without them SheetJS drops a cell that has a formula and no saved value (it comes as t:'z' with a made-up
  // v:0). cellStyles: the sizes of rows and columns.
  bookVBA: false, bookFiles: true, bookDeps: false, sheetStubs: true, sheetRows: ROW_CAP + 1, WTF: false
} as const

// A number in its saved format, said in pt-BR; General when SheetJS cannot use the format.
export function formatNumber(value: number, format: string | undefined, date1904: boolean): string {
  let code = localFormat(format ?? 'General')
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const text = SSF.format(code, value, { date1904 })
      return SSF.is_date(code) ? text : swapSeparators(text)
    } catch (error) {
      const char = /unrecognized character (.)/.exec(error instanceof Error ? error.message : '')?.[1]
      // SheetJS fails on dots between date parts (dd.mm.yyyy, common in Europe): they are literal there.
      if (!char && /[dmy]/i.test(code) && /(?<!["\\])\.(?![0#?])/.test(code)) { code = code.replace(/(?<!["\\])\.(?![0#?])/g, '"."'); continue }
      if (!char || /[\\"]/.test(char)) break
      const next = escapeLiteral(code, char)
      if (next === code) break
      code = next
    }
  }
  return swapSeparators(SSF.format('General', value))
}

// A saved value as a plain value (no format), for the formula bar's "valor salvo".
function plain(cell: CellObject): string {
  if (cell.t === 'n') return swapSeparators(String(cell.v))
  if (cell.t === 'b') return cell.v ? BOOLEAN.true : BOOLEAN.false
  if (cell.t === 'e') return errorText(cell.w ?? '#N/A')
  return String(cell.v ?? '')
}
// Marks where a format fills the cell's width ("* "), so the page can put each part at its side.
const FILLED = '\ue000', FILL = /("[^"]*"|\\.|_.)|\*./g
// The XML of a shared string's runs is kept up to this size; a longer one shows with the cell's format only.
const RICH_CHARS = 20_000
// One cell as the grid shows it; null for a cell with nothing to show.
export function gridCell(cell: CellObject, origin: (range: string) => string | undefined, date1904: boolean): GridCell | null {
  const formula = typeof cell.f === 'string' && cell.f ? cell.f : undefined
  const array = typeof cell.F === 'string' ? cell.F : undefined
  const hasFormula = !!formula || !!array
  if (!hasFormula && (cell.t === 'z' || cell.v === undefined)) return null
  // A stub with a formula is a formula the file saved no value for (its v:0 is SheetJS's, not the file's).
  const missing = hasFormula && (cell.t === 'z' || cell.v === undefined)
  const kind = cell.t === 'z' ? 'n' : cell.t
  let text = '', split = -1, ink: string | undefined
  if (!missing) {
    if (cell.t === 'n') {
      const format = cell.z === undefined ? undefined : String(cell.z)
      text = formatNumber(cell.v as number, format?.includes('*') ? format.replace(FILL, (_, kept?: string) => kept ?? `"${FILLED}"`) : format, date1904)
      split = text.indexOf(FILLED)
      if (split !== -1) text = text.replace(FILLED, '')
      ink = format && numberInk(format, cell.v as number)
    } else if (cell.t === 'd') text = cell.w ?? String(cell.v)
    else text = plain(cell)
  }
  const out: GridCell = { text: text.slice(0, TEXT_CAP), kind }
  if (split > 0 && out.text.slice(0, split).trim()) out.split = split
  if (ink) out.ink = ink
  if (cell.t === 's' && typeof cell.r === 'string' && cell.r.length <= RICH_CHARS && /<rPr[ >]/.test(cell.r)) out.rich = cell.r
  if (hasFormula) {
    const own = formula ?? (array ? origin(array) : undefined)
    if (own) out.formula = own.slice(0, TEXT_CAP)
    if (array) out.array = array
    if (missing) out.missing = true
    else out.raw = plain(cell).slice(0, TEXT_CAP)
  } else if (cell.t === 'n' && !SSF.is_date(localFormat(String(cell.z ?? 'General')))) {
    // A formatted number's plain value, as Excel's formula bar shows it (4500 for R$ 4.500,00); dates show as formatted.
    const value = plain(cell)
    if (value !== text) out.raw = value
  }
  const target = cell.l?.Target
  if (typeof target === 'string' && target) out.link = target.slice(0, LINK_CAP)
  return out
}

const decoder = new TextDecoder()
type Part = { content?: Uint8Array | ArrayLike<number> | string }
// A part of the package as text (the head only, when a sheet can be large).
function partText(book: WorkBook, path: string, head?: number): string {
  const part = (book as WorkBook & { files?: Record<string, Part> }).files?.[path]
  const content = part?.content
  if (content === undefined) return ''
  if (typeof content === 'string') return head ? content.slice(0, head) : content
  const bytes = content instanceof Uint8Array ? content : Uint8Array.from(content as ArrayLike<number>)
  return decoder.decode(head ? bytes.subarray(0, head) : bytes)
}
function partBytes(book: WorkBook, path: string): Uint8Array {
  const content = (book as WorkBook & { files?: Record<string, Part> }).files?.[path]?.content ?? ''
  return typeof content === 'string' ? encode(content) : content instanceof Uint8Array ? content : Uint8Array.from(content)
}
// Whether a part's bytes contain an ASCII tag, without decoding a large sheet.
function bytesHave(bytes: Uint8Array, needle: string): boolean {
  const first = needle.charCodeAt(0)
  outer: for (let at = bytes.indexOf(first); at !== -1; at = bytes.indexOf(first, at + 1)) {
    for (let i = 1; i < needle.length; i++) if (bytes[at + i] !== needle.charCodeAt(i)) continue outer
    return true
  }
  return false
}
// The relationships of a part: id → [type, target resolved against the part's folder].
export function relationships(text: string, folder: string): Map<string, { type: string; target: string; external: boolean }> {
  const out = new Map<string, { type: string; target: string; external: boolean }>()
  for (const [tag] of text.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attribute(tag, 'Id'), type = attribute(tag, 'Type') ?? '', target = attribute(tag, 'Target') ?? ''
    if (!id) continue
    const external = attribute(tag, 'TargetMode') === 'External'
    out.set(id, { type, target: external ? target : resolve(folder, target), external })
  }
  return out
}
function resolve(folder: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : `${folder}/${target}`).split('/')
  const out: string[] = []
  for (const part of parts) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part) }
  return out.join('/')
}

// The rows and columns of frozen panes, counted from the sheet's start: a sheet scrolled when it was frozen keeps the
// ones above its first visible cell out of reach in Excel; here they are part of the frozen area.
function frozenPane(head: string, view: string): { rows: number; columns: number } | undefined {
  const pane = /<(?:\w+:)?pane\b[^>]*>/.exec(head)?.[0] ?? ''
  if (!/\sstate="frozen/.test(pane)) return undefined
  const first = parseCell(attribute(view, 'topLeftCell') ?? '') ?? { row: 0, column: 0 }
  const count = (name: string, from: number, most: number) => { const value = Math.trunc(Number(attribute(pane, name) ?? 0)); return value > 0 ? Math.min(most, from + value) : 0 }
  const rows = count('ySplit', first.row, MAX_ROWS), columns = count('xSplit', first.column, MAX_COLUMNS)
  return rows || columns ? { rows, columns } : undefined
}
// What the sheet's own XML says that SheetJS does not: default sizes, the grid lines, frozen panes and the tab's color
// (sheetFormatPr, sheetView, sheetPr).
export function sheetHead(head: string): Pick<GridSheet, 'defaultColumnPx' | 'defaultRowPx' | 'gridLines' | 'frozen' | 'tab'> {
  const format = /<(?:\w+:)?sheetFormatPr\b[^>]*>/.exec(head)?.[0] ?? ''
  const view = /<(?:\w+:)?sheetView\b[^>]*>/.exec(head)?.[0] ?? ''
  const width = Number(attribute(format, 'defaultColWidth')), base = Number(attribute(format, 'baseColWidth') ?? 8)
  const height = Number(attribute(format, 'defaultRowHeight'))
  const frozen = frozenPane(head, view), tab = rawColor(/<(?:\w+:)?tabColor\b[^>]*>/.exec(head)?.[0])
  return {
    // Without a default width, Excel's is the base width (8 digits) plus padding, rounded up to 8 px: 64 px.
    defaultColumnPx: width > 0 ? columnPx(width) : base > 0 ? Math.ceil((base * 7 + 5) / 8) * 8 : DEFAULT_COLUMN_PX,
    defaultRowPx: height > 0 ? rowPx(height) : DEFAULT_ROW_PX,
    gridLines: attribute(view, 'showGridLines') !== '0' && attribute(view, 'showGridLines') !== 'false',
    ...(frozen ? { frozen } : {}), ...(tab ? { tab } : {})
  }
}

// The path of each sheet's part, from the workbook's relationships (in the workbook's order).
function sheetPaths(book: WorkBook): string[] {
  const rels = relationships(partText(book, 'xl/_rels/workbook.xml.rels'), 'xl')
  return (book.Workbook?.Sheets ?? []).map(sheet => rels.get((sheet as { id?: string }).id ?? '')?.target ?? '')
}

// The cell formats (indexes in cellXfs) that can make a row taller: the ones that wrap their text or whose font is
// larger than the workbook's normal one, the first (`size` is how many times larger).
export type Tall = { wrap: boolean; size: number }
export function tallFormats(styles: string): Map<number, Tall> {
  const block = (name: string) => new RegExp(`<(?:\\w+:)?${name}\\b[\\s\\S]*?</(?:\\w+:)?${name}>`).exec(styles)?.[0] ?? ''
  const sizes = [...block('fonts').matchAll(/<(?:\w+:)?font\b(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/(?:\w+:)?font>)/g)].map(([, body]) => Number(/<(?:\w+:)?sz\s[^>]*?val="([\d.]+)"/.exec(body ?? '')?.[1] ?? 11))
  const out = new Map<number, Tall>()
  let index = 0
  for (const [tag, body] of block('cellXfs').matchAll(/<(?:\w+:)?xf\b(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/(?:\w+:)?xf>)/g)) {
    const wrap = /\swrapText="(?:1|true)"/.test(body ?? ''), size = Math.min(409, sizes[Number(attribute(tag, 'fontId') ?? 0)] || 11) / Math.max(1, sizes[0] || 11)
    if (wrap || size > 1) out.set(index, { wrap, size: Math.max(1, size) })
    index++
  }
  return out
}
// Gives a row with no saved height the room its tallest cell needs, as Excel does on opening: the lines of a text that
// wraps, a larger font (a merged cell never makes its row taller).
function growRow(sheet: GridSheet, row: number, column: number, { wrap, size }: Tall) {
  const cell = sheet.data[row]?.[column]
  if (!cell?.text) return
  let lines = 1
  if (wrap && cell.kind === 's') {
    const room = Math.max(1, Math.floor(((sheet.columnPx[column] ?? sheet.defaultColumnPx) - 6) / (7 * size)))
    lines = cell.text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / room)), 0)
  }
  const need = Math.min(546, Math.ceil(lines * sheet.defaultRowPx * size))
  if (need > (sheet.rowPx[row] ?? sheet.defaultRowPx)) sheet.rowPx[row] = need
}

// All the text of the model: each cell carries its own copy to the page, and a small file can repeat one long shared
// string in every cell.
const BOOK_CHARS = 64_000_000
const charsOf = (cell: GridCell) => cell.text.length + (cell.raw?.length ?? 0) + (cell.formula?.length ?? 0) + (cell.link?.length ?? 0) + (cell.rich?.length ?? 0)

// The merges in row order, without the ones that overlap an earlier one (never in a valid file; thousands of them on
// the same cells would be drawn all at once), up to MERGE_CAP.
export function cleanMerges(merges: GridSheet['merges']): GridSheet['merges'] {
  // The last row taken in each column.
  const taken = new Int32Array(MAX_COLUMNS).fill(-1), out: GridSheet['merges'] = []
  for (const merge of [...merges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (out.length === MERGE_CAP) break
    const [top, left, bottom, right] = merge
    if (taken.subarray(left, right + 1).some(row => row >= top)) continue
    taken.fill(bottom, left, right + 1)
    out.push(merge)
  }
  return out
}

// The number format of each cell format, from SheetJS's own reading of styles.xml; one longer than Excel allows is General.
function numberFormats(book: WorkBook): string[] {
  const styles = (book as WorkBook & { Styles?: { CellXf?: { numFmtId?: number }[]; NumberFmt?: Record<number, string> } }).Styles
  return (styles?.CellXf ?? []).map(({ numFmtId = 0 }) => { const format = styles?.NumberFmt?.[numFmtId]; return typeof format === 'string' && format.length <= 255 ? format : 'General' })
}
// SheetJS stops at a theme with no fonts or effects, or with fewer colors than the styles name, and takes from the theme
// only colors nobody uses (the page reads the theme itself): such a workbook is read again as one with no theme.
export function readWorkbook(bytes: Uint8Array, options: ParsingOptions): WorkBook {
  try { return read(bytes, { ...options }) } catch (error) {
    const zip = CFB.read(bytes, { type: 'buffer' }), types = CFB.find(zip, '/[Content_Types].xml')
    const text = types ? decoder.decode(Uint8Array.from(types.content)) : '', left = text.replace(/<(?:\w+:)?Override\b[^>]*\.theme\+xml[^>]*>/g, '')
    if (left === text) throw error
    types.content = encode(left); types.size = types.content.length
    return read(new Uint8Array(CFB.write(zip, { fileType: 'zip', type: 'buffer' })), { ...options })
  }
}

// rowCap: the sheetRows the workbook was read with, 0 for all of them.
export function buildBook(book: WorkBook, cellCap = CELL_CAP, rowCap = ROW_CAP + 1): GridBook {
  const date1904 = !!book.Workbook?.WBProps?.date1904
  const paths = sheetPaths(book), tall = tallFormats(partText(book, 'xl/styles.xml'))
  // A chart that saved no values takes them from the cells: their numbers and formats go to the page too.
  const charts = Object.keys((book as WorkBook & { files?: object }).files ?? {}).some(name => /chart[^/]*\.xml$/i.test(name)), formats = charts ? numberFormats(book) : []
  const sheets: GridSheet[] = []
  let cells = 0, chars = 0, capped = false
  book.SheetNames.forEach((name, index) => {
    const sheet = book.Sheets[name] as WorkSheet | undefined
    const hidden = (book.Workbook?.Sheets?.[index]?.Hidden ?? 0) as 0 | 1 | 2
    const path = paths[index] ?? ''
    const bytes = path ? partBytes(book, path) : new Uint8Array(), rules = bytesHave(bytes, 'conditionalFormatting') ? conditionalXml(bytes) : null
    // What the grid leaves out: validation lists here; the page adds the charts shown as text, the conditional formats
    // it does not evaluate and the table styles it does not know (xlsx-view.ts).
    const model: GridSheet = {
      name, path, hidden, rows: 0, columns: 0, cut: null, columnPx: {}, rowPx: {}, data: [], merges: [], ...sheetHead(path ? partText(book, path, 16384) : ''),
      leftOut: [...(bytesHave(bytes, 'dataValidations') ? ['listas de validação'] : []), ...(rules?.cut ? ['parte da formatação condicional (limite da prévia)'] : [])],
      ...(rules?.xml ? { rules: rules.xml } : {})
    }
    sheets.push(model)
    if (!sheet) return
    const range = sheet['!ref'] ? utils.decode_range(sheet['!ref']) : null
    const full = sheet['!fullref'] ? utils.decode_range(sheet['!fullref']) : range
    const rows = sheet['!data'] as (CellObject[] | undefined)[] | undefined
    const origin = (array: string) => { const start = utils.decode_range(array).s; return rows?.[start.r]?.[start.c]?.f as string | undefined }
    let lastRow = range ? range.e.r : -1
    if (rows && range) {
      for (let r = range.s.r; r <= range.e.r; r++) {
        const row = rows[r]
        if (!row) continue
        if (capped) { lastRow = r - 1; break }
        let out: Record<number, GridCell> | null = null
        for (let c = range.s.c; c <= Math.min(range.e.c, row.length - 1); c++) {
          const cell = row[c]
          if (!cell) continue
          const shown = gridCell(cell, origin, date1904)
          if (!shown) continue
          if ((model.rules || charts) && cell.t === 'n' && !shown.missing) shown.v = cell.v as number
          ;(out ??= {})[c] = shown
          cells++; chars += charsOf(shown)
          if (chars >= BOOK_CHARS) break
        }
        model.data[r] = out
        if (cells >= cellCap || chars >= BOOK_CHARS) { capped = true; lastRow = r }
      }
    }
    const usedRows = Math.max(0, lastRow + 1), usedColumns = range ? range.e.c + 1 : 0
    model.rows = Math.min(MAX_ROWS, Math.max(usedRows + MARGIN_ROWS, 30))
    model.columns = Math.min(MAX_COLUMNS, Math.max(usedColumns + MARGIN_COLUMNS, 10))
    // Stopped before the end (rows past ROW_CAP, or the cells cap): the grid ends at the last row read, and says so.
    // Without the sheet's dimension in the file, a read that ended at the row cap does not know the last row.
    const unknown = !sheet['!fullref'] && !!range && range.e.r + 1 === rowCap
    if (full && (full.e.r + 1 > usedRows || unknown)) { model.cut = { rows: unknown ? usedRows : full.e.r + 1, columns: full.e.c + 1 }; model.rows = Math.max(1, usedRows) }
    for (const [i, column] of (sheet['!cols'] ?? []).entries()) {
      if (!column || i >= model.columns) continue
      if (column.hidden) model.columnPx[i] = 0
      else if (typeof column.width === 'number') model.columnPx[i] = columnPx(column.width)
    }
    for (const [i, row] of (sheet['!rows'] ?? []).entries()) {
      if (!row || i >= model.rows) continue
      if (row.hidden) model.rowPx[i] = 0
      else if (typeof row.hpt === 'number') model.rowPx[i] = rowPx(row.hpt)
    }
    const merges: GridSheet['merges'] = (sheet['!merges'] ?? []).filter(merge => merge.s.r < model.rows && merge.s.c < model.columns)
      .map(merge => [merge.s.r, merge.s.c, Math.min(merge.e.r, model.rows - 1), Math.min(merge.e.c, model.columns - 1)])
    model.merges = cleanMerges(merges)
    if (merges.length > MERGE_CAP) model.leftOut.push('parte das células mescladas (limite da prévia)')
    const filter = /^([A-Z]+\d+)(?::([A-Z]+\d+))?$/.exec(sheet['!autofilter']?.ref?.replaceAll('$', '') ?? ''), from = parseCell(filter?.[1] ?? ''), to = parseCell(filter?.[2] ?? '') ?? from
    if (from && to) model.filter = [from.row, from.column, to.column]
    if (!bytes.length) return
    const saved = new Set(Object.keys(model.rowPx).map(Number)), merged = new Set(model.merges.map(([row, column]) => `${row}:${column}`))
    const { styles, start, formatted } = scanCells(bytes, model.rows, (row, column, format) => {
      const grows = tall.get(format)
      if (grows && !saved.has(row) && !merged.has(`${row}:${column}`)) growRow(model, row, column, grows)
    })
    // The columns' formats come before the cells; a head larger than this is not Excel's.
    const columns = columnFormats(decoder.decode(bytes.subarray(0, Math.min(4_000_000, Math.max(0, start)))))
    if (columns.length) model.columnStyles = columns
    if (styles && (formatted || columns.length)) model.styles = styles
  })
  const workbook = partText(book, 'xl/workbook.xml')
  const calc = /<(?:\w+:)?calcPr\b[^>]*>/.exec(workbook)?.[0] ?? ''
  const recalculates = ['fullCalcOnLoad', 'forceFullCalc'].some(name => /^(?:1|true)$/.test(attribute(calc, name) ?? ''))
  const active = Number(attribute(/<(?:\w+:)?workbookView\b[^>]*>/.exec(workbook)?.[0] ?? '', 'activeTab') ?? 0)
  return { sheets, cells, capped, ...(formats.length ? { formats } : {}), ...(recalculates ? { recalculates } : {}), ...(Number.isInteger(active) && active > 0 && active < sheets.length ? { active } : {}) }
}
