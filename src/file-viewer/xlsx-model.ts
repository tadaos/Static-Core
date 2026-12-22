// XLSX in the File card (F6): the workbook SheetJS read (in the page's worker) as the grid's model. Only saved values:
// SheetJS never calculates and nothing here does; a formula keeps its text and the value the file saved, or says the
// file saved none. Number formats are applied as saved and said in pt-BR (xlsx-cells.ts). Sizes, merges, fills and
// what the grid leaves out come from the sheet's parts, read as text (a worker has no DOMParser).
import { SSF, utils, type CellObject, type WorkBook, type WorkSheet } from 'xlsx'
import {
  BOOLEAN, DEFAULT_COLUMN_PX, DEFAULT_ROW_PX, MAX_COLUMNS, MAX_ROWS, columnPx, errorText, escapeLiteral, localFormat, parseCell, rowPx, swapSeparators,
  type GridBook, type GridCell, type GridSheet
} from './xlsx-cells'

// What the first read takes, so a large workbook shows soon: rows per sheet, cells in all. The sheets it stops in are
// read again whole in the background (xlsx-worker.ts), up to FULL_CELL_CAP cells, the memory the page can hold.
export const ROW_CAP = 100_000, CELL_CAP = 1_000_000, FULL_CELL_CAP = 3_000_000, MERGE_CAP = 50_000, TEXT_CAP = 32_767, LINK_CAP = 2048
// Margin of empty rows and columns after the used range, as a sheet looks in Excel.
const MARGIN_ROWS = 20, MARGIN_COLUMNS = 5

// The options the worker reads with: one workbook in memory, formulas and formats kept, sizes and fills, no macros,
// the parts kept to read what SheetJS does not say.
export const READ_OPTIONS = {
  type: 'array', dense: true, cellFormula: true, cellNF: true, cellStyles: true, cellHTML: false, cellText: true, cellDates: false,
  // Stubs: without them SheetJS drops a cell that has a formula and no saved value (it comes as t:'z' with a made-up
  // v:0), and the fill of an empty styled cell.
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
// One cell as the grid shows it; null for a cell with nothing to show.
export function gridCell(cell: CellObject, origin: (range: string) => string | undefined, date1904: boolean): GridCell | null {
  const formula = typeof cell.f === 'string' && cell.f ? cell.f : undefined
  const array = typeof cell.F === 'string' ? cell.F : undefined
  const hasFormula = !!formula || !!array
  if (!hasFormula && (cell.t === 'z' || cell.v === undefined)) return null
  // A stub with a formula is a formula the file saved no value for (its v:0 is SheetJS's, not the file's).
  const missing = hasFormula && (cell.t === 'z' || cell.v === undefined)
  const kind = cell.t === 'z' ? 'n' : cell.t
  let text = ''
  if (!missing) {
    if (cell.t === 'n') text = formatNumber(cell.v as number, cell.z === undefined ? undefined : String(cell.z), date1904)
    else if (cell.t === 'd') text = cell.w ?? String(cell.v)
    else text = plain(cell)
  }
  const out: GridCell = { text: text.slice(0, TEXT_CAP), kind }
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
// A solid fill's color, #rrggbb; theme colors and patterns are not drawn.
export function fillColor(cell: CellObject): string | undefined {
  const style = cell.s as { patternType?: string; fgColor?: { rgb?: string } } | undefined
  const rgb = style?.patternType === 'solid' ? style.fgColor?.rgb : undefined
  return rgb && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(rgb) ? `#${rgb.slice(-6).toUpperCase()}` : undefined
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
// Whether a part's bytes contain an ASCII tag, without decoding a large sheet.
function partHas(book: WorkBook, path: string, needle: string): boolean {
  const content = (book as WorkBook & { files?: Record<string, Part> }).files?.[path]?.content
  if (content === undefined) return false
  if (typeof content === 'string') return content.includes(needle)
  const bytes = content instanceof Uint8Array ? content : Uint8Array.from(content as ArrayLike<number>)
  const first = needle.charCodeAt(0)
  outer: for (let at = bytes.indexOf(first); at !== -1; at = bytes.indexOf(first, at + 1)) {
    for (let i = 1; i < needle.length; i++) if (bytes[at + i] !== needle.charCodeAt(i)) continue outer
    return true
  }
  return false
}
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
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
const relsOf = (path: string) => { const at = path.lastIndexOf('/'); return `${path.slice(0, at)}/_rels/${path.slice(at + 1)}.rels` }
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

// What the sheet's own XML says that SheetJS does not: default sizes and the grid lines (sheetFormatPr, sheetView).
export function sheetHead(head: string): { defaultColumnPx: number; defaultRowPx: number; gridLines: boolean; frozen: boolean } {
  const format = /<(?:\w+:)?sheetFormatPr\b[^>]*>/.exec(head)?.[0] ?? ''
  const view = /<(?:\w+:)?sheetView\b[^>]*>/.exec(head)?.[0] ?? ''
  const width = Number(attribute(format, 'defaultColWidth')), base = Number(attribute(format, 'baseColWidth') ?? 8)
  const height = Number(attribute(format, 'defaultRowHeight'))
  return {
    // Without a default width, Excel's is the base width (8 digits) plus padding, rounded up to 8 px: 64 px.
    defaultColumnPx: width > 0 ? columnPx(width) : base > 0 ? Math.ceil((base * 7 + 5) / 8) * 8 : DEFAULT_COLUMN_PX,
    defaultRowPx: height > 0 ? rowPx(height) : DEFAULT_ROW_PX,
    gridLines: attribute(view, 'showGridLines') !== '0' && attribute(view, 'showGridLines') !== 'false',
    frozen: /<(?:\w+:)?pane\b[^>]*state="frozen/.test(head)
  }
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
// What the grid leaves out of a sheet: charts' drawing (xlsx-drawings.ts shows their data as text), comments,
// conditional formats, validation lists, frozen panes.
function leftOutOf(book: WorkBook, path: string, frozen: boolean): string[] {
  const out: string[] = []
  const rels = path ? relationships(partText(book, relsOf(path)), folderOf(path)) : new Map()
  let charts = 0, tables = 0, comments = false
  for (const rel of rels.values()) {
    if (rel.external) continue
    if (/\/drawing$/.test(rel.type)) {
      for (const inner of relationships(partText(book, relsOf(rel.target)), folderOf(rel.target)).values()) if (/\/chart$/.test(inner.type)) charts++
    } else if (/\/comments$/.test(rel.type) || /\/threadedComment$/.test(rel.type)) comments = true
    else if (/\/table$/.test(rel.type)) tables++
  }
  if (charts) out.push(`desenho de ${plural(charts, 'gráfico', 'gráficos')} (os dados aparecem como texto)`)
  if (tables) out.push(`${plural(tables, 'tabela formatada', 'tabelas formatadas')} (estilo e filtros)`)
  if (comments) out.push('comentários do Excel')
  if (path && partHas(book, path, 'conditionalFormatting')) out.push('formatação condicional')
  if (path && partHas(book, path, 'dataValidations')) out.push('listas de validação')
  if (frozen) out.push('painéis congelados')
  return out
}

// The path of each sheet's part, from the workbook's relationships (in the workbook's order).
function sheetPaths(book: WorkBook): string[] {
  const rels = relationships(partText(book, 'xl/_rels/workbook.xml.rels'), 'xl')
  return (book.Workbook?.Sheets ?? []).map(sheet => rels.get((sheet as { id?: string }).id ?? '')?.target ?? '')
}

// The cell formats (indexes in cellXfs) that wrap their text: SheetJS does not keep alignment.
export function wrapFormats(styles: string): Set<string> {
  const formats = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(styles)?.[0] ?? '', out = new Set<string>()
  let index = 0
  for (const [, body] of formats.matchAll(/<(?:\w+:)?xf\b(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/(?:\w+:)?xf>)/g)) {
    if (/\swrapText="(?:1|true)"/.test(body ?? '')) out.add(String(index))
    index++
  }
  return out
}
// Marks the text cells that wrap, and gives a row with no saved height the lines its longest one needs, as Excel does
// on opening (a merged cell never makes its row taller).
function wrapCells(xml: string, formats: Set<string>, sheet: GridSheet) {
  const saved = new Set(Object.keys(sheet.rowPx).map(Number))
  const merged = new Set(sheet.merges.map(([row, column]) => `${row}:${column}`))
  for (const [tag] of xml.matchAll(/<(?:\w+:)?c\s[^>]*>/g)) {
    if (!formats.has(attribute(tag, 's') ?? '')) continue
    const at = parseCell(attribute(tag, 'r') ?? ''), cell = at && sheet.data[at.row]?.[at.column]
    if (!cell || cell.kind !== 's' || !cell.text) continue
    cell.wrap = true
    if (saved.has(at.row) || merged.has(`${at.row}:${at.column}`)) continue
    const room = Math.max(1, Math.floor(((sheet.columnPx[at.column] ?? sheet.defaultColumnPx) - 6) / 7))
    const lines = cell.text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / room)), 0)
    if (lines > 1) sheet.rowPx[at.row] = Math.max(sheet.rowPx[at.row] ?? 0, Math.min(546, lines * sheet.defaultRowPx))
  }
}

// All the text of the model: each cell carries its own copy to the page, and a small file can repeat one long shared
// string in every cell.
const BOOK_CHARS = 64_000_000
const charsOf = (cell: GridCell) => cell.text.length + (cell.raw?.length ?? 0) + (cell.formula?.length ?? 0) + (cell.link?.length ?? 0)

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

// rowCap: the sheetRows the workbook was read with, 0 for all of them.
export function buildBook(book: WorkBook, cellCap = CELL_CAP, rowCap = ROW_CAP + 1): GridBook {
  const date1904 = !!book.Workbook?.WBProps?.date1904
  const paths = sheetPaths(book), wraps = wrapFormats(partText(book, 'xl/styles.xml'))
  const sheets: GridSheet[] = []
  let cells = 0, chars = 0, capped = false
  book.SheetNames.forEach((name, index) => {
    const sheet = book.Sheets[name] as WorkSheet | undefined
    const hidden = (book.Workbook?.Sheets?.[index]?.Hidden ?? 0) as 0 | 1 | 2
    const path = paths[index] ?? ''
    const head = sheetHead(path ? partText(book, path, 16384) : '')
    const model: GridSheet = {
      name, path, hidden, rows: 0, columns: 0, cut: null, columnPx: {}, rowPx: {}, defaultColumnPx: head.defaultColumnPx, defaultRowPx: head.defaultRowPx,
      data: [], merges: [], gridLines: head.gridLines, leftOut: leftOutOf(book, path, head.frozen)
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
          const fill = fillColor(cell)
          // An empty cell is kept only for its fill (a styled stub).
          const shown = gridCell(cell, origin, date1904) ?? (fill ? { text: '', kind: 's' as const } : null)
          if (!shown) continue
          ;(out ??= {})[c] = fill ? Object.assign(shown, { fill }) : shown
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
    if (wraps.size && path) wrapCells(partText(book, path), wraps, model)
  })
  const workbook = partText(book, 'xl/workbook.xml')
  const calc = /<(?:\w+:)?calcPr\b[^>]*>/.exec(workbook)?.[0] ?? ''
  const recalculates = ['fullCalcOnLoad', 'forceFullCalc'].some(name => /^(?:1|true)$/.test(attribute(calc, name) ?? ''))
  const active = Number(attribute(/<(?:\w+:)?workbookView\b[^>]*>/.exec(workbook)?.[0] ?? '', 'activeTab') ?? 0)
  return { sheets, cells, capped, ...(recalculates ? { recalculates } : {}), ...(Number.isInteger(active) && active > 0 && active < sheets.length ? { active } : {}) }
}
