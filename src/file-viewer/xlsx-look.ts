// How each cell of an XLSX sheet looks (F6): its own format over its table's style, and the conditional formats over
// both; and which line is drawn between two neighbours. The view asks only for the cells in view, and equal answers are
// shared. Also the parts of a sheet read when it is shown: its tables and its comments. Pure, tested in node.
import { child, descendants, readRels, resolvePart, type ParseXml, type Parts } from './ooxml'
import { parseCell, styleAt, type GridSheet } from './xlsx-cells'
import { parseRanges, type Bar, type Conditional, type Range } from './xlsx-conditional'
import { only, TABLE_PARTS, type Edge, type Format, type Styles, type TableStyle } from './xlsx-styles'

export type Table = { range: Range; style: string; header: boolean; totals: boolean; rowStripes: boolean; columnStripes: boolean; first: boolean; last: boolean; filter: boolean }
export type Extras = { tables: Table[]; comments: Map<string, string> }

const MAX_TABLES = 200, MAX_COMMENTS = 20_000, COMMENT_CHARS = 2000, PART_CHARS = 24_000_000
export async function readExtras(parts: Parts, parse: ParseXml, sheet: string): Promise<Extras> {
  const tables: Table[] = [], comments = new Map<string, string>()
  const rels = (await readRels(parts, parse, sheet)).filter(rel => !rel.external)
  const rootOf = async (target: string) => {
    const path = resolvePart(target, sheet), text = path && parts.has(path) ? await parts.text(path) : ''
    return text && text.length <= PART_CHARS ? parse(text).documentElement : undefined
  }
  for (const rel of rels.filter(item => item.type.endsWith('/table')).slice(0, MAX_TABLES)) {
    const root = await rootOf(rel.target).catch(() => undefined), [range] = parseRanges(root?.getAttribute('ref') ?? ''), style = child(root, 'tableStyleInfo')
    if (!root || !range) continue
    const on = (name: string) => /^(?:1|true)$/.test(style?.getAttribute(name) ?? '')
    tables.push({
      range, style: style?.getAttribute('name') ?? '', header: root.getAttribute('headerRowCount') !== '0', totals: Number(root.getAttribute('totalsRowCount')) > 0,
      rowStripes: on('showRowStripes'), columnStripes: on('showColumnStripes'), first: on('showFirstColumn'), last: on('showLastColumn'), filter: !!child(root, 'autoFilter')
    })
  }
  // The threads of Excel 365 come first: its old-style comment for each one only says to update Excel.
  for (const type of ['/threadedComment', '/comments']) for (const rel of rels.filter(item => item.type.endsWith(type)).slice(0, 10)) {
    const threaded = type === '/threadedComment', root = await rootOf(rel.target).catch(() => undefined), earlier = new Set(comments.keys())
    for (const el of descendants(root, threaded ? 'threadedComment' : 'comment').slice(0, MAX_COMMENTS)) {
      const at = parseCell(el.getAttribute('ref') ?? ''), key = at && `${at.row}:${at.column}`, holder = child(el, 'text')
      const text = (threaded ? holder?.textContent ?? '' : descendants(holder, 't').map(t => t.textContent).join('')).trim()
      if (!key || !text || earlier.has(key)) continue
      const said = comments.get(key)
      comments.set(key, (said ? `${said}\n${text}` : text).slice(0, COMMENT_CHARS))
    }
  }
  return { tables, comments }
}

// A table's part of a cell's format: the parts of its style over each other, each with its outer lines on the edges of
// the region it covers and its inner ones between the cells.
export function tableLook(table: Table, style: TableStyle, row: number, column: number): { key: string; format: Format } {
  const [top, left, bottom, right] = table.range, header = table.header && row === top, total = table.totals && row === bottom
  const body = !header && !total, firstBody = top + (table.header ? 1 : 0)
  const has: Record<typeof TABLE_PARTS[number], boolean> = {
    wholeTable: true,
    firstColumnStripe: table.columnStripes && body && (column - left) % 2 === 0, secondColumnStripe: table.columnStripes && body && (column - left) % 2 === 1,
    firstRowStripe: table.rowStripes && body && (row - firstBody) % 2 === 0, secondRowStripe: table.rowStripes && body && (row - firstBody) % 2 === 1,
    lastColumn: table.last && column === right, firstColumn: table.first && column === left, headerRow: header, totalRow: total
  }
  const format: Format = {}, edges = [row === top, row === bottom, column === left, column === right]
  for (const part of TABLE_PARTS) {
    const from = has[part] ? style[part] : undefined
    if (!from) continue
    const rowPart = part.endsWith('Row') || part.endsWith('RowStripe'), columnPart = part.endsWith('Column') || part.endsWith('ColumnStripe')
    const { innerH, innerV, top: up, bottom: down, left: start, right: end, ...rest } = from
    Object.assign(format, rest, only({
      top: rowPart || edges[0] ? up : innerH, bottom: rowPart || edges[1] ? down : innerH,
      left: columnPart || edges[2] ? start : innerV, right: columnPart || edges[3] ? end : innerV
    }))
  }
  return { key: TABLE_PARTS.map(part => Number(has[part])).join('') + edges.map(Number).join(''), format }
}

// What a cell looks like: its format (shared by the cells with the same one) and what is its own.
export type Look = { format: Format; bar?: Bar; hidden?: boolean }
const SHARED_KEPT = 5000, LOOKS_KEPT = 50_000
export class Looks {
  private readonly shared = new Map<string, Format>()
  private readonly looks = new Map<number, Look>()
  readonly unknown: string[]
  constructor(private readonly styles: Styles, private readonly sheet: GridSheet, private readonly tables: readonly Table[] = [], private readonly rules: Conditional | null = null) {
    this.unknown = [...new Set(tables.map(table => table.style).filter(name => name && !styles.table(name)))]
  }
  at(row: number, column: number): Look {
    const place = row * 16_384 + column
    let look = this.looks.get(place)
    if (!look) {
      look = this.read(row, column)
      if (this.looks.size >= LOOKS_KEPT) this.looks.clear()
      this.looks.set(place, look)
    }
    return look
  }
  private read(row: number, column: number): Look {
    const index = styleAt(this.sheet, row, column), own = this.styles.cell(index)
    const which = this.tables.findIndex(({ range }) => row >= range[0] && row <= range[2] && column >= range[1] && column <= range[3])
    const style = which === -1 ? undefined : this.styles.table(this.tables[which].style), table = style && tableLook(this.tables[which], style, row, column)
    const said = this.rules?.at(row, column) ?? null
    if (!table && !said) return { format: own }
    const key = `${index}|${table ? `${this.tables[which].style}${table.key}` : ''}|${said ? `${said.dxfs.join()}/${said.scale?.color}/${said.scale?.after}` : ''}`
    let format = this.shared.get(key)
    if (!format) {
      format = table ? this.over(table.format, own) : { ...own }
      if (said) {
        // The least important first, so the most important one is written last.
        const dxfs = [...said.dxfs]
        for (let i = dxfs.length; i >= 0; i--) {
          if (said.scale?.after === i) format.fill = said.scale.color
          if (i) Object.assign(format, this.styles.dxf(dxfs[i - 1]))
        }
      }
      if (this.shared.size >= SHARED_KEPT) this.shared.clear()
      this.shared.set(key, format)
    }
    return { format, ...(said?.bar ? { bar: said.bar } : {}), ...(said?.hidden ? { hidden: true } : {}) }
  }
  // The cell's own format over the table's: a font no different from the workbook's normal one leaves the table's.
  private over(table: Format, own: Format): Format {
    const { font, size, color, bold, italic, ...rest } = own, { normal } = this.styles
    return { ...table, ...rest, font, size, color: color && color !== normal.color ? color : table.color ?? color, bold: bold || table.bold, italic: italic || table.italic }
  }
}

// ---- Lines between cells ----
// The stronger of the two borders two neighbours give the line between them; the later cell's when they are equal.
export const stronger = (before: Edge | undefined, after: Edge | undefined) => !before || after && after.weight >= before.weight ? after : before
// One line to draw: at the edge before row or column `at` (after the last one, at the next index), over cells from..to.
export type Line = { at: number; from: number; to: number; edge: Edge }
// The lines of a window of visible rows and columns, equal neighbours joined into one. `joined` says whether two cells
// are parts of one merge, which has no line inside.
export function lines(rows: readonly number[], columns: readonly number[], format: (row: number, column: number) => Format, joined: (row: number, column: number, row2: number, column2: number) => boolean): { across: Line[]; down: Line[] } {
  const run = (outer: readonly number[], inner: readonly number[], pick: (i: number, k: number) => Edge | undefined) => {
    const out: Line[] = []
    if (!outer.length || !inner.length) return out
    for (let i = 0; i <= outer.length; i++) {
      const at = i < outer.length ? outer[i] : outer[i - 1] + 1
      let open: Line | null = null
      for (let k = 0; k < inner.length; k++) {
        const edge = pick(i, k)
        if (open && edge?.key === open.edge.key) open.to = inner[k]
        else { open = edge ? { at, from: inner[k], to: inner[k], edge } : null; if (open) out.push(open) }
      }
    }
    return out
  }
  return {
    across: run(rows, columns, (i, k) => {
      const c = columns[k], up = rows[i - 1], down = rows[i]
      if (up !== undefined && down !== undefined && joined(up, c, down, c)) return undefined
      return stronger(up === undefined ? undefined : format(up, c).bottom, down === undefined ? undefined : format(down, c).top)
    }),
    down: run(columns, rows, (i, k) => {
      const r = rows[k], before = columns[i - 1], after = columns[i]
      if (before !== undefined && after !== undefined && joined(r, before, r, after)) return undefined
      return stronger(before === undefined ? undefined : format(r, before).right, after === undefined ? undefined : format(r, after).left)
    })
  }
}
