// A chart of chart.ts as an SVG of the size its document gives it, for the DOCX, PPTX and XLSX previews. Everything is
// built through the DOM from numbers and text nodes: nothing of the file is read as markup. The layout is this page's own
// (title, legend, axes with round steps, labels thinned or turned when they do not fit), close to Office's, not equal to
// it. The marks of a series are one path for each color, so a long series stays a few nodes.
import { entriesOf, type Axis, type Chart, type Labels, type Marker, type Plot, type Series, type Style } from './chart'
import { fit, formatValue, LINE, textWidth, wrap } from './chart-text'
import type { Line } from './theme'

type Area = { x: number; y: number; w: number; h: number }
type Point = [number, number]
const SVG = 'http://www.w3.org/2000/svg'
// Labels of points and entries of the legend in one chart.
const MAX_LABELS = 400, MAX_ENTRIES = 100
const round = (value: number) => Number.isFinite(value) ? Math.round(Math.min(1e6, Math.max(-1e6, value)) * 100) / 100 : 0
const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value))
let ids = 0

// ---- Scales ----
export type Scale = { min: number; max: number; ticks: number[]; at(value: number): number }
type Bounds = { min?: number; max?: number; major?: number; zero?: boolean; most?: number }
// The ends and the steps of a value axis, round as Office's: 1, 2 or 5 of a power of ten, from zero unless the values
// are far from it and close together (`zero`: always from zero), with some room over the last value.
export function niceTicks(low: number, high: number, { min, max, major, zero = false, most = 8 }: Bounds = {}): Omit<Scale, 'at'> {
  let lo = Number.isFinite(low) && Number.isFinite(high) ? Math.min(low, high) : 0, hi = Number.isFinite(low) && Number.isFinite(high) ? Math.max(low, high) : 1
  const close = !zero && (lo > 0 ? (hi - lo) / hi : hi < 0 ? (hi - lo) / -lo : 1) < 1 / 6 && hi - lo > Math.max(Math.abs(lo), Math.abs(hi)) * 1e-9
  if (!close) { if (lo > 0) lo = 0; else if (hi < 0) hi = 0 }
  if (hi - lo < 1e-90) hi = lo + 1
  const span = hi - lo
  let from = min ?? (close ? lo - span / 2 : lo < 0 ? lo - span * 0.05 : lo), to = max ?? (hi > 0 || close ? hi + span * 0.05 : hi)
  if (!(to - from > Math.max(Math.abs(from), Math.abs(to)) * 1e-9)) { if (max === undefined) to = from + (Math.abs(from) || 1); else if (min === undefined) from = to - (Math.abs(to) || 1); else { from = lo; to = hi } }
  const raw = (to - from) / Math.max(1, most), power = 10 ** Math.floor(Math.log10(raw)), lead = raw / power
  const step = major && major > 0 && (to - from) / major <= 100 ? major : (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power
  const start = min !== undefined && from === min ? min : Math.floor(from / step + 1e-9) * step, end = max !== undefined && to === max ? max : Math.ceil(to / step - 1e-9) * step
  const ticks: number[] = []
  for (let i = 0; i <= 200 && start + i * step <= end + step * 1e-6; i++) { const value = Number((start + i * step).toPrecision(12)); ticks.push(Math.abs(value) < step * 1e-6 ? 0 : value) }
  return { min: start, max: end, ticks }
}
function scaleOf(low: number, high: number, axis: Axis | undefined, bounds: Bounds): Scale {
  if (axis?.log && high > 0) {
    const base = axis.log, power = (value: number) => Math.log(value) / Math.log(base), least = axis.min && axis.min > 0 ? axis.min : low > 0 ? low : Math.min(1, high)
    const from = Math.floor(power(least) + 1e-9), to = Math.max(from + 1, Math.ceil(power(axis.max && axis.max > least ? axis.max : high) - 1e-9)), skip = Math.max(1, Math.ceil((to - from) / 12))
    const ticks = Array.from({ length: Math.floor((to - from) / skip) + 1 }, (_, i) => Number((base ** (from + i * skip)).toPrecision(12)))
    return { min: base ** from, max: base ** to, ticks, at: value => value > 0 ? (power(value) - from) / (to - from) : 0 }
  }
  const scale = niceTicks(low, high, { ...bounds, min: axis?.min ?? bounds.min, max: axis?.max ?? bounds.max, major: axis?.major })
  return { ...scale, at: value => (value - scale.min) / (scale.max - scale.min) }
}

// ---- Drawing ----
class Pen {
  readonly root: SVGSVGElement
  constructor(readonly doc: Document, readonly width: number, readonly height: number, font: string | undefined) {
    this.root = this.make('svg', { width: round(width), height: round(height), viewBox: `0 0 ${round(width)} ${round(height)}`, class: 'chart', 'font-family': `${font ? `${JSON.stringify(font.replace(/["\\]/g, ''))}, ` : ''}Calibri, Carlito, "Segoe UI", sans-serif` })
  }
  make<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number | undefined>): SVGElementTagNameMap[K] {
    const element = this.doc.createElementNS(SVG, tag) as SVGElementTagNameMap[K]
    for (const [name, value] of Object.entries(attributes)) if (value !== undefined) element.setAttribute(name, String(value))
    return element
  }
  layer(attributes: Record<string, string> = {}): SVGGElement { const layer = this.make('g', attributes); this.root.appendChild(layer); return layer }
  path(into: SVGElement, d: string, fill: string | null, line?: Line | null) {
    if (d && (fill || line)) into.appendChild(this.make('path', { d, fill: fill ?? 'none', ...(line ? { stroke: line.color, 'stroke-width': round(line.width), 'stroke-linejoin': 'round', 'stroke-dasharray': line.dash ? `${round(line.width * 4)} ${round(line.width * 3)}` : undefined } : {}) }))
  }
  // Lines of text, the first one's middle at y.
  text(into: SVGElement, x: number, y: number, said: string | string[], style: Style, anchor: 'start' | 'middle' | 'end' = 'middle', turn = 0) {
    const lines = typeof said === 'string' ? [said] : said
    if (!lines.some(Boolean)) return
    const element = this.make('text', { x: round(x), y: round(y + style.size * 0.35), fill: style.color, 'font-size': round(style.size), 'text-anchor': anchor, 'font-weight': style.bold ? 700 : undefined, 'font-style': style.italic ? 'italic' : undefined, transform: turn ? `rotate(${turn} ${round(x)} ${round(y)})` : undefined })
    if (lines.length === 1) element.textContent = lines[0]
    // The space keeps the words apart for the search.
    else lines.forEach((line, i) => { const part = this.make('tspan', { x: round(x), dy: i ? round(style.size * LINE) : 0 }); part.textContent = i < lines.length - 1 ? `${line} ` : line; element.appendChild(part) })
    into.appendChild(element)
  }
}
const poly = (points: Point[]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${round(x)},${round(y)}`).join('')
// A curve through the points (Catmull-Rom as Béziers).
const curve = (points: Point[]) => points.map(([x, y], i) => {
  if (!i) return `M${round(x)},${round(y)}`
  const [a, b, d] = [points[i - 2] ?? points[i - 1], points[i - 1], points[i + 1] ?? points[i]]
  return `C${round(b[0] + (x - a[0]) / 6)},${round(b[1] + (y - a[1]) / 6)} ${round(x - (d[0] - b[0]) / 6)},${round(y - (d[1] - b[1]) / 6)} ${round(x)},${round(y)}`
}).join('')
const disc = (x: number, y: number, r: number) => `M${round(x - r)},${round(y)}a${round(r)},${round(r)} 0 1 0 ${round(2 * r)},0a${round(r)},${round(r)} 0 1 0 ${round(-2 * r)},0Z`
function sign({ shape, size }: Marker, x: number, y: number): string {
  const r = size / 2
  if (shape === 'square') return `${poly([[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]])}Z`
  if (shape === 'diamond') return `${poly([[x, y - r], [x + r, y], [x, y + r], [x - r, y]])}Z`
  if (shape === 'triangle') return `${poly([[x, y - r], [x + r, y + r], [x - r, y + r]])}Z`
  if (shape === 'dash' || shape === 'dot') return `${poly([[x - r, y - r / 4], [x + r, y - r / 4], [x + r, y + r / 4], [x - r, y + r / 4]])}Z`
  if (shape === 'x' || shape === 'star' || shape === 'plus') return (shape === 'plus' ? '' : poly([[x - r, y - r], [x + r, y + r]]) + poly([[x - r, y + r], [x + r, y - r]])) + (shape === 'x' ? '' : poly([[x, y - r], [x, y + r]])) + (shape === 'plus' ? poly([[x - r, y], [x + r, y]]) : '')
  return disc(x, y, r)
}
// Marks of a series, one path for each color.
class Marks {
  private paths = new Map<string | null, string[]>()
  add(color: string | null, d: string) { const list = this.paths.get(color); if (list) list.push(d); else this.paths.set(color, [d]) }
  // open: the marks are strokes, not areas.
  draw(pen: Pen, into: SVGElement, line: Line | null, open = false) { for (const [color, list] of this.paths) pen.path(into, list.join(''), open ? null : color, open ? color ? { color, width: 1.5, dash: false } : null : line) }
}
const isOpen = (marker: Marker) => /^(x|star|plus)$/.test(marker.shape)
function drawMarkers(pen: Pen, into: SVGElement, series: Series, points: (Point | null)[]) {
  const { marker, colors } = series
  if (!marker) return
  const marks = new Marks()
  points.forEach((point, i) => { if (point) marks.add(colors.has(i) ? colors.get(i)! : marker.color, sign(marker, ...point)) })
  marks.draw(pen, into, null, isOpen(marker))
}
// The runs of a line between its holes.
function runs(points: (Point | null)[], span: boolean): Point[][] {
  const out: Point[][] = [[]]
  for (const point of points) if (point) out.at(-1)!.push(point); else if (!span && out.at(-1)!.length) out.push([])
  return out.filter(run => run.length)
}
const drawLine = (pen: Pen, into: SVGElement, series: Series, points: (Point | null)[], span: boolean) => {
  if (series.line) pen.path(into, runs(points, span).filter(run => run.length > 1).map(series.smooth ? curve : poly).join(''), null, series.line)
  // A point alone has no line to be on.
  if (!series.marker) { const alone = runs(points, span).filter(run => run.length === 1); if (alone.length && series.line) pen.path(into, alone.map(([[x, y]]) => disc(x, y, series.line!.width)).join(''), series.line.color) }
}

// ---- Labels of points ----
type Context = { chart: Chart; pen: Pen; labels: { left: number; layer: SVGGElement } }
function sayPoint(series: Series, i: number, category: string, share: number | null): { text: string; from: Labels } | null {
  const own = series.own.has(i) ? series.own.get(i)! : series.labels, from = typeof own === 'string' ? series.labels : own, value = series.values[i]
  if (!own || !from || value === null) return null
  if (typeof own === 'string') return { text: own, from }
  const says = from.says.map(kind => kind === 'series' ? series.name : kind === 'category' ? category : kind === 'value' ? formatValue(value, from.format ?? series.format) : share === null ? '' : formatValue(share, from.format?.includes('%') ? from.format : '0%'))
  return { text: says.filter(Boolean).join(/^\s*$/.test(from.separator) ? ' ' : from.separator), from }
}
function label({ pen, labels }: Context, x: number, y: number, text: string, style: Style, anchor?: 'start' | 'middle' | 'end') {
  if (labels.left-- > 0) pen.text(labels.layer, x, clamp(y, style.size / 2, Math.max(style.size / 2, pen.height - style.size / 2)), text, style, anchor)
}

// ---- Charts with axes ----
// One pair of axes with its plots. `at` gives where a category is along its axis, `slot` how much of it each one has.
type Group = { plots: Plot[]; x: Axis; y: Axis; values: Scale; across: Scale | null; count: number; slot: number; at(i: number): number; outside: boolean; format?: string }
const plain = (id: string, kind: Axis['kind'], style: Style): Axis => ({ id, kind, deleted: true, reversed: false, grid: null, line: null, labels: 'none', style, crosses: 'zero', between: true })

// The low and high end of each point in a stack (or from zero), series by series.
function stacked(plot: Plot): ([number, number] | null)[][] {
  const count = Math.max(0, ...plot.series.map(series => series.values.length)), up = new Float64Array(count), down = new Float64Array(count), sums = new Float64Array(count)
  if (plot.grouping === 'clustered') return plot.series.map(series => series.values.map(value => value === null ? null : [0, value]))
  for (const series of plot.series) series.values.forEach((value, i) => { sums[i] += Math.abs(value ?? 0) })
  return plot.series.map(series => series.values.map((value, i) => {
    // An area or a line goes on over a hole; a bar has none there.
    if (value === null && plot.kind === 'bar') return null
    const size = plot.grouping === 'percent' ? sums[i] ? (value ?? 0) / sums[i] : 0 : value ?? 0, side = size < 0 && plot.kind === 'bar' ? down : up, from = side[i]
    side[i] += size
    return [from, side[i]]
  }))
}
function groupOf(chart: Chart, plots: Plot[], lengths: { x: number; y: number }): Group {
  const { style } = chart.axes.values().next().value ?? { style: { size: 40 / 3, color: '#000', bold: false, italic: false } }
  const x = chart.axes.get(plots[0].x) ?? plain('x', 'category', style), y = chart.axes.get(plots[0].y) ?? plain('y', 'value', style)
  let low = Infinity, high = -Infinity, left = Infinity, right = -Infinity
  const see = (value: number | null | undefined) => { if (value === null || value === undefined) return; low = Math.min(low, value); high = Math.max(high, value) }
  for (const plot of plots) {
    if (plot.kind === 'scatter' || plot.kind === 'bubble' || plot.kind === 'line' && plot.grouping === 'clustered') for (const series of plot.series) for (const value of series.values) see(value)
    else for (const list of stacked(plot)) for (const pair of list) if (pair) { see(pair[0]); see(pair[1]) }
    if (plot.kind === 'scatter' || plot.kind === 'bubble') for (const series of plot.series) series.xs?.forEach((value, i) => { if (value !== null && series.values[i] !== null) { left = Math.min(left, value); right = Math.max(right, value) } })
  }
  const points = plots.some(plot => plot.kind === 'scatter' || plot.kind === 'bubble'), bubbles = plots.some(plot => plot.kind === 'bubble'), percent = plots.every(plot => plot.grouping === 'percent')
  // A bubble needs room around the outermost centers.
  if (bubbles && low <= high && left <= right) { const tall = (high - low || Math.abs(high) || 1) * 0.12, across = (right - left || Math.abs(right) || 1) * 0.12; low -= tall; high += tall; left -= across; right += across }
  const values = scaleOf(low, high, y, { zero: plots.some(plot => plot.kind === 'bar' || plot.kind === 'area'), most: clamp(Math.floor(lengths.y / (y.style.size * 2.4)), 2, 10), ...(percent ? { max: 1, ...(low >= 0 ? { min: 0 } : { min: -1 }) } : {}) })
  const count = Math.max(1, ...plots.map(plot => plot.categories.length)), dates = plots.find(plot => plot.dates)?.dates
  const across = points && x.kind === 'value' ? scaleOf(left, right, x, { most: clamp(Math.floor(lengths.x / (x.style.size * 5)), 2, 10) }) : null
  const between = plots.some(plot => plot.kind === 'bar' || plot.stock?.boxes) || y.between
  let slot = between ? 1 / count : 1 / Math.max(1, count - 1), at = (i: number) => between ? (i + 0.5) / count : count > 1 ? i / (count - 1) : 0.5
  if (dates && !across) {
    // Dates sit where they fall; the smallest distance between two is the room of each.
    const sorted = [...new Set(dates.filter(date => date !== null))].sort((a, b) => a - b), first = sorted[0], last = sorted.at(-1)!
    const unit = sorted.slice(1).reduce((least, date, i) => Math.min(least, date - sorted[i]), Infinity), step = Number.isFinite(unit) ? unit : 1, whole = last - first + (between ? step : 0) || 1
    slot = step / whole; at = i => ((dates[i] ?? first) - first + (between ? step / 2 : 0)) / whole
  }
  const outside = low < values.min || high > values.max || !!across && (left < across.min || right > across.max)
  return { plots, x, y, values, across, count, slot, at, outside, format: y.format ?? (percent ? '0%' : plots.flatMap(plot => plot.series).find(series => series.format)?.format) }
}

type Ticks = { at: number; text: string }[]
// An axis placed: along which side of the plot it runs, where its labels go and what they take from the plot.
type Placed = { axis: Axis; upright: boolean; cross: number; high: boolean; from: number; ticks: Ticks; lines: string[][]; turned: boolean; size: number; fixed: boolean }

function drawAxes(context: Context, area: Area, plots: Plot[]) {
  const { chart, pen, labels } = context, horizontal = plots.some(plot => plot.horizontal)
  const lengths = horizontal ? { x: area.h * 0.8, y: area.w * 0.45 } : { x: area.w * 0.9, y: area.h * 0.8 }
  const byAxis = new Map<string, Plot[]>()
  for (const plot of plots) { const list = byAxis.get(plot.y); if (list) list.push(plot); else byAxis.set(plot.y, [plot]) }
  const groups = [...byAxis.values()].map(list => groupOf(chart, list, lengths))
  const placed: Placed[] = groups.flatMap(({ x, y, values, across, count, at, plots: [plot], format }) => {
    const place = (axis: Axis, other: Axis, upright: boolean, crossing: number, ticks: Ticks): Placed => {
      const cross = other.reversed ? 1 - crossing : crossing, low = other.reversed ? 1 : 0
      const from = axis.labels === 'low' ? low : axis.labels === 'high' ? 1 - low : cross
      return { axis, upright, cross, from, high: from > 0.98, ticks, lines: [], turned: false, size: 0, fixed: axis.kind !== 'value' }
    }
    const on = (value: Axis['crosses'], along: (value: number) => number) => value === 'min' ? 0 : value === 'max' ? 1 : clamp(along(value === 'zero' ? 0 : value))
    const categories = across ? across.ticks.map(tick => ({ at: across.at(tick), text: formatValue(tick, x.format ?? 'General') })) : Array.from({ length: count }, (_, i) => ({ at: at(i), text: plot.categories[i] ?? '' }))
    return [place(x, y, horizontal, on(x.crosses, value => values.at(value)), categories),
      place(y, x, !horizontal, on(y.crosses, value => across ? across.at(value) : value === 0 ? 0 : (value - 1) / count), values.ticks.map(tick => ({ at: values.at(tick), text: formatValue(tick, format) })))]
  }).filter(({ axis }) => !axis.deleted)
  // Room: the labels at the sides first, then the ones below, which depend on the width that is left.
  const room = { left: 4, right: 8, top: 6, bottom: 4 }, gap = 6
  const take = (item: Placed) => {
    const side = item.upright ? item.high ? 'right' : 'left' : item.high ? 'top' : 'bottom', edge = item.from < 0.02 || item.from > 0.98
    const title = item.axis.title ? item.axis.title.style.size * LINE + 4 : 0
    room[side] += (edge && item.size ? item.size + gap : 0) + title
  }
  for (const item of placed) if (item.upright) {
    if (item.axis.labels !== 'none') {
      const { size } = item.axis.style, most = area.w * 0.35, skip = Math.max(item.fixed ? item.axis.skip ?? 1 : 1, Math.ceil(size * 1.1 * item.ticks.length / Math.max(1, area.h * 0.85)))
      item.lines = item.ticks.map(({ text }, i) => i % skip ? [] : [fit(text, size, most)])
      item.size = item.lines.reduce((widest, [text = '']) => Math.max(widest, textWidth(text, size)), 0)
    }
    take(item)
  }
  room.top = Math.max(room.top, (placed.find(item => item.upright)?.axis.style.size ?? 0) / 2 + 2)
  for (const item of placed) if (!item.upright) {
    if (item.axis.labels !== 'none' && item.ticks.length) {
      const { size } = item.axis.style, width = Math.max(1, area.w - room.left - room.right), slot = width / Math.max(1, item.ticks.length), usual = item.fixed ? item.axis.skip ?? 1 : 1
      const own = slot * usual - 3, widest = item.ticks.reduce((most, { text }) => Math.max(most, textWidth(text, size)), 0), keep = (skip: number, say: (text: string) => string[]) => { item.lines = item.ticks.map(({ text }, i) => i % skip ? [] : say(text)) }
      const wrapped = widest > own && item.fixed ? item.ticks.map(({ text }) => wrap(text, size, own, 3)) : []
      if (widest <= own) { keep(usual, text => [text]); item.size = size * LINE }
      else if (wrapped.length && wrapped.every(Boolean)) { item.lines = wrapped.map((lines, i) => i % usual ? [] : lines!); item.size = Math.max(...item.lines.map(lines => lines.length)) * size * LINE }
      else if (!item.fixed || item.axis.kind === 'date' || item.ticks.every(({ text }) => /^[\d\s.,:/%-]*$/.test(text))) { keep(Math.max(usual, Math.ceil((widest + 6) / slot)), text => [text]); item.size = size * LINE }
      else {
        const most = Math.max(size * 3, area.h * 0.3 / Math.SQRT1_2), length = Math.min(widest, most)
        keep(Math.max(usual, Math.ceil(size * LINE / slot)), text => [fit(text, size, most)])
        item.turned = true; item.size = length * Math.SQRT1_2 + size * 0.6
        room.left = Math.max(room.left, Math.min(area.w * 0.3, textWidth(item.lines[0][0] ?? '', size) * Math.SQRT1_2 - slot / 2 + 4))
      }
      // A label at the very end of the axis hangs over it.
      const hang = ({ at, text }: Ticks[number], end: number) => item.turned ? 0 : Math.min(area.w * 0.2, Math.min(textWidth(text, size), item.fixed ? slot : Infinity) / 2 - Math.abs(end - at) * width) + 2
      const [first, last] = item.axis.reversed ? [item.ticks.at(-1)!, item.ticks[0]] : [item.ticks[0], item.ticks.at(-1)!], [low, high] = item.axis.reversed ? [1, 0] : [0, 1]
      room.left = Math.max(room.left, hang(first, low)); room.right = Math.max(room.right, hang(last, high))
    }
    take(item)
  }
  const box: Area = { x: area.x + room.left, y: area.y + room.top, w: area.w - room.left - room.right, h: area.h - room.top - room.bottom }
  if (box.w < 8 || box.h < 8) return
  const place = (fraction: number, axis: Axis | undefined, upright: boolean) => { const at = axis?.reversed ? 1 - fraction : fraction; return upright ? box.y + box.h * (1 - at) : box.x + box.w * at }

  const back = pen.layer(), marks = pen.layer(), front = pen.layer()
  if (chart.plotFill) back.appendChild(pen.make('rect', { x: round(box.x), y: round(box.y), width: round(box.w), height: round(box.h), fill: chart.plotFill }))
  for (const { axis, upright, ticks, fixed } of gridded(placed, groups, horizontal)) if (axis.grid) {
    // Between the categories, or on them when they sit on the marks.
    const parts = Math.min(ticks.length, 200), at = fixed && ticks[0]?.at > 1e-6 ? Array.from({ length: parts + 1 }, (_, i) => i / parts) : ticks.slice(0, 500).map(tick => tick.at)
    pen.path(back, at.map(value => { const spot = place(value, axis, upright); return upright ? poly([[box.x, spot], [box.x + box.w, spot]]) : poly([[spot, box.y], [spot, box.y + box.h]]) }).join(''), null, axis.grid)
  }
  // Only a value outside the ends the file fixed needs cutting.
  if (groups.some(group => group.outside)) {
    const clip = pen.make('clipPath', { id: `stcore-k${++ids}` })
    clip.appendChild(pen.make('rect', { x: round(box.x - 1), y: round(box.y - 1), width: round(box.w + 2), height: round(box.h + 2) }))
    back.appendChild(clip); marks.setAttribute('clip-path', `url(#stcore-k${ids})`)
  }
  for (const kind of ['area', 'bar', 'line', 'scatter', 'bubble']) for (const group of groups) for (const plot of group.plots) if (plot.kind === kind) {
    const spot = (along: number, value: number): Point => { const a = place(along, group.x, horizontal), b = place(value, group.y, !horizontal); return horizontal ? [b, a] : [a, b] }
    if (kind === 'bar') drawBars(context, marks, plot, group, spot, horizontal)
    else if (kind === 'scatter' || kind === 'bubble') drawPoints(context, marks, plot, group, spot, box)
    else drawSeries(context, marks, plot, group, spot, kind === 'area')
  }
  const shift = { left: 0, right: 0, top: 0, bottom: 0 }
  for (const item of placed) {
    const { axis, upright, high, ticks, lines, turned } = item, { size } = axis.style, side = upright ? high ? 'right' : 'left' : high ? 'top' : 'bottom', edge = item.from < 0.02 || item.from > 0.98
    const base = upright ? box.x + box.w * item.cross : box.y + box.h * (1 - item.cross), start = (upright ? box.x + box.w * item.from : box.y + box.h * (1 - item.from)) + (upright === high ? 1 : -1) * (edge ? shift[side] : 0)
    if (axis.line) pen.path(front, upright ? poly([[base, box.y], [base, box.y + box.h]]) : poly([[box.x, base], [box.x + box.w, base]]), null, axis.line)
    ticks.forEach((tick, i) => {
      const said = lines[i]
      if (!said?.length || tick.at < -1e-6 || tick.at > 1 + 1e-6) return
      const spot = place(tick.at, axis, upright)
      if (upright) pen.text(front, start + (high ? gap : -gap), spot, said, axis.style, high ? 'start' : 'end')
      else if (turned) pen.text(front, spot, start + (high ? -gap : gap + size * 0.2), said, axis.style, high ? 'start' : 'end', -45)
      else pen.text(front, spot, high ? start - gap / 2 - size * (LINE * said.length - LINE / 2) : start + gap / 2 + size * LINE / 2, said, axis.style)
    })
    if (edge && item.size) shift[side] += item.size + gap
    if (axis.title) {
      const { style } = axis.title, away = shift[side] + style.size * LINE / 2 + 2
      const text = fit(axis.title.text, style.size, upright ? box.h : box.w)
      if (upright) pen.text(front, high ? box.x + box.w + away : box.x - away, box.y + box.h / 2, text, style, 'middle', -90)
      else pen.text(front, box.x + box.w / 2, high ? box.y - away : box.y + box.h + away, text, style)
      shift[side] += style.size * LINE + 4
    }
  }
  pen.root.appendChild(labels.layer)
}
// The axes with grid lines: the placed ones and the deleted ones, which keep theirs.
function gridded(placed: Placed[], groups: Group[], horizontal: boolean): Pick<Placed, 'axis' | 'upright' | 'ticks' | 'fixed'>[] {
  return [...placed, ...groups.flatMap(({ x, y, values, across, count, at }) => [
    ...(y.deleted ? [{ axis: y, upright: !horizontal, fixed: false, ticks: values.ticks.map(tick => ({ at: values.at(tick), text: '' })) }] : []),
    ...(x.deleted ? [{ axis: x, upright: horizontal, fixed: !across, ticks: across ? across.ticks.map(tick => ({ at: across.at(tick), text: '' })) : Array.from({ length: count }, (_, i) => ({ at: at(i), text: '' })) }] : [])
  ])]
}

type Spot = (along: number, value: number) => Point
function drawBars(context: Context, into: SVGElement, plot: Plot, { values, at, slot }: Group, spot: Spot, horizontal: boolean) {
  const { pen, chart } = context, ends = stacked(plot), many = plot.grouping === 'clustered' ? plot.series.length : 1
  const thick = slot / (many - (many - 1) * plot.overlap + plot.gap), step = thick * (1 - plot.overlap), zero = clamp(values.at(chart.axes.get(plot.y)?.log ? 1 : 0))
  plot.series.forEach((series, s) => {
    const marks = new Marks()
    ends[s].forEach((pair, i) => {
      if (!pair) return
      const left = at(i) - (thick + step * (many - 1)) / 2 + (many > 1 ? s * step : 0), from = plot.grouping === 'clustered' ? zero : clamp(values.at(pair[0])), to = clamp(values.at(pair[1]))
      const [x0, y0] = spot(left, from), [x1, y1] = spot(left + thick, to)
      if (pair[0] !== pair[1]) marks.add(series.colors.has(i) ? series.colors.get(i)! : series.color, `M${round(x0)},${round(y0)}${horizontal ? `H${round(x1)}V${round(y1)}H${round(x0)}` : `V${round(y1)}H${round(x1)}V${round(y0)}`}Z`)
      const said = sayPoint(series, i, plot.categories[i] ?? '', null)
      if (!said) return
      const { size } = said.from.style, position = said.from.position ?? (many === 1 && plot.grouping !== 'clustered' ? 'ctr' : 'outEnd'), down = pair[1] < pair[0]
      const inside = position === 'ctr' || position === 'inEnd' || position === 'inBase', end = position === 'inBase' ? from : to, [mx, my] = spot(left + thick / 2, position === 'ctr' ? (from + to) / 2 : end)
      if (position === 'ctr') return label(context, mx, my, said.text, said.from.style)
      // Away from the bar outside its end, back into it inside; at the base the other way round.
      const back = (inside ? -1 : 1) * (position === 'inBase' ? -1 : 1) * (down ? -1 : 1) * (chart.axes.get(plot.y)?.reversed ? -1 : 1)
      if (horizontal) label(context, mx + back * 4, my, said.text, said.from.style, back > 0 ? 'start' : 'end'); else label(context, mx, my - back * size * 0.7, said.text, said.from.style)
    })
    marks.draw(pen, into, series.line)
  })
}
function sayAround(context: Context, series: Series, points: (Point | null)[], names: string[], away: number, usual: string) {
  if (series.labels || series.own.size) points.forEach((point, i) => {
    const said = point && sayPoint(series, i, names[i] ?? '', null)
    if (!said) return
    const [x, y] = point, position = said.from.position ?? usual, { style } = said.from
    if (position === 'l' || position === 'r') label(context, x + (position === 'l' ? -away : away), y, said.text, style, position === 'l' ? 'end' : 'start')
    else label(context, x, position === 'ctr' ? y : y + (position === 'b' ? 1 : -1) * (away + style.size * 0.55), said.text, style)
  })
}
function drawSeries(context: Context, into: SVGElement, plot: Plot, { values, at, slot, x: axis }: Group, spot: Spot, filled: boolean) {
  const { pen, chart } = context, ends = stacked(plot), span = chart.blanks === 'span'
  // By date, a line goes in the dates' order.
  const order = plot.dates && axis.kind === 'date' ? plot.dates.map((_, i) => i).sort((a, b) => (plot.dates![a] ?? 0) - (plot.dates![b] ?? 0)) : null
  const sorted = (points: (Point | null)[]) => order ? order.map(i => points[i] ?? null) : points
  const lines = plot.series.map((series, s) => ends[s].map((pair, i): Point | null => pair && (series.values[i] !== null || filled) ? spot(at(i), values.at(pair[1])) : chart.blanks === 'zero' ? spot(at(i), values.at(0)) : null))
  if (plot.stock) drawStock(context, into, plot, plot.stock, values, at, slot, spot)
  plot.series.forEach((series, s) => {
    const points = lines[s]
    if (filled) {
      const floor = ends[s].map((pair, i) => spot(at(i), plot.grouping === 'clustered' ? clamp(values.at(0)) : values.at(pair?.[0] ?? 0)))
      pen.path(into, runs(sorted(points), true).map(run => `${poly(run)}${poly([...sorted(floor).filter(point => point !== null)].reverse()).replace('M', 'L')}Z`).join(''), series.color, series.line)
    } else { drawLine(pen, into, series, sorted(points), span); drawMarkers(pen, into, series, points) }
    sayAround(context, series, points, plot.categories, (series.marker?.size ?? 4) / 2 + 3, filled ? 'ctr' : 'r')
  })
}
// High to low lines and open to close boxes, over the series of a stock chart.
function drawStock({ pen }: Context, into: SVGElement, plot: Plot, { range, boxes }: NonNullable<Plot['stock']>, values: Scale, at: (i: number) => number, slot: number, spot: Spot) {
  const reach: string[] = [], up: string[] = [], down: string[] = []
  plot.categories.forEach((_, i) => {
    const said = plot.series.map(series => series.values[i] ?? null).filter(value => value !== null)
    if (said.length < 2) return
    reach.push(poly([spot(at(i), values.at(Math.min(...said))), spot(at(i), values.at(Math.max(...said)))]))
    const open = plot.series[0].values[i], close = plot.series.at(-1)!.values[i]
    if (!boxes || open === null || open === undefined || close === null || close === undefined) return
    const half = slot / (1 + boxes.gap) / 2, [x0, y0] = spot(at(i) - half, values.at(open)), [x1, y1] = spot(at(i) + half, values.at(close))
    ;(close >= open ? up : down).push(`${poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])}Z`)
  })
  pen.path(into, reach.join(''), null, range)
  const edge = { color: '#595959', width: 1, dash: false }
  if (boxes) { pen.path(into, up.join(''), boxes.up, edge); pen.path(into, down.join(''), boxes.down, edge) }
}
function drawPoints(context: Context, into: SVGElement, plot: Plot, { values, across, at }: Group, spot: Spot, box: Area) {
  const { pen, chart } = context, most = plot.series.reduce((top, series) => (series.sizes ?? []).reduce<number>((size, value) => Math.max(size, value ?? 0), top), 0), largest = Math.min(box.w, box.h) / 8 * plot.bubble.scale
  for (const series of plot.series) {
    const points = series.values.map((value, i): Point | null => { const x = series.xs?.[i]; return value === null || x === null || x === undefined ? null : spot(across ? across.at(x) : at(i), values.at(value)) })
    if (plot.kind === 'bubble') {
      const marks = new Marks()
      points.forEach((point, i) => { const size = series.sizes?.[i] ?? 0; if (point && size > 0 && most > 0) marks.add(series.colors.has(i) ? series.colors.get(i)! : series.color, disc(...point, largest * (plot.bubble.byWidth ? size / most : Math.sqrt(size / most)))) })
      const layer = pen.make('g', { 'fill-opacity': 0.8 }); into.appendChild(layer)
      marks.draw(pen, layer, series.line)
    } else { drawLine(pen, into, series, points, chart.blanks === 'span'); drawMarkers(pen, into, series, points) }
    sayAround(context, series, points, (series.xs ?? []).map(x => x === null ? '' : formatValue(x)), plot.kind === 'bubble' ? 0 : (series.marker?.size ?? 4) / 2 + 3, plot.kind === 'bubble' ? 'ctr' : 'r')
  }
}

// ---- Round charts ----
const EMPTY = 'Sem valores para desenhar'
function drawPie(context: Context, area: Area, plot: Plot) {
  const { pen, labels } = context, ring = plot.kind === 'doughnut', all = ring ? plot.series : plot.series.slice(0, 1), layer = pen.layer()
  const sums = all.map(series => series.values.reduce<number>((sum, value) => sum + Math.abs(value ?? 0), 0))
  if (!sums.some(sum => sum > 0)) { pen.text(layer, area.x + area.w / 2, area.y + area.h / 2, EMPTY, { size: 13, color: '#767676', bold: false, italic: true }); return }
  // What each slice says and whether it goes outside: asked for, or because it does not fit in the slice.
  const guess = Math.min(area.w, area.h) / 2, said = all.map((series, s) => series.values.map((value, i) => {
    const share = sums[s] ? Math.abs(value ?? 0) / sums[s] : 0, item = share ? sayPoint(series, i, plot.categories[i] ?? '', share) : null
    if (!item) return null
    const position = item.from.position ?? 'bestFit', width = textWidth(item.text, item.from.style.size)
    return { ...item, out: !ring && (position === 'outEnd' || position === 'bestFit' && (width > guess * 0.7 || width > guess * 0.62 * 2 * Math.PI * share)) }
  }))
  const outer = said.flat().filter(item => item?.out), wide = Math.min(area.w * 0.25, Math.max(0, ...outer.map(item => textWidth(item!.text, item!.from.style.size) + 8))), tall = Math.max(0, ...outer.map(item => item!.from.style.size * 1.6))
  const pulled = Math.max(0, ...all.flatMap(series => [...series.pulled.values()])), whole = Math.max(2, Math.min(area.w / 2 - wide, area.h / 2 - tall) - 4), radius = whole / (1 + pulled), cx = area.x + area.w / 2, cy = area.y + area.h / 2
  const inner = ring ? radius * plot.hole : 0, thick = (radius - inner) / all.length
  all.forEach((series, s) => {
    const r1 = ring ? inner + thick * (s + 1) : radius, r0 = ring ? inner + thick * s : 0, marks = new Marks()
    let turn = plot.angle / 360
    series.values.forEach((value, i) => {
      const share = sums[s] ? Math.abs(value ?? 0) / sums[s] : 0
      if (!share) return
      const from = turn, to = turn += share, middle = (from + to) / 2, off = radius * (series.pulled.get(i) ?? series.pulled.get(-1) ?? 0)
      const at = (r: number, part: number, shift = off): Point => [cx + Math.sin(part * 2 * Math.PI) * r + Math.sin(middle * 2 * Math.PI) * shift, cy - Math.cos(part * 2 * Math.PI) * r - Math.cos(middle * 2 * Math.PI) * shift]
      // An arc with its two ends together is not drawn: two halves always are.
      const arc = (r: number, a: number, b: number, sweep: number) => [(a + b) / 2, b].map(part => { const [x, y] = at(r, part); return `A${round(r)},${round(r)} 0 0 ${sweep} ${round(x)},${round(y)}` }).join('')
      const full = share > 0.999999, close = r0 ? `${full ? `Z${poly([at(r0, to)])}` : `L${at(r0, to).map(round).join(',')}`}${arc(r0, to, from, 0)}Z` : full ? 'Z' : `L${at(0, from).map(round).join(',')}Z`
      marks.add(series.colors.has(i) ? series.colors.get(i)! : series.color, `${poly([at(r1, from)])}${arc(r1, from, to, 1)}${close}`)
      const item = said[s][i]
      if (!item) return
      const { style } = item.from, [x, y] = at(item.out ? r1 + style.size * 0.7 : ring ? (r0 + r1) / 2 : r1 * (item.from.position === 'inEnd' ? 0.8 : item.from.position === 'ctr' ? 0.5 : 0.65), middle), side = Math.sin(middle * 2 * Math.PI)
      label(context, x, y, item.out ? fit(item.text, style.size, Math.max(20, side < -0.1 ? x - 2 : side > 0.1 ? pen.width - x - 2 : pen.width)) : item.text, style, !item.out || Math.abs(side) <= 0.1 ? 'middle' : side > 0 ? 'start' : 'end')
    })
    marks.draw(pen, layer, series.line)
  })
  pen.root.appendChild(labels.layer)
}
function drawRadar(context: Context, area: Area, plot: Plot) {
  const { chart, pen, labels } = context, x = chart.axes.get(plot.x), y = chart.axes.get(plot.y), count = Math.max(1, plot.categories.length), all = plot.series.flatMap(series => series.values).filter(value => value !== null)
  const style = x?.style ?? { size: 40 / 3, color: '#000', bold: false, italic: false }, names = x?.deleted || x?.labels === 'none' ? [] : plot.categories, skip = Math.ceil(count / 40)
  const wide = Math.min(area.w * 0.25, Math.max(0, ...names.map(name => textWidth(name, style.size)))) + 8, radius = Math.max(4, Math.min(area.w / 2 - wide, area.h / 2 - style.size * 1.5)), cx = area.x + area.w / 2, cy = area.y + area.h / 2
  const scale = scaleOf(all.reduce((least, value) => Math.min(least, value), Infinity), all.reduce((most, value) => Math.max(most, value), -Infinity), y, { zero: true, most: clamp(Math.floor(radius / (style.size * 1.6)), 2, 8) })
  const at = (i: number, part: number): Point => { const angle = i / count * 2 * Math.PI; return [cx + Math.sin(angle) * radius * part, cy - Math.cos(angle) * radius * part] }
  const back = pen.layer(), marks = pen.layer(), grid = y?.grid ?? { color: '#c4c4c4', width: 1, dash: false }, spokes = Array.from({ length: count }, (_, i) => i)
  pen.path(back, scale.ticks.map(tick => `${poly(spokes.map(i => at(i, clamp(scale.at(tick)))))}Z`).join('') + spokes.filter(i => i % skip === 0).map(i => poly([[cx, cy], at(i, 1)])).join(''), null, grid)
  for (const series of plot.series) {
    const points = series.values.map((value, i): Point | null => value === null ? null : at(i, clamp(scale.at(value)))), ring = `${poly(points.filter(point => point !== null))}Z`
    if (plot.filled) pen.path(marks, ring, series.color, series.line); else { pen.path(marks, ring, null, series.line); drawMarkers(pen, marks, series, points) }
    sayAround(context, series, points, plot.categories, (series.marker?.size ?? 4) / 2 + 3, 't')
  }
  if (y && !y.deleted && y.labels !== 'none') scale.ticks.forEach(tick => pen.text(marks, cx - 5, cy - radius * clamp(scale.at(tick)), formatValue(tick, y.format ?? plot.series[0].format), y.style, 'end'))
  names.forEach((name, i) => { if (i % skip) return; const [px, py] = at(i, 1 + style.size * 0.8 / radius), side = Math.sin(i / count * 2 * Math.PI); pen.text(marks, px, py, fit(name, style.size, wide), style, Math.abs(side) < 0.1 ? 'middle' : side > 0 ? 'start' : 'end') })
  pen.root.appendChild(labels.layer)
}

// ---- Title and legend ----
// The legend at its side; returns the area left for the plot.
function drawLegend({ chart, pen }: Context, area: Area): Area {
  const { legend } = chart
  let entries = legend ? entriesOf(chart).slice(0, MAX_ENTRIES) : []
  if (!legend || !entries.length || area.w < 60 || area.h < 40) return area
  const { style, side } = legend, { size } = style, line = size * 1.45, key = entries.some(entry => entry.line || entry.marker) ? size * 2 : size * 0.7, upright = side === 'left' || side === 'right', layer = pen.layer()
  // Beside a stack, the entries are in the order one sees it.
  if (upright && chart.plots.every(plot => plot.grouping !== 'clustered' && !plot.horizontal)) entries = entries.reverse()
  const longest = upright ? area.w * 0.35 : area.w * 0.6, names = entries.map(entry => fit(entry.text, size, Math.max(20, longest - key - 12))), widths = names.map(name => key + 6 + textWidth(name, size))
  const rows: number[][] = [[]]
  let used = 0
  names.forEach((_, i) => { if (rows.at(-1)!.length && (upright || used + widths[i] + 14 > area.w - 8)) { rows.push([]); used = 0 } rows.at(-1)!.push(i); used += widths[i] + 14 })
  const most = Math.max(1, Math.floor((upright ? area.h - 4 : area.h * 0.35) / line)), shown = rows.slice(0, rows.length > most ? Math.max(1, most - 1) : most), missing = names.length - shown.flat().length
  const width = Math.max(...shown.flat().map(i => widths[i])) + 12, height = (shown.length + (missing && most > 1 ? 1 : 0)) * line
  const top = side === 'top' ? area.y + 2 : side === 'bottom' ? area.y + area.h - height - 2 : area.y + (area.h - height) / 2, left = side === 'right' ? area.x + area.w - width + 4 : area.x + 4
  shown.forEach((row, r) => {
    const y = top + line * (r + 0.5)
    let x = upright ? left : area.x + (area.w - row.reduce((sum, i) => sum + widths[i] + 14, -14)) / 2
    for (const i of row) {
      const entry = entries[i], middle = x + key / 2
      if (entry.line || entry.marker) {
        if (entry.line) pen.path(layer, poly([[x, y], [x + key, y]]), null, entry.line)
        if (entry.marker) { const mark = new Marks(); mark.add(entry.marker.color, sign(entry.marker, middle, y)); mark.draw(pen, layer, null, isOpen(entry.marker)) }
      } else if (entry.color) { const half = size * 0.35; pen.path(layer, `${poly([[middle - half, y - half], [middle + half, y - half], [middle + half, y + half], [middle - half, y + half]])}Z`, entry.color) }
      pen.text(layer, x + key + 6, y, names[i], style, 'start')
      x += widths[i] + 14
    }
  })
  if (missing && most > 1) pen.text(layer, upright ? left + key + 6 : area.x + area.w / 2, top + line * (shown.length + 0.5), `mais ${missing}…`, { ...style, italic: true }, upright ? 'start' : 'middle')
  if (legend.over) return area
  return side === 'top' ? { ...area, y: area.y + height + 6, h: area.h - height - 6 } : side === 'bottom' ? { ...area, h: area.h - height - 6 } : side === 'left' ? { ...area, x: area.x + width, w: area.w - width } : { ...area, w: area.w - width }
}

// The chart drawn at a size. `doc` is the page's document, or another DOM in tests.
export function drawChart(chart: Chart, width: number, height: number, doc: Document = document): SVGSVGElement {
  width = clamp(Number.isFinite(width) ? width : 0, 1, 20_000); height = clamp(Number.isFinite(height) ? height : 0, 1, 20_000)
  const pen = new Pen(doc, width, height, chart.font), context: Context = { chart, pen, labels: { left: MAX_LABELS, layer: pen.make('g', {}) } }
  if (chart.fill || chart.line) {
    const edge = chart.line ? chart.line.width / 2 : 0
    pen.path(pen.root, `${poly([[edge, edge], [width - edge, edge], [width - edge, height - edge], [edge, height - edge]])}Z`, chart.fill ?? null, chart.line)
  }
  let area: Area = { x: 6, y: 6, w: width - 12, h: height - 12 }
  if (area.w < 20 || area.h < 20) return pen.root
  // The title takes at most two fifths of the height; a chart too small for one line of it goes without.
  const room = chart.title ? Math.min(3, Math.floor(area.h * 0.4 / (chart.title.style.size * LINE))) : 0
  if (chart.title && room > 0) {
    const { text, style, over } = chart.title, lines = wrap(text, style.size, area.w * 0.94, room) ?? [fit(text, style.size, area.w * 0.94)], tall = lines.length * style.size * LINE + 4
    pen.text(pen.layer(), area.x + area.w / 2, area.y + style.size * LINE / 2, lines, style)
    if (!over) area = { ...area, y: area.y + tall, h: area.h - tall }
  }
  if (chart.note) { pen.text(pen.layer(), area.x + area.w, area.y + area.h - 6, fit(chart.note, 11, area.w), { size: 11, color: '#767676', bold: false, italic: true }, 'end'); area = { ...area, h: area.h - 14 } }
  area = drawLegend(context, area)
  if (area.w < 20 || area.h < 20) return pen.root
  const round = chart.plots.find(plot => plot.kind === 'pie' || plot.kind === 'doughnut'), radar = chart.plots.find(plot => plot.kind === 'radar')
  if (round) drawPie(context, area, round)
  else if (radar) drawRadar(context, area, radar)
  else drawAxes(context, area, chart.plots)
  return pen.root
}
