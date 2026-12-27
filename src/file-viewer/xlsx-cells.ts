// XLSX in the File card (F6): what the grid's page, its worker and the card share about cells, without SheetJS (the
// card imports this; SheetJS stays in the isolated page's worker). A1 addresses, the model the worker hands the page,
// and how a value the file saved is said the way Excel in Portuguese (Brazil) says it.

export const MAX_ROWS = 1_048_576, MAX_COLUMNS = 16_384

// Column letters of a 0-based column (0 → A, 26 → AA).
export function columnName(column: number): string {
  let name = ''
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}
export const cellName = (row: number, column: number) => `${columnName(column)}${row + 1}`
// A plain A1 address (no $, no sheet) as 0-based row and column; null outside the sheet's limits.
export function parseCell(address: string): { row: number; column: number } | null {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address)
  if (!match) return null
  let column = 0
  for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64
  const row = Number(match[2])
  return row <= MAX_ROWS && column <= MAX_COLUMNS ? { row: row - 1, column: column - 1 } : null
}
// "Aba!A1" as main and the CLI write a cell's place (contrato 6.6, F6), split at the last "!" (a sheet name has none).
export function parseSheetCell(path: string): { sheet: string; cell: string } | null {
  const at = path.lastIndexOf('!')
  if (at < 1) return null
  const sheet = path.slice(0, at), cell = path.slice(at + 1)
  return parseCell(cell) ? { sheet, cell } : null
}
// A sheet!cell label that fits `max` characters: the sheet name is shortened with an ellipsis, the cell never is.
export function placeLabel(sheet: string, cell: string, max = 40): string {
  const room = max - cell.length - 1
  return `${sheet.length > room ? sheet.slice(0, Math.max(1, room - 1)) + '…' : sheet}!${cell}`
}

// What the worker sends the page for each non-empty cell.
export type GridCell = {
  // The text the grid shows: the saved value in its number format, said as Excel in pt-BR says it.
  text: string
  kind: 'n' | 's' | 'b' | 'e' | 'd'
  // The formula as saved (without "="), and the range of the array formula it belongs to.
  formula?: string
  array?: string
  // The value saved for the formula's last calculation, as a plain value (8550, not R$ 8.550,00); absent with a formula
  // means the file saved no value ("sem valor salvo": Excel calculates it on opening).
  raw?: string
  missing?: true
  // A hyperlink's destination: shown, never followed.
  link?: string
  // The color the number format asks for ([Red]).
  ink?: string
  // Where the format fills the cell's width ("R$" at the left, the number at the right), as an index in the text.
  split?: number
  // The shared string's XML when it has runs with formats of their own (xlsx-styles.ts reads it).
  rich?: string
  // The number itself, only on sheets with conditional formats and in workbooks with charts.
  v?: number
}
// A color as an element of the file writes it, not resolved.
export type RawColor = { rgb?: string; theme?: string; indexed?: string; tint?: string }
export type GridSheet = {
  name: string
  // The sheet's part in the package, for its drawings (xlsx-drawings.ts).
  path: string
  // 0 visible, 1 hidden, 2 very hidden (only VBA shows it in Excel).
  hidden: 0 | 1 | 2
  // The grid drawn: the used range plus a margin.
  rows: number
  columns: number
  // Set when the preview stopped before the sheet's end: its real last row and column (1-based counts).
  cut: { rows: number; columns: number } | null
  // Pixel sizes that differ from the default; hidden rows and columns have 0.
  columnPx: Record<number, number>
  rowPx: Record<number, number>
  defaultColumnPx: number
  defaultRowPx: number
  data: (Record<number, GridCell> | null)[]
  merges: [number, number, number, number][]
  gridLines: boolean
  // What the grid does not draw on this sheet (validation lists, some charts...), in words.
  leftOut: string[]
  // Which cell format (index in cellXfs) each cell has, see styleAt; and the formats of whole columns, [first, last, format].
  styles?: SheetStyles
  columnStyles?: [number, number, number][]
  // Rows and columns that stay in place, counted from the sheet's start.
  frozen?: { rows: number; columns: number }
  // The sheet's conditional formats, as a small document of their own (xlsx-conditional.ts reads it).
  rules?: string
  // The tab's color, and the header row of the sheet's own filter ([row, first column, last column]).
  tab?: RawColor
  filter?: [number, number, number]
}
// The formats of a sheet's cells in two flat arrays, small to keep and quick to send: `rows` says where a row's entry
// starts in `runs` (0: the row says nothing), and an entry is the row's own format (NO_STYLE without one), how many runs
// it has, and each run of cells with one format as first column, last column, format. Equal rows share an entry.
export type SheetStyles = { rows: Uint32Array; runs: Uint16Array }
export const NO_STYLE = 65_535
// The format of a cell: its own, else its row's, else its column's.
export function styleAt(sheet: Pick<GridSheet, 'styles' | 'columnStyles'>, row: number, column: number): number {
  const at = sheet.styles?.rows[row]
  if (at) {
    const runs = sheet.styles!.runs
    let low = 0, high = runs[at + 1] - 1
    while (low <= high) {
      const middle = (low + high) >> 1, run = at + 2 + middle * 3
      if (column < runs[run]) high = middle - 1
      else if (column > runs[run + 1]) low = middle + 1
      else return runs[run + 2]
    }
    if (runs[at] !== NO_STYLE) return runs[at]
  }
  return sheet.columnStyles?.find(([first, last]) => column >= first && column <= last)?.[2] ?? 0
}
// recalculates: the workbook asks Excel to recalculate everything on opening (calcPr fullCalcOnLoad or forceFullCalc,
// as an agent's proposal does), so formulas' saved values may be out of date. active: the sheet Excel opens on (0-based).
// formats: the number format of each cell format (see styleAt), only in workbooks with charts (xlsx-refs.ts).
export type GridBook = { sheets: GridSheet[]; cells: number; capped: boolean; recalculates?: boolean; active?: number; formats?: string[] }

// How Excel in Portuguese (Brazil) says a saved value: SheetJS formats in en-US ("4,500.00", "TRUE", "#N/A"). Numbers
// swap the separators (not dates: their separators are the format's own), booleans and error codes are translated.
export const BOOLEAN = { true: 'VERDADEIRO', false: 'FALSO' }
const ERRORS: Record<string, string> = {
  '#N/A': '#N/D', '#VALUE!': '#VALOR!', '#NAME?': '#NOME?', '#NUM!': '#NÚM!', '#NULL!': '#NULO!',
  '#DIV/0!': '#DIV/0!', '#REF!': '#REF!', '#GETTING_DATA': '#OBTENDO_DADOS', '#SPILL!': '#DESPEJAR!', '#CALC!': '#CALC!'
}
export const errorText = (code: string) => ERRORS[code] ?? code
export const swapSeparators = (text: string) => text.replace(/[.,]/g, char => char === '.' ? ',' : '.')
// The pt-BR form of a built-in date format SheetJS names in en-US (Excel shows the system's short date).
export function localFormat(format: string): string {
  // Excel's limit for a format; a longer one is not Excel's and would be read again for every cell.
  if (format.length > 255) return 'General'
  if (format === 'm/d/yy') return 'dd/mm/yyyy'
  if (format === 'm/d/yy h:mm') return 'dd/mm/yyyy hh:mm'
  return format
}
// A format SheetJS refuses for a bare literal letter (Google Sheets writes "R$ #,##0.00", Excel shows it): the letter it
// names is escaped and the format tried again.
export function escapeLiteral(format: string, char: string): string {
  let out = '', quoted = false, bracket = false
  for (let i = 0; i < format.length; i++) {
    const c = format[i]
    if (c === '\\' && !quoted) { out += c + (format[i + 1] ?? ''); i++; continue }
    if (c === '"') quoted = !quoted
    else if (!quoted && c === '[') bracket = true
    else if (!quoted && c === ']') bracket = false
    out += !quoted && !bracket && c === char ? '\\' + c : c
  }
  return out
}

// Excel's old palette, for the colors a file names by index (0 to 63; 0 to 7 repeat 8 to 15).
const BASIC = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF'
export const PALETTE: readonly string[] = `${BASIC} ${BASIC} 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333`.split(' ')
const NAMED: Record<string, string> = { black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#00FF00', blue: '#0000FF', yellow: '#FFFF00', magenta: '#FF00FF', cyan: '#00FFFF' }
const INK = /\[(?:(black|white|red|green|blue|yellow|magenta|cyan)|color ?(\d{1,2}))\]/i
const holds = (value: number, [, sign, limit]: RegExpExecArray) => {
  const other = Number(limit)
  return sign === '=' ? value === other : sign === '<>' ? value !== other : sign === '>' ? value > other : sign === '<' ? value < other : sign === '>=' ? value >= other : value <= other
}
// The color a number format gives a value ([Red] in the section the value falls in).
export function numberInk(format: string, value: number): string | undefined {
  if (!INK.test(format)) return undefined
  const sections = format.replace(/"[^"]*"|\\./g, '').split(';').slice(0, 3)
  const tests = sections.map(section => /\[(<>|<=|>=|[=<>])(-?\d+(?:\.\d+)?)\]/.exec(section))
  const at = tests.some(Boolean) ? tests.findIndex((test, i) => test ? holds(value, test) : i > 0)
    : value < 0 && sections.length > 1 ? 1 : value === 0 && sections.length > 2 ? 2 : 0
  const [, name, index] = INK.exec(sections[at] ?? '') ?? []
  return name ? NAMED[name.toLowerCase()] : index && PALETTE[Number(index) + 7] ? `#${PALETTE[Number(index) + 7]}` : undefined
}

// Pixels of an Excel column width in characters (the Calibri 11 maximum digit width, 7 px), as Excel computes it.
export const columnPx = (width: number) => Math.max(0, Math.trunc(((256 * width + Math.trunc(128 / 7)) / 256) * 7))
// Pixels of a row height in points.
export const rowPx = (points: number) => Math.max(0, Math.round(points * 96 / 72))
export const DEFAULT_COLUMN_PX = 64, DEFAULT_ROW_PX = 20
