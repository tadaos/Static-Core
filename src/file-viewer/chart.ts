// A chart part (c:chartSpace) as a model for chart-view.ts to draw, from the values the file saved with it: bars, lines,
// areas, pies, doughnuts, scatter, bubbles, radar and stock, alone or together, with their axes, title, legend, labels
// and colors (the file's, else the theme's accents in Office's order). A 3D chart is read as its 2D version. What this
// does not read (surfaces, the newer cx: charts, a chart with no saved value) stays as text (chartLines, ooxml.ts); a
// chart of a workbook may take the values it did not save from the cells (xlsx-refs.ts).
// Pure over a DOM parser and a part reader, so it is tested in node with xmldom. Lengths are CSS pixels.
import { formatValue } from './chart-text'
import { child, descendants, elementsOf, readRels, relId, relTarget, type ParseXml, type Parts, type Rel } from './ooxml'
import { attr, channels, colorOf, css, lightness, lineOf, number, schemeColor, themeOf, type Line, type Theme } from './theme'

export type Style = { size: number; color: string; bold: boolean; italic: boolean }
export type Marker = { shape: string; size: number; color: string }
export type Labels = { says: ('series' | 'category' | 'value' | 'percent')[]; separator: string; format?: string; position?: string; style: Style }
export type Series = {
  name: string
  // null: drawn with no fill (the invisible part of a stack).
  color: string | null
  line: Line | null
  marker: Marker | null
  smooth: boolean
  values: (number | null)[]
  xs?: (number | null)[]
  sizes?: (number | null)[]
  // The points with a color of their own, and the ones with a label of their own (a text, or none).
  colors: Map<number, string | null>
  labels: Labels | null
  own: Map<number, Labels | string | null>
  format?: string
  // How far slices are pulled out, in fractions of the radius, by point; -1 is the whole series.
  pulled: Map<number, number>
}
export type Kind = 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'bubble' | 'radar'
export type Plot = {
  kind: Kind
  horizontal: boolean
  grouping: 'clustered' | 'stacked' | 'percent'
  // One series whose points have a color each: the legend lists the points.
  varied: boolean
  gap: number; overlap: number; hole: number; angle: number; filled: boolean
  bubble: { scale: number; byWidth: boolean }
  stock?: { range: Line | null; boxes: { up: string; down: string; gap: number } | null }
  // The axes along the categories (or x) and along the values, by id.
  x: string; y: string
  series: Series[]
  categories: string[]
  dates?: (number | null)[]
}
export type Axis = {
  id: string; kind: 'category' | 'date' | 'value'; deleted: boolean; reversed: boolean
  title?: { text: string; style: Style }
  min?: number; max?: number; major?: number; log?: number
  format?: string
  grid: Line | null; line: Line | null
  labels: 'nextTo' | 'low' | 'high' | 'none'; style: Style; skip?: number
  // Where this axis crosses the other one; between: the categories sit between this axis's marks.
  crosses: 'zero' | 'min' | 'max' | number; between: boolean
}
export type Chart = {
  title?: { text: string; style: Style; over: boolean }
  plots: Plot[]
  axes: Map<string, Axis>
  legend: { side: 'left' | 'right' | 'top' | 'bottom'; over: boolean; style: Style; hidden: Set<number> } | null
  // undefined: the file does not say, and each format has its own usual background.
  fill?: string | null
  line?: Line | null
  plotFill?: string
  font?: string
  blanks: 'gap' | 'zero' | 'span'
  // What the drawing leaves out of a chart beyond the limits.
  note?: string
  // How many pieces the drawing takes from its document's budget.
  weight: number
}

// What one chart may draw: series, points of all of them and of each, slices of a pie, characters of a text.
export const MAX_SERIES = 100, MAX_POINTS = 8000, MAX_EACH = 2000, MAX_SLICES = 300
const MAX_NAME = 200
const clip = (text: string, most = MAX_NAME) => text.length > most ? `${text.slice(0, most - 1)}…` : text

const val = (el: Element | undefined, ...names: string[]) => attr(child(el, ...names), 'val')
const numeric = (el: Element | undefined, ...names: string[]) => { const value = Number.parseFloat(val(el, ...names) ?? ''); return Number.isFinite(value) && Math.abs(value) < 1e100 ? value : undefined }
const within = (value: number | undefined, low: number, high: number, usual: number) => Math.min(high, Math.max(low, value ?? usual))
// A yes or no: an element with no value says yes.
const flag = (el: Element | undefined, name: string, absent = false) => { const item = child(el, name); return item ? ['', '1', 'true'].includes(item.getAttribute('val') ?? '') : absent }
const amount = (text: string | undefined): number | null => { const value = text?.trim() ? Number(text) : Number.NaN; return Number.isFinite(value) && Math.abs(value) < 1e100 ? value : null }

// ---- Values ----
// The cells behind a reference the chart saved no values for, in its order: what each one shows, and its number. `count`
// includes the empty ones; `format` is the first number's. null when the reference does not lead to cells at hand.
export type Saved = { cells: { at: number; text: string; value: number | null }[]; count: number; format?: string }
// visible: without the cells of hidden rows and columns.
export type Resolve = (formula: string, visible: boolean) => Saved | null
type Cells = { resolve: Resolve; visible: boolean; read: Map<string, Cache> }
// texts: what the cells of a category show, when the chart gives them no format. lost: a reference that was not resolved.
type Cache = { points: Map<number, string>; count: number; format?: string; texts?: Map<number, string>; lost?: true }
// The values of a reference from its cells: names and categories as shown, the others only where there is a number.
function fromCells(el: Element, given: string | undefined, { resolve, visible, read }: Cells): Cache | undefined {
  const ref = child(el, 'numRef') ?? child(el, 'strRef'), formula = child(ref, 'f')?.textContent
  if (!ref || !formula) return undefined
  const name = el.localName === 'tx', category = el.localName === 'cat', shown = name || category && ref.localName === 'strRef'
  const key = JSON.stringify([name, category, shown, given, formula])
  let cache = read.get(key)
  if (cache) return cache
  const saved = resolve(formula, visible && !name)
  if (!saved) cache = { points: new Map(), count: 0, lost: true }
  else {
    const points = new Map<number, string>(), texts = category && !shown && !given ? new Map<number, string>() : undefined
    for (const { at, text, value } of saved.cells) {
      if (shown) points.set(at, text); else if (value !== null) points.set(at, String(value)); else if (category) points.set(at, text)
      texts?.set(at, text)
    }
    cache = { points, count: saved.count, format: shown ? undefined : given ?? saved.format, texts }
  }
  read.set(key, cache)
  return cache
}
// The points saved for a reference (or written in place); of several category levels, the innermost. The ones the file
// did not save come from the cells, when there are any to ask.
function cacheOf(el: Element | undefined, cells?: Cells): Cache {
  const holder = el && elementsOf(el).flatMap(item => [item, ...elementsOf(item)]).find(item => /^(num|str|multiLvlStr)(Cache|Lit)$/.test(item.localName))
  const points = new Map<number, string>()
  let count = 0
  for (const point of holder ? elementsOf(child(holder, 'lvl') ?? holder) : []) if (point.localName === 'pt') {
    const at = Number(point.getAttribute('idx'))
    if (!Number.isInteger(at) || at < 0 || at > 1e9 || points.has(at)) continue
    points.set(at, child(point, 'v')?.textContent ?? '')
    count = Math.max(count, at + 1)
  }
  // The count the file declares, when it is one of a real chart (it may be larger than the points it saved).
  const said = numeric(holder, 'ptCount') ?? 0, format = child(holder, 'formatCode')?.textContent || undefined
  return (el && cells && !points.size && said <= 0 ? fromCells(el, format, cells) : undefined) ?? { points, count: said <= MAX_EACH ? Math.max(count, Math.trunc(said)) : count, format }
}
const wordsOf = (el: Element | undefined) => descendants(el, 'p').map(p => elementsOf(p).map(item => child(item, 't')?.textContent ?? '').join('')).join(' ').replace(/\s+/g, ' ').trim()
const nameOf = (tx: Element | undefined, cells?: Cells) => clip(child(tx, 'v')?.textContent || [...cacheOf(tx, cells).points.values()].join(' '))

// ---- Colors and text ----
const OFFICE = ['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47']
// The lightness Office gives each new round of the six accents.
const ROUNDS = [[1, 0], [0.6, 0], [0.8, 0.2], [0.8, 0], [0.6, 0.4], [0.5, 0], [0.7, 0.3], [0.7, 0], [0.5, 0.5]]
export function accent(theme: Theme, index: number): string {
  const at = Math.max(0, Math.trunc(index)), [mod, off] = ROUNDS[Math.trunc(at / 6) % ROUNDS.length]
  return css(lightness(channels(schemeColor(theme, `accent${at % 6 + 1}`)) ?? channels(OFFICE[at % 6])!, l => l * mod + off))
}
// The color of a fill (of a gradient or a pattern, one of its colors); null for none, undefined when the file says nothing.
function fillOf(props: Element | undefined, theme: Theme): string | null | undefined {
  if (child(props, 'noFill')) return null
  return colorOf(child(props, 'solidFill'), theme) ?? colorOf(child(props, 'gradFill', 'gsLst', 'gs'), theme) ?? colorOf(child(props, 'pattFill', 'fgClr'), theme)
}
const said = (props: Element | undefined, theme: Theme, usual: Line | null): Line | null => child(props, 'ln') ? child(props, 'ln', 'noFill') ? null : lineOf(child(props, 'ln'), theme, usual?.color) ?? null : usual
function styleOf(el: Element | undefined, theme: Theme, base: Style): Style {
  const all = [descendants(child(el, 'tx', 'rich'), 'rPr')[0], child(el, 'tx', 'rich', 'p', 'pPr', 'defRPr'), child(el, 'txPr', 'p', 'pPr', 'defRPr')]
  const value = (name: string) => all.map(item => attr(item, name)).find(Boolean), size = Number(value('sz')), on = (name: string, usual: boolean) => { const text = value(name); return text ? text === '1' || text === 'true' : usual }
  return { size: size > 0 ? Math.min(400, size / 75) : base.size, color: all.map(item => colorOf(child(item, 'solidFill'), theme)).find(Boolean) ?? base.color, bold: on('b', base.bold), italic: on('i', base.italic) }
}
function labelsOf(el: Element | undefined, theme: Theme, base: Style): Labels | null {
  if (!el || flag(el, 'delete')) return null
  const says = ([['showSerName', 'series'], ['showCatName', 'category'], ['showVal', 'value'], ['showPercent', 'percent']] as const).filter(([name]) => flag(el, name)).map(([, kind]) => kind)
  const format = child(el, 'numFmt')
  return says.length ? { says, separator: clip(child(el, 'separator')?.textContent || '; ', 5), format: flagged(format, 'sourceLinked') ? undefined : attr(format, 'formatCode'), position: val(el, 'dLblPos'), style: styleOf(el, theme, base) } : null
}
const flagged = (el: Element | undefined, name: string) => ['1', 'true'].includes(el?.getAttribute(name) ?? '')

// ---- Plots ----
const KINDS: Record<string, Kind> = {
  barChart: 'bar', bar3DChart: 'bar', lineChart: 'line', line3DChart: 'line', stockChart: 'line', areaChart: 'area', area3DChart: 'area',
  pieChart: 'pie', pie3DChart: 'pie', ofPieChart: 'pie', doughnutChart: 'doughnut', scatterChart: 'scatter', bubbleChart: 'bubble', radarChart: 'radar'
}
const AUTO_MARKERS = ['diamond', 'square', 'triangle', 'x', 'star', 'circle']
type Reading = { theme: Theme; base: Style; date1904: boolean; axes: Map<string, Axis>; step: number; each: number; cells?: Cells }

function seriesOf(ser: Element, at: number, kind: Kind, plot: Element, data: Cache, { theme, base, step, each, cells }: Reading): Series {
  const props = child(ser, 'spPr'), index = within(numeric(ser, 'idx'), 0, 1e6, at), auto = accent(theme, index), lines = kind === 'line' || kind === 'scatter' || kind === 'radar' && val(plot, 'radarStyle') !== 'filled'
  // The kept points: one of every `step`.
  const kept = (cache: Cache) => Array.from({ length: Math.min(each, Math.ceil(cache.count / step)) }, (_, i) => amount(cache.points.get(i * step)))
  const place = (el: Element) => { const point = numeric(el, 'idx') ?? -1; return point >= 0 && point % step === 0 && point / step < each ? point / step : -1 }
  const style = val(plot, kind === 'radar' ? 'radarStyle' : 'scatterStyle') ?? 'marker'
  const filled = fillOf(props, theme)
  const line = said(props, theme, !lines || kind === 'scatter' && val(plot, 'scatterStyle') === 'marker' ? null : { color: auto, width: 3, dash: false })
  const mark = child(ser, 'marker'), symbol = val(mark, 'symbol'), marks = kind === 'line' ? flag(plot, 'marker') : kind === 'radar' ? style === 'marker' : !/^(line|smooth)$/.test(style)
  const shown = lines && symbol !== 'none' && (!!symbol && symbol !== 'auto' || marks)
  const marker = shown ? { shape: symbol && symbol !== 'auto' ? symbol : AUTO_MARKERS[index % AUTO_MARKERS.length], size: within(numeric(mark, 'size'), 2, 72, 5) * 4 / 3, color: fillOf(child(mark, 'spPr'), theme) ?? said(child(mark, 'spPr'), theme, null)?.color ?? line?.color ?? auto } : null
  const colors = new Map<number, string | null>(), pulled = new Map<number, number>(), own = new Map<number, Labels | string | null>()
  const pull = (el: Element, point: number) => { const by = numeric(el, 'explosion'); if (by) pulled.set(point, within(by, 0, 100, 0) / 100) }
  pull(ser, -1)
  for (const point of elementsOf(ser)) if (point.localName === 'dPt') {
    const i = place(point), color = fillOf(child(point, 'spPr'), theme) ?? (lines ? fillOf(child(point, 'marker', 'spPr'), theme) : undefined)
    if (i < 0) continue
    if (color !== undefined) colors.set(i, color)
    pull(point, i)
  }
  const written = child(ser, 'dLbls') ?? child(plot, 'dLbls')
  for (const label of written ? elementsOf(written) : []) if (label.localName === 'dLbl') { const i = place(label); if (i >= 0) own.set(i, flag(label, 'delete') ? null : clip(wordsOf(child(label, 'tx', 'rich'))) || labelsOf(label, theme, base)) }
  return {
    name: nameOf(child(ser, 'tx'), cells) || `Série ${at + 1}`, color: lines ? line?.color ?? marker?.color ?? auto : filled === undefined ? auto : filled, line, marker,
    smooth: lines && flag(ser, 'smooth'), values: kept(data), colors, labels: labelsOf(written, theme, base), own, format: data.format, pulled
  }
}

function plotOf(el: Element, written: Element[], first: number, reading: Reading): Plot {
  const { theme, date1904, axes, step, each, cells } = reading, kind = KINDS[el.localName], points = kind === 'scatter' || kind === 'bubble'
  const caches = written.map(ser => cacheOf(child(ser, points ? 'yVal' : 'val'), cells)), series = written.map((ser, i) => seriesOf(ser, first + i, kind, el, caches[i], reading))
  const ids = elementsOf(el).filter(item => item.localName === 'axId').map(item => item.getAttribute('val') ?? ''), known = ids.filter(id => axes.has(id))
  // A category axis is always the first of its pair; of two value axes, the first is x.
  const x = known.find(id => axes.get(id)!.kind !== 'value') ?? known[0] ?? 'x', y = known.find(id => id !== x && axes.get(id)!.kind === 'value') ?? 'y'
  const words = cacheOf(written.map(ser => child(ser, 'cat')).find(Boolean), cells), axis = axes.get(x), format = axis?.format ?? words.format
  const count = Math.max(0, ...series.map(item => item.values.length), Math.min(each, points ? 0 : Math.ceil(words.count / step)))
  const numbers = words.format !== undefined
  const categories = Array.from({ length: count }, (_, i) => { const shown = axis?.format ? undefined : words.texts?.get(i * step), text = shown ?? words.points.get(i * step), value = numbers && shown === undefined ? amount(text) : null; return value === null ? clip(text ?? (words.points.size ? '' : String(i * step + 1))) : formatValue(value, format, date1904) })
  const dates = axis?.kind === 'date' && numbers ? categories.map((_, i) => amount(words.points.get(i * step))) : undefined
  if (points) series.forEach((item, s) => {
    const xs = cacheOf(child(written[s], 'xVal'), cells), sizes = cacheOf(child(written[s], 'bubbleSize'), cells)
    // Words instead of numbers for x: the points are numbered.
    const usable = [...xs.points.values()].some(text => amount(text) !== null)
    item.xs = item.values.map((_, i) => usable ? amount(xs.points.get(i * step)) : i * step + 1)
    if (kind === 'bubble') item.sizes = item.values.map((_, i) => sizes.points.size ? amount(sizes.points.get(i * step)) : 1)
  })
  const round = kind === 'pie' || kind === 'doughnut', varied = flag(el, 'varyColors', round) && (round || written.length === 1 && kind === 'bar')
  if (varied) for (const [s, item] of series.entries()) if (round || fillOf(child(written[s], 'spPr'), theme) === undefined) for (let i = 0; i < item.values.length; i++) if (!item.colors.has(i)) item.colors.set(i, fillOf(child(written[s], 'spPr'), theme) ?? accent(theme, i * step))
  const grouping = val(el, 'grouping'), boxes = child(el, 'upDownBars')
  return {
    kind, horizontal: kind === 'bar' && val(el, 'barDir') === 'bar', grouping: grouping === 'stacked' ? 'stacked' : grouping === 'percentStacked' ? 'percent' : 'clustered', varied,
    gap: within(numeric(el, 'gapWidth'), 0, 500, 150) / 100, overlap: within(numeric(el, 'overlap'), -100, 100, 0) / 100,
    hole: within(numeric(el, 'holeSize'), 10, 90, 50) / 100, angle: within(numeric(el, 'firstSliceAng'), 0, 360, 0), filled: val(el, 'radarStyle') === 'filled',
    bubble: { scale: within(numeric(el, 'bubbleScale'), 1, 300, 100) / 100, byWidth: val(el, 'sizeRepresents') === 'w' },
    ...(el.localName === 'stockChart' || boxes || child(el, 'hiLowLines') ? { stock: {
      range: child(el, 'hiLowLines') ? said(child(el, 'hiLowLines', 'spPr'), theme, { color: '#595959', width: 1, dash: false }) : null,
      boxes: boxes ? { up: fillOf(child(boxes, 'upBars', 'spPr'), theme) ?? '#ffffff', down: fillOf(child(boxes, 'downBars', 'spPr'), theme) ?? '#404040', gap: within(numeric(boxes, 'gapWidth'), 0, 500, 150) / 100 } : null
    } } : {}),
    x, y, series, categories, ...(dates?.some(date => date !== null) ? { dates } : {})
  }
}

const GRAY = '#868686'
function axisOf(el: Element, theme: Theme, base: Style, cells?: Cells): Axis {
  const scaling = child(el, 'scaling'), format = child(el, 'numFmt'), title = child(el, 'title'), text = clip(wordsOf(child(title, 'tx', 'rich')) || nameOf(child(title, 'tx'), cells))
  const labels = val(el, 'tickLblPos'), crosses = val(el, 'crosses'), at = numeric(el, 'crossesAt'), major = numeric(el, 'majorUnit'), log = numeric(scaling, 'logBase'), skip = numeric(el, 'tickLblSkip')
  return {
    id: val(el, 'axId') ?? '', kind: el.localName === 'valAx' ? 'value' : el.localName === 'dateAx' ? 'date' : 'category', deleted: flag(el, 'delete'), reversed: val(scaling, 'orientation') === 'maxMin',
    ...(text ? { title: { text, style: styleOf(title, theme, { ...base, bold: true }) } } : {}),
    min: numeric(scaling, 'min'), max: numeric(scaling, 'max'), major: major && major > 0 ? major : undefined, log: log && log >= 2 && log <= 1000 ? log : undefined,
    format: format && !flagged(format, 'sourceLinked') ? attr(format, 'formatCode') : undefined,
    grid: child(el, 'majorGridlines') ? said(child(el, 'majorGridlines', 'spPr'), theme, { color: '#c4c4c4', width: 1, dash: false }) : null, line: said(child(el, 'spPr'), theme, { color: GRAY, width: 1, dash: false }),
    labels: labels === 'low' || labels === 'high' || labels === 'none' ? labels : 'nextTo', style: styleOf(el, theme, base), skip: skip && skip >= 1 ? Math.trunc(skip) : undefined,
    crosses: at ?? (crosses === 'min' || crosses === 'max' ? crosses : 'zero'), between: val(el, 'crossBetween') !== 'midCat'
  }
}

// The model of a chart part; null for what is not drawn (it stays as text). resolve: the cells of its workbook, for the
// values the part does not carry.
export function readChart(root: Element, given: Theme, resolve?: Resolve): Chart | null {
  const chart = child(root, 'chart'), area = child(chart, 'plotArea'), override = child(root, 'clrMapOvr')
  const theme = override?.attributes.length ? { ...given, map: new Map([...given.map, ...Array.from(override.attributes, item => [item.localName, item.value] as const)]) } : given
  const written = area ? elementsOf(area).filter(el => /Chart$/.test(el.localName)) : []
  if (!written.length || written.some(el => !Object.hasOwn(KINDS, el.localName))) return null
  // In the order the chart draws them, up to the limit.
  let left = MAX_SERIES
  const all = written.map(el => elementsOf(el).filter(item => item.localName === 'ser').map((item, at) => [numeric(item, 'order') ?? at, item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item))
  const groups = all.map(items => { const kept = items.slice(0, left); left -= kept.length; return kept }), total = groups.flat().length
  if (!total) return null
  const cells: Cells | undefined = resolve && { resolve, visible: flag(chart, 'plotVisOnly'), read: new Map() }
  // A series whose values are not at hand would be missing from the drawing with no notice.
  if (cells && groups.flat().some(ser => cacheOf(child(ser, 'val') ?? child(ser, 'yVal'), cells).lost)) return null
  const longest = groups.flat().reduce((most, ser) => ['val', 'yVal', 'cat'].reduce((sum, name) => Math.max(sum, cacheOf(child(ser, name), cells).count), most), 0)
  const each = Math.min(MAX_EACH, Math.max(20, Math.trunc(MAX_POINTS / total))), step = Math.max(1, Math.ceil(longest / each))
  if (written.some(el => /pie|doughnut/i.test(el.localName)) && longest > MAX_SLICES) return null
  const base = styleOf(root, theme, { size: 40 / 3, color: css(channels(schemeColor(theme, 'tx1')) ?? [0, 0, 0]), bold: false, italic: false }), sized = !!attr(child(root, 'txPr', 'p', 'pPr', 'defRPr'), 'sz')
  const axes = new Map(elementsOf(area!).filter(el => /^(cat|val|date)Ax$/.test(el.localName)).map(el => { const axis = axisOf(el, theme, base, cells); return [axis.id, axis] as const }))
  const reading: Reading = { theme, base, date1904: flag(root, 'date1904'), axes, step, each, cells }
  let first = 0
  const plots = written.map((el, i) => { const plot = plotOf(el, groups[i], first, reading); first += groups[i].length; return plot }).filter(plot => plot.series.length)
  if (!plots.some(plot => plot.series.some(series => series.values.some(value => value !== null)))) return null
  const title = child(chart, 'title'), series = plots.flatMap(plot => plot.series)
  const text = flag(chart, 'autoTitleDeleted') && !title ? '' : clip(wordsOf(child(title, 'tx', 'rich')) || (child(title, 'tx') ? nameOf(child(title, 'tx'), cells) : series.length === 1 && child(groups.flat()[0], 'tx') ? series[0].name : ''), 500)
  const legend = child(chart, 'legend'), hidden = legend ? elementsOf(legend).filter(el => el.localName === 'legendEntry' && flag(el, 'delete')).map(el => numeric(el, 'idx') ?? -1) : []
  const props = child(root, 'spPr'), dropped = all.flat().length - total
  const notes = [step > 1 ? `1 de cada ${step} pontos desenhado` : '', dropped > 0 ? `${dropped} séries fora do desenho` : ''].filter(Boolean)
  const points = series.reduce((sum, item) => sum + item.values.length, 0)
  return {
    ...(text ? { title: { text, style: styleOf(title, theme, { ...base, size: sized ? base.size * 1.2 : 56 / 3, bold: true }), over: flag(title, 'overlay') } } : {}),
    plots, axes, fill: fillOf(props, theme), line: child(props, 'ln') ? said(props, theme, { color: GRAY, width: 1, dash: false }) : undefined, plotFill: fillOf(child(area, 'spPr'), theme) ?? undefined,
    legend: legend ? { side: ({ l: 'left', t: 'top', b: 'bottom' } as const)[val(legend, 'legendPos') ?? ''] ?? 'right', over: flag(legend, 'overlay'), style: styleOf(legend, theme, base), hidden: new Set(hidden) } : null,
    font: [child(root, 'txPr', 'p', 'pPr', 'defRPr', 'latin')].map(el => attr(el, 'typeface')).find(face => face && !face.startsWith('+')) ?? theme.fonts.minor,
    blanks: ({ zero: 'zero', span: 'span' } as const)[val(chart, 'dispBlanksAs') ?? ''] ?? 'gap',
    ...(notes.length ? { note: notes.join('; ') } : {}), weight: 40 + series.length * 2 + Math.ceil(points / 5)
  }
}

// The charts of one package share a budget: a part is read once for each palette, however many drawings point to it, and
// a small file cannot ask for the same heavy chart thousands of times.
const PACKAGE_WEIGHT = 300_000, READ_WEIGHT = 500
const chartsOf = new WeakMap<Parts, { read: Map<string, Promise<Chart | null>>; left: number }>()
// The chart inside a graphicFrame, a Word drawing or a sheet's drawing; null when it is not one or is not drawn.
export async function chartOf(parts: Parts, parse: ParseXml, rels: Rel[], from: string, graphic: Element, theme: Theme, resolve?: Resolve): Promise<Chart | null> {
  const data = descendants(graphic, 'graphicData')[0], inner = data && elementsOf(data)[0]
  const path = inner?.localName === 'chart' ? relTarget(rels, from, { id: relId(inner) }) : null
  if (!path || !parts.has(path)) return null
  let shared = chartsOf.get(parts)
  if (!shared) chartsOf.set(parts, shared = { read: new Map(), left: PACKAGE_WEIGHT })
  if (shared.left <= 0) return null
  const key = JSON.stringify([path, [...theme.colors], [...theme.map], theme.fonts.minor])
  let read = shared.read.get(key)
  if (!read) shared.read.set(key, read = parts.text(path).then(async text => {
    shared.left -= Math.ceil(text.length / READ_WEIGHT)
    // A chart pasted with the colors of where it came from carries them.
    const own = relTarget(await readRels(parts, parse, path), path, { type: 'themeOverride' })
    return readChart(parse(text).documentElement, own && parts.has(own) ? { ...themeOf(parse(await parts.text(own)).documentElement, theme.map), fonts: theme.fonts } : theme, resolve)
  }))
  const chart = await read
  if (!chart) return null
  shared.left -= chart.weight
  return shared.left > 0 ? chart : null
}

// ---- Legend ----
export type Entry = { text: string; color: string | null; line: Line | null; marker: Marker | null }
// What the legend lists: the series, or the points of a pie (and of a single series with a color for each).
export function entriesOf({ plots, legend }: Chart): Entry[] {
  const solo = plots.length === 1 && plots[0].varied ? plots[0] : undefined
  const entries = solo ? solo.categories.map((text, i): Entry => ({ text, color: solo.series[0].colors.get(i) ?? null, line: null, marker: null }))
    : plots.flatMap(plot => plot.series.map((series): Entry => ({ text: series.name, ...(['line', 'scatter', 'radar'].includes(plot.kind) && !plot.filled ? { color: null, line: series.line, marker: series.marker } : { color: series.color, line: null, marker: null }) })))
  return entries.filter((_, i) => !legend?.hidden.has(i))
}
