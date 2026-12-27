// The conditional formats of an XLSX sheet (F6), evaluated over the values the file saved: comparisons with a literal,
// text, blanks and errors, top and bottom, average, repeated values, color scales and data bars. A rule that needs a
// formula, today's date or an icon is not evaluated, and `skipped` says so in words. The numbers a rule needs of its
// range are counted once, when a cell first asks. Pure over parsed elements, tested in node with xmldom.
import { child, descendants, elementsOf } from './ooxml'
import { MAX_COLUMNS, MAX_ROWS, parseCell, type GridCell, type GridSheet } from './xlsx-cells'
import { mix, type Styles } from './xlsx-styles'

export type Range = [number, number, number, number]
// A bar behind a value, in fractions of the cell's width.
export type Bar = { from: number; to: number; color: string; solid: boolean; axis?: number; reversed: boolean }
// What the rules give a cell: the differential formats from the most to the least important, a color of a scale (with
// how many of those formats come before it), a bar, and whether the value is hidden behind it.
export type Condition = { dxfs: number[]; scale?: { color: string; after: number }; bar?: Bar; hidden?: boolean }

const MAX_RULES = 1000, MAX_RANGES = 2000, STAT_CELLS = 300_000, SHEET_CELLS = 3_000_000

export function parseRanges(text: string): Range[] {
  const out: Range[] = []
  for (const piece of text.trim().split(/\s+/).slice(0, MAX_RANGES)) {
    const [first, second = first] = piece.replaceAll('$', '').split(':')
    const from = parseCell(first), to = parseCell(second)
    if (from && to) { out.push([Math.min(from.row, to.row), Math.min(from.column, to.column), Math.max(from.row, to.row), Math.max(from.column, to.column)]); continue }
    if (/^[A-Z]{1,3}$/.test(first) && /^[A-Z]{1,3}$/.test(second)) { const a = parseCell(`${first}1`), b = parseCell(`${second}1`); if (a && b) out.push([0, a.column, MAX_ROWS - 1, b.column]) }
    else if (/^[1-9]\d{0,6}$/.test(first) && /^[1-9]\d{0,6}$/.test(second)) out.push([Number(first) - 1, 0, Number(second) - 1, MAX_COLUMNS - 1])
  }
  return out
}
const within = (ranges: readonly Range[], row: number, column: number) => ranges.some(([top, left, bottom, right]) => row >= top && row <= bottom && column >= left && column <= right)

type Value = number | string | boolean
// A rule's literal: a number, a text in quotes, TRUE or FALSE; undefined for a reference or a formula.
export function literal(text: string | null | undefined): Value | undefined {
  const said = (text ?? '').trim().replace(/^=/, '')
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:E[-+]?\d+)?%?$/i.test(said)) return said.endsWith('%') ? Number(said.slice(0, -1)) / 100 : Number(said)
  if (/^"(?:[^"]|"")*"$/.test(said)) return said.slice(1, -1).replaceAll('""', '"')
  return /^(?:TRUE|FALSE)$/i.test(said) ? said.toUpperCase() === 'TRUE' : undefined
}
// What a cell holds; undefined when it is empty, null when nothing can be said of it (an error, no saved value).
function valueOf(cell: GridCell | undefined): Value | undefined | null {
  if (!cell) return undefined
  if (cell.missing || cell.kind === 'e') return null
  if (cell.v !== undefined) return Number.isFinite(cell.v) ? cell.v : null
  return cell.kind === 'b' ? cell.text === 'VERDADEIRO' : cell.text
}
// Excel's order: numbers before texts before booleans; an empty cell is 0 or an empty text, as the other side asks.
function compare(value: Value | undefined, other: Value): number {
  const own = value ?? (typeof other === 'number' ? 0 : typeof other === 'string' ? '' : false)
  const rank = (item: Value) => typeof item === 'number' ? 0 : typeof item === 'string' ? 1 : 2
  if (rank(own) !== rank(other)) return rank(own) - rank(other)
  const a = typeof own === 'string' ? own.toLowerCase() : own, b = typeof other === 'string' ? other.toLowerCase() : other
  return a < b ? -1 : a > b ? 1 : 0
}
const OPERATORS: Record<string, (value: Value | undefined, first: Value, second?: Value) => boolean> = {
  lessThan: (value, a) => compare(value, a) < 0, lessThanOrEqual: (value, a) => compare(value, a) <= 0, equal: (value, a) => compare(value, a) === 0, notEqual: (value, a) => compare(value, a) !== 0,
  greaterThanOrEqual: (value, a) => compare(value, a) >= 0, greaterThan: (value, a) => compare(value, a) > 0,
  between: (value, a, b) => compare(value, a) * compare(value, b!) <= 0, notBetween: (value, a, b) => compare(value, a) * compare(value, b!) > 0
}
const TEXTS: Record<string, (value: string, text: string) => boolean> = {
  containsText: (value, text) => value.includes(text), notContainsText: (value, text) => !value.includes(text), beginsWith: (value, text) => value.startsWith(text), endsWith: (value, text) => value.endsWith(text)
}

// The numbers and the repeated values of a range, read once.
type Stats = { sorted: Float64Array; mean: number; deviation: number; times: Map<string, number> }
const repeatKey = (value: Value) => typeof value === 'string' ? `t${value.toLowerCase()}` : `v${value}`
function statsOf(sheet: GridSheet, ranges: readonly Range[]): Stats {
  const numbers: number[] = [], times = new Map<string, number>()
  for (const [top, left, bottom, right] of ranges) for (let r = top; r <= Math.min(bottom, sheet.data.length - 1); r++) {
    const row = sheet.data[r]
    if (row) for (let c = left; c <= Math.min(right, sheet.columns - 1); c++) {
      const value = valueOf(row[c])
      if (value === undefined || value === null || value === '') continue
      if (typeof value === 'number') numbers.push(value)
      times.set(repeatKey(value), (times.get(repeatKey(value)) ?? 0) + 1)
    }
  }
  const sorted = Float64Array.from(numbers).sort(), mean = numbers.reduce((sum, value) => sum + value / numbers.length, 0)
  return { sorted, mean, deviation: Math.sqrt(numbers.reduce((sum, value) => sum + (value - mean) ** 2 / numbers.length, 0)), times }
}
function percentile(sorted: Float64Array, share: number): number {
  const at = Math.min(1, Math.max(0, share)) * (sorted.length - 1), low = Math.floor(at)
  return sorted[low] + ((sorted[low + 1] ?? sorted[low]) - sorted[low]) * (at - low)
}
// Where a scale or a bar has a stop, in the range's values.
type Point = { type: string; value: number }
const pointAt = ({ type, value }: Point, { sorted }: Stats) => {
  const least = sorted[0], most = sorted[sorted.length - 1]
  return type === 'min' ? least : type === 'max' ? most : type === 'autoMin' ? Math.min(0, least) : type === 'autoMax' ? Math.max(0, most)
    : type === 'percent' ? least + (most - least) * Math.min(1, Math.max(0, value / 100)) : type === 'percentile' ? percentile(sorted, value / 100) : value
}
function pointsOf(el: Element): Point[] | null {
  const out: Point[] = []
  for (const stop of elementsOf(el).filter(item => item.localName === 'cfvo').slice(0, 3)) {
    const type = stop.getAttribute('type') ?? '', value = literal(stop.getAttribute('val') || child(stop, 'f')?.textContent)
    if (/^(?:min|max|autoMin|autoMax)$/.test(type)) out.push({ type, value: 0 })
    else if (/^(?:num|percent|percentile|formula)$/.test(type) && typeof value === 'number') out.push({ type, value })
    else return null
  }
  return out
}

type Rule = { ranges: Range[]; key: string; priority: number; stop: boolean; dxf: number; needs: boolean } & (
  | { kind: 'test'; test(value: Value | undefined | null, cell: GridCell | undefined, stats: () => Stats): boolean }
  | { kind: 'scale'; points: Point[]; colors: string[] }
  | { kind: 'bar'; points: Point[]; color: string; negative: string; least: number; most: number; solid: boolean; hidden: boolean; reversed: boolean; axis: boolean })

const FORMULA = 'regras com fórmula', ICONS = 'ícones', DATES = 'datas relativas a hoje', LARGE = 'intervalos grandes demais', MANY = 'regras além do limite da prévia'
export type Conditional = { skipped: string | null; at(row: number, column: number): Condition | null; touches(top: number, left: number, bottom: number, right: number): boolean }

export function readRules(root: Element, sheet: GridSheet, styles: Pick<Styles, 'color' | 'dxf'>): Conditional {
  const rules: Rule[] = [], skipped = new Set<string>(), stats = new Map<string, Stats>(), sizes = new Map<string, number>()
  let ranges = 0, counted = 0
  const colorAt = (el: Element | undefined) => el && styles.color({ rgb: el.getAttribute('rgb') || undefined, theme: el.getAttribute('theme') || undefined, indexed: el.getAttribute('indexed') || undefined, tint: el.getAttribute('tint') || undefined })
  const blocks = elementsOf(root).filter(el => el.localName === 'conditionalFormatting')
  const isNew = (el: Element) => !el.hasAttribute('sqref')
  // Excel 2010 writes the rest of a data bar in a rule of its own, joined by its id.
  const more = new Map<string, Element>(), joined = new Set<string>()
  for (const block of blocks) if (isNew(block)) for (const rule of elementsOf(block)) if (rule.localName === 'cfRule' && rule.getAttribute('id')) more.set(rule.getAttribute('id')!, rule)
  const idOf = (rule: Element) => descendants(child(rule, 'extLst'), 'id')[0]?.textContent?.trim() ?? ''

  // One rule, or why it is not evaluated.
  const read = (el: Element, at: Range[], key: string): Rule | string | null => {
    const type = el.getAttribute('type') ?? '', dxf = Number(el.getAttribute('dxfId') || -1)
    const base = { ranges: at, key, priority: Number(el.getAttribute('priority')) || 0, stop: /^(?:1|true)$/.test(el.getAttribute('stopIfTrue') ?? ''), dxf, needs: false }
    const test = (run: Extract<Rule, { kind: 'test' }>['test'], needs = false): Rule => ({ ...base, kind: 'test', test: run, needs })
    const set = (name: string, fallback: boolean) => { const value = el.getAttribute(name); return value ? value !== '0' && value !== 'false' : fallback }
    if (type === 'expression') return FORMULA
    if (type === 'iconSet') return ICONS
    if (type === 'timePeriod') return DATES
    if (type === 'cellIs') {
      const [first, second] = elementsOf(el).filter(item => item.localName === 'formula').map(item => literal(item.textContent)), name = el.getAttribute('operator') ?? '', run = Object.hasOwn(OPERATORS, name) ? OPERATORS[name] : undefined
      if (!run || first === undefined || /etween$/.test(name) && second === undefined) return FORMULA
      return test(value => value !== null && run(value, first, second))
    }
    if (Object.hasOwn(TEXTS, type)) {
      const text = el.getAttribute('text')?.toLowerCase(), run = TEXTS[type]
      if (!text) return FORMULA
      return test((value, cell) => value !== null && run((typeof value === 'number' ? cell?.raw ?? cell?.text ?? '' : cell?.text ?? '').toLowerCase(), text))
    }
    if (type === 'containsBlanks' || type === 'notContainsBlanks') return test((value, cell) => !cell?.missing && (value === undefined || typeof value === 'string' && !value.trim()) === (type === 'containsBlanks'))
    if (type === 'containsErrors' || type === 'notContainsErrors') return test((_, cell) => !cell?.missing && (cell?.kind === 'e') === (type === 'containsErrors'))
    if (type === 'duplicateValues' || type === 'uniqueValues') return test((value, _, stats) => value !== undefined && value !== null && value !== '' && (stats().times.get(repeatKey(value)) === 1) === (type === 'uniqueValues'), true)
    if (type === 'top10') {
      const rank = Math.max(1, Math.trunc(Number(el.getAttribute('rank')) || 10)), bottom = set('bottom', false), percent = set('percent', false)
      return test((value, _, stats) => {
        if (typeof value !== 'number') return false
        const { sorted } = stats(), many = Math.min(sorted.length, percent ? Math.max(1, Math.floor(sorted.length * rank / 100)) : rank)
        return bottom ? value <= sorted[many - 1] : value >= sorted[sorted.length - many]
      }, true)
    }
    if (type === 'aboveAverage') {
      const above = set('aboveAverage', true), equal = set('equalAverage', false), away = Math.max(0, Number(el.getAttribute('stdDev')) || 0)
      return test((value, _, stats) => {
        if (typeof value !== 'number') return false
        const { mean, deviation } = stats(), limit = mean + (above ? 1 : -1) * away * deviation
        return equal && value === limit || (above ? value > limit : value < limit)
      }, true)
    }
    if (type === 'colorScale') {
      const scale = child(el, 'colorScale'), points = scale && pointsOf(scale), colors = scale ? elementsOf(scale).filter(item => item.localName === 'color').map(colorAt) : []
      if (!points) return FORMULA
      return points.length > 1 && points.length === colors.length && colors.every(Boolean) ? { ...base, needs: true, kind: 'scale', points, colors: colors as string[] } : null
    }
    if (type === 'dataBar') {
      const extra = more.get(idOf(el)), bar = child(el, 'dataBar'), wide = child(extra, 'dataBar'), holder = wide && elementsOf(wide).some(item => item.localName === 'cfvo') ? wide : bar
      if (extra) joined.add(extra.getAttribute('id')!)
      const points = holder && pointsOf(holder), color = colorAt(child(bar, 'color')) ?? colorAt(child(wide, 'fillColor'))
      if (!points) return FORMULA
      if (points.length < 2 || !color) return null
      const length = (name: string, fallback: number) => Math.min(100, Math.max(0, Number((wide ?? bar)!.getAttribute(name) || fallback))) / 100 || 0
      return {
        ...base, needs: true, kind: 'bar', points, color, negative: colorAt(child(wide, 'negativeFillColor')) ?? (wide ? '#FF0000' : color), least: length('minLength', wide ? 0 : 10), most: length('maxLength', wide ? 100 : 90),
        solid: /^(?:0|false)$/.test(wide?.getAttribute('gradient') ?? ''), hidden: /^(?:0|false)$/.test((bar ?? wide)!.getAttribute('showValue') ?? ''), reversed: wide?.getAttribute('direction') === 'rightToLeft',
        axis: wide?.getAttribute('axisPosition') !== 'none' && !!wide
      }
    }
    return FORMULA
  }
  const take = (el: Element, at: Range[], key: string) => {
    if (rules.length >= MAX_RULES || ranges + at.length > MAX_RANGES) { skipped.add(MANY); return }
    const rule = read(el, at, key)
    if (!rule) return
    if (typeof rule === 'string') { skipped.add(rule); return }
    if (rule.needs && !sizes.has(key)) {
      const size = at.reduce((sum, [top, left, bottom, right]) => sum + Math.max(0, Math.min(bottom, sheet.data.length - 1) - top + 1) * Math.max(0, Math.min(right, sheet.columns - 1) - left + 1), 0)
      sizes.set(key, size <= STAT_CELLS && counted + size <= SHEET_CELLS ? size : -1)
      if (sizes.get(key) !== -1) counted += size
    }
    if (rule.needs && sizes.get(key) === -1) { skipped.add(LARGE); return }
    ranges += at.length
    rules.push(rule)
  }
  for (const block of blocks) if (!isNew(block)) {
    const key = block.getAttribute('sqref') ?? '', at = parseRanges(key)
    if (at.length) for (const el of elementsOf(block)) if (el.localName === 'cfRule') take(el, at, key)
  }
  // The rules only Excel 2010's extension has (references to other sheets, icons) say their format inside, not by index.
  for (const block of blocks) if (isNew(block)) for (const el of elementsOf(block)) if (el.localName === 'cfRule' && !joined.has(el.getAttribute('id') ?? '')) {
    const key = child(block, 'sqref')?.textContent ?? '', type = el.getAttribute('type')
    if (type === 'dataBar') take(el, parseRanges(key), key)
    else skipped.add(type === 'iconSet' ? ICONS : FORMULA)
  }
  rules.sort((a, b) => a.priority - b.priority)
  const statsFor = (rule: Rule) => { let found = stats.get(rule.key); if (!found) stats.set(rule.key, found = statsOf(sheet, rule.ranges)); return found }

  return {
    skipped: skipped.size ? `parte da formatação condicional (${[...skipped].join(', ')})` : null,
    touches: (top, left, bottom, right) => rules.some(rule => rule.ranges.some(range => range[0] <= bottom && range[2] >= top && range[1] <= right && range[3] >= left)),
    at(row, column) {
      const out: Condition = { dxfs: [] }, cell = sheet.data[row]?.[column], value = valueOf(cell)
      for (const rule of rules) {
        if (!within(rule.ranges, row, column)) continue
        if (rule.kind === 'test') {
          if (!rule.test(value, cell, () => statsFor(rule))) continue
          if (rule.dxf >= 0) out.dxfs.push(rule.dxf)
          if (rule.stop) break
        } else if (typeof value === 'number') {
          const found = statsFor(rule), marks = rule.points.map(point => pointAt(point, found))
          if (rule.kind === 'scale') {
            if (out.scale) continue
            let at = marks.findIndex(mark => value <= mark)
            if (at === -1) at = marks.length
            const color = at === 0 ? rule.colors[0] : at === marks.length ? rule.colors[at - 1] : mix(rule.colors[at - 1], rule.colors[at], marks[at] > marks[at - 1] ? (value - marks[at - 1]) / (marks[at] - marks[at - 1]) : 1)
            out.scale = { color, after: out.dxfs.length }
          } else if (!out.bar) {
            const [low, high] = marks, room = high - low, share = (item: number) => room > 0 ? Math.min(1, Math.max(0, (item - low) / room)) : item >= high ? 1 : 0
            // With negative values the bars start at zero, to each side of an axis.
            const zero = rule.axis && low < 0 ? share(0) : null
            const [from, to] = zero === null ? [0, rule.least + (rule.most - rule.least) * share(value)] : value < 0 ? [share(value), zero] : [zero, share(value)]
            out.bar = { from, to, color: zero !== null && value < 0 ? rule.negative : rule.color, solid: rule.solid, reversed: rule.reversed, ...(zero !== null && zero < 1 ? { axis: zero } : {}) }
            if (rule.hidden) out.hidden = true
          }
        }
      }
      return out.dxfs.length || out.scale || out.bar ? out : null
    }
  }
}
