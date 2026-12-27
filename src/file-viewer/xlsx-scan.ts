// XLSX in the File card (F6): what a sheet's part says of its cells' formats, read from its bytes in one pass (a sheet
// can have 100 MB; it is never decoded whole nor parsed into a document). Runs in the page's worker, which has no
// DOMParser: formats stay as indexes, and the small XML the page needs (conditional formats) goes to it as text.
import { MAX_COLUMNS, NO_STYLE, type RawColor, type SheetStyles } from './xlsx-cells'

// A typed array that grows.
class Runs {
  data = new Uint16Array(1024)
  // Offset 0 says "nothing", so entries start at 1.
  length = 1
  push(value: number) {
    if (this.length === this.data.length) { const next = new Uint16Array(this.data.length * 2); next.set(this.data); this.data = next }
    this.data[this.length++] = value
  }
}
const encoder = new TextEncoder(), decoder = new TextDecoder()
export const encode = (text: string) => encoder.encode(text)
const LT = 60, GT = 62, SLASH = 47, SPACE = 32, COLON = 58, EQUALS = 61
const isSpace = (byte: number) => byte === SPACE || byte === 10 || byte === 13 || byte === 9
// A row or format number written in digits; -1 otherwise.
function digits(bytes: Uint8Array, from: number, to: number): number {
  let value = 0
  for (let i = from; i < to; i++) { const digit = bytes[i] - 48; if (digit < 0 || digit > 9 || value > 1e8) return -1; value = value * 10 + digit }
  return to > from ? value : -1
}
// The column letters of an A1 address, 0-based; -1 when there are none or they are past the last column.
function letters(bytes: Uint8Array, from: number, to: number): number {
  let value = 0
  for (let i = from; i < to; i++) { const letter = bytes[i] - 64; if (letter < 1 || letter > 26) break; value = value * 26 + letter; if (value > MAX_COLUMNS) return -1 }
  return value - 1
}

// The formats of the cells of the first `rows` rows; `cell` hears of each cell with a format other than 0. `start` is
// where sheetData begins, so the columns' formats before it can be read. Not `formatted`: every cell has format 0, which
// matters only over a column with a format.
export function scanCells(bytes: Uint8Array, rows: number, cell: (row: number, column: number, format: number) => void): { styles?: SheetStyles; start: number; formatted: boolean } {
  const runs = new Runs(), starts = new Uint32Array(rows)
  let start = -1, row = -1, column = -1, own = NO_STYLE, current: number[] = [], last = 0, formatted = false
  // The entries of the last rows that wrote one, to share them (a table's bands alternate).
  const recent: number[] = []
  const close = () => {
    if (row < 0 || row >= rows) return
    if (!current.length && own === NO_STYLE) return
    last = row + 1
    const count = current.length / 3
    const same = recent.find(at => runs.data[at] === own && runs.data[at + 1] === count && current.every((value, i) => runs.data[at + 2 + i] === value))
    if (same) { starts[row] = same; return }
    starts[row] = runs.length
    recent.unshift(runs.length); if (recent.length > 4) recent.pop()
    runs.push(own); runs.push(count)
    for (const value of current) runs.push(value)
  }
  for (let i = bytes.indexOf(LT); i !== -1 && i < bytes.length; i = bytes.indexOf(LT, i)) {
    // The local name of the tag, after a prefix if it has one.
    let name = ++i
    const closing = bytes[i] === SLASH
    if (closing) name = ++i
    while (i < bytes.length && bytes[i] !== GT && bytes[i] !== SLASH && !isSpace(bytes[i])) { if (bytes[i] === COLON) name = i + 1; i++ }
    const size = i - name, first = bytes[name]
    // sheetData ends: nothing after it is a cell.
    if (closing) { if (start >= 0 && size === 9 && first === 115) break; continue }
    if (start < 0) { if (size === 9 && decoder.decode(bytes.subarray(name, i)) === 'sheetData') start = name; continue }
    const isCell = size === 1 && first === 99
    if (!isCell && !(size === 3 && first === 114 && bytes[name + 1] === 111 && bytes[name + 2] === 119)) continue
    let place = -1, format = -1, custom = false
    while (i < bytes.length && bytes[i] !== GT) {
      if (isSpace(bytes[i]) || bytes[i] === SLASH) { i++; continue }
      const from = i
      while (i < bytes.length && bytes[i] !== EQUALS && bytes[i] !== GT) i++
      const key = bytes[from], long = i - from
      while (i < bytes.length && bytes[i] !== 34 && bytes[i] !== 39 && bytes[i] !== GT) i++
      if (bytes[i] === GT) break
      const quote = bytes[i], value = ++i
      while (i < bytes.length && bytes[i] !== quote) i++
      if (long === 1 && key === 114) place = isCell ? letters(bytes, value, i) : digits(bytes, value, i) - 1
      else if (long === 1 && key === 115) format = digits(bytes, value, i)
      else if (long === 12 && key === 99) custom = bytes[value] === 49 || bytes[value] === 116
      i++
    }
    if (isCell) {
      // A cell out of order (never in a valid file) is left without a format.
      const at = place >= 0 ? place : column + 1
      if (at <= column || at >= MAX_COLUMNS || row < 0) continue
      column = at
      const index = format > 0 && format < NO_STYLE ? format : 0, end = current.length
      if (end && current[end - 1] === index && current[end - 2] === at - 1) current[end - 2] = at
      else current.push(at, at, index)
      if (index) { formatted = true; cell(row, at, index) }
    } else {
      close()
      const at = place >= 0 ? place : row + 1
      if (at >= rows) { row = -1; break }
      row = at; column = -1; current = []
      own = custom && format >= 0 && format < NO_STYLE ? format : NO_STYLE
      if (own !== NO_STYLE && own) formatted = true
    }
  }
  close()
  return { start, formatted, ...(last ? { styles: { rows: starts.slice(0, last), runs: runs.data.slice(0, runs.length) } } : {}) }
}

export const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
// The formats given to whole columns, up to the last column a sheet has.
export function columnFormats(head: string): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const [tag] of head.matchAll(/<(?:\w+:)?col\s[^>]*>/g)) {
    const first = Number(attribute(tag, 'min')) - 1, last = Math.min(MAX_COLUMNS, Number(attribute(tag, 'max'))) - 1, format = Number(attribute(tag, 'style') ?? 0)
    if (Number.isInteger(first) && first >= 0 && last >= first && Number.isInteger(format) && format > 0 && format < NO_STYLE) out.push([first, last, format])
    if (out.length === MAX_COLUMNS) break
  }
  return out
}
export function rawColor(tag: string | undefined): RawColor | undefined {
  if (!tag) return undefined
  const out: RawColor = {}
  for (const name of ['rgb', 'theme', 'indexed', 'tint'] as const) { const value = attribute(tag, name); if (value !== undefined) out[name] = value }
  return Object.keys(out).length ? out : undefined
}

// What is written after the cells, the part with the conditional formats; empty when it is too large to read.
const TAIL_BYTES = 32 * 1024 * 1024, RULES_CHARS = 4_000_000
const DATA = encode('sheetData')
function tail(bytes: Uint8Array): string {
  for (let at = bytes.length - DATA.length; at >= 0; at--) {
    if (bytes[at] !== DATA[0] || !DATA.every((byte, i) => bytes[at + i] === byte)) continue
    return bytes.length - at > TAIL_BYTES ? '' : decoder.decode(bytes.subarray(at))
  }
  return ''
}
// The sheet's conditional formats (Excel 2010's extensions too) as a document with every prefix the sheet declares.
export function conditionalXml(bytes: Uint8Array): { xml: string; cut: boolean } | null {
  const text = tail(bytes), found: string[] = []
  let size = 0, cut = !text
  for (const [element] of text.matchAll(/<(?:\w+:)?conditionalFormatting\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?conditionalFormatting>)/g)) {
    size += element.length
    if (size > RULES_CHARS) { cut = true; break }
    found.push(element)
  }
  if (!found.length) return cut ? { xml: '', cut } : null
  const names = new Map<string, string>()
  const root = decoder.decode(bytes.subarray(0, 8192))
  for (const [, name, value] of `${/<(?:\w+:)?worksheet\b[^>]*>/.exec(root)?.[0] ?? ''}${text}`.matchAll(/\s(xmlns(?::\w+)?)="([^"<]*)"/g)) {
    if (names.size === 100) break
    if (!names.has(name)) names.set(name, value)
  }
  return { xml: `<rules${[...names].map(([name, value]) => ` ${name}="${value}"`).join('')}>${found.join('')}</rules>`, cut }
}
