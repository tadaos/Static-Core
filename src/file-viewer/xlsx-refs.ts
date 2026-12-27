// The cells a chart's reference names ('Página1'!$I$9:$I$16), read from the grid's model: what a chart saved without its
// values (Google Sheets, openpyxl) is drawn with. Only cells of the workbook itself: a defined name, another workbook
// or a sheet that is not there resolve to nothing, and the chart stays as text.
import { MAX_EACH, type Resolve, type Saved } from './chart'
import { MAX_COLUMNS, MAX_ROWS, parseCell, styleAt, type GridBook } from './xlsx-cells'

// First row, first column, last row, last column, 0-based.
export type Area = { sheet: string; range: [number, number, number, number] }
const MAX_REFERENCE = 8192
// Cells looked at for one reference, and for all the charts of a workbook (a small file can ask for the same column
// thousands of times).
const MAX_CELLS = 200_000, MAX_READ = 3_000_000

// The areas of a reference, in order; null for anything that is not a cell, a range or a list of them with their sheet.
export function parseReference(formula: string): Area[] | null {
  let text = formula.length > MAX_REFERENCE ? '' : formula.trim()
  if (text.startsWith('(') && text.endsWith(')')) text = text.slice(1, -1)
  const next = /\s*(?:'((?:[^']|'')+)'|([^\s'!,:()[\]]+))!(\$?[A-Z]+\$?\d+)(?::(\$?[A-Z]+\$?\d+))?\s*(,|$)/iy, areas: Area[] = []
  for (;;) {
    const [, quoted, bare, first, last = first, end] = next.exec(text) ?? []
    if (!first) return null
    const [from, to] = [first, last].map(address => parseCell(address.replaceAll('$', '').toUpperCase()))
    if (!from || !to) return null
    areas.push({ sheet: quoted?.replaceAll("''", "'") ?? bare, range: [Math.min(from.row, to.row), Math.min(from.column, to.column), Math.max(from.row, to.row), Math.max(from.column, to.column)] })
    if (!end) return areas
  }
}

// `waits`: a reference reached rows of a sheet that the first read cut, so it may resolve once the rest is read.
export function resolver(book: GridBook): { resolve: Resolve; waits: boolean } {
  let left = MAX_READ
  const out = { waits: false, resolve(formula: string, visible: boolean): Saved | null {
    const areas = parseReference(formula)?.map(({ sheet, range }) => ({ range, sheet: book.sheets.find(item => item.name.toLowerCase() === sheet.toLowerCase()) }))
    if (!areas) return null
    let size = 0
    for (const { sheet, range: [top, , bottom] } of areas) {
      if (!sheet) return null
      if (sheet.cut && bottom >= sheet.rows && top < sheet.cut.rows) { out.waits = true; return null }
    }
    for (const { range: [top, first, bottom, last] } of areas) size += (bottom - top + 1) * (last - first + 1)
    // A range larger than a real chart's ends where its sheet does.
    const whole = size <= MAX_EACH
    const cut = areas.map(({ sheet, range: [top, first, bottom, last] }) => ({ sheet: sheet!, top, first, bottom: Math.min(bottom, whole ? MAX_ROWS : sheet!.data.length - 1), last: Math.min(last, whole ? MAX_COLUMNS : sheet!.columns - 1) }))
    const cost = cut.reduce((sum, { top, first, bottom, last }) => sum + Math.max(0, bottom - top + 1) * Math.max(0, last - first + 1), 0)
    if (cost > MAX_CELLS || (left -= cost) < 0) return null
    const cells: Saved['cells'] = []
    let at = 0, format: string | undefined
    for (const { sheet, top, first, bottom, last } of cut) for (let r = top; r <= bottom; r++) {
      if (visible && sheet.rowPx[r] === 0) continue
      for (let c = first; c <= last; c++) {
        if (visible && sheet.columnPx[c] === 0) continue
        const cell = sheet.data[r]?.[c], value = cell?.kind === 'n' ? cell.v ?? null : null
        if (cell && !cell.missing) cells.push({ at, text: cell.text, value })
        if (value !== null) format ??= book.formats?.[styleAt(sheet, r, c)] ?? 'General'
        at++
      }
    }
    return { cells, count: whole ? at : (cells.at(-1)?.at ?? -1) + 1, ...(format ? { format } : {}) }
  } }
  return out
}
