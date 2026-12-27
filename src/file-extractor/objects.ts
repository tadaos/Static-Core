// The charts, pictures, diagrams and embedded objects of a document, described for the agents next to its text (which
// they never change). A part is reached only through an internal relationship of the part being read, with the ZIP
// reader's checks and a budget of its own. What cannot be read is said with what is known: it never fails the read.
import {
  FILE_EXTRACT_OBJECT_BYTES, FILE_OBJECT_CHARS, FILE_OBJECT_LINES, FILE_OBJECT_POINTS, FILE_OBJECT_SERIES, FILE_OBJECTS, FILE_OBJECTS_BYTES,
  XLSX_MAX_COLUMNS, XLSX_MAX_ROWS, XlsxSheetName, fileObjectBytes, type FileObject, type FileObjects, type FilePlotType
} from '../../packages/protocol/file'
import { xlsxAddress } from '../../packages/protocol/xlsx-address'
import { child, descendants, elementsOf, paragraphText, relId } from '../file-viewer/ooxml'
import { related, relations, relationsPath, xml, type Relation } from './office'
import { newClock, type SliceClock } from './slice'
import type { OfficeZip } from './zip'

type Chart = Extract<FileObject, { kind: 'chart' }>
type Series = Chart['series'][number]
type Source = { element: Element; anchor?: string }

// What reading objects may take, so that it never makes a readable text time out: XML of one part and of all of them in
// one extraction, and how late in a slice (2.5 s for a document, 45 s for a workbook) one more object may be started. One
// part is the most that runs without looking at the clock. item: the objects of one item, or of one sheet, since all the
// sheets share a response.
const MB = 1024 * 1024
const DOCUMENT = { part: MB, all: 4 * MB, late: 1000, item: FILE_OBJECTS_BYTES }
const WORKBOOK = { part: 2 * MB, all: 8 * MB, late: 20_000, item: 16 * 1024 }
// All the object reading of one extraction, in ms.
const TOTAL_MS = 5000
// How many elements are looked at between two looks at the clock.
const STEP = 1000
const FORMAT_CHARS = 255
const REFERENCE_CHARS = 8192
// One object leaves room for the others of its item.
const OBJECT_BYTES = 24 * 1024
// Saved values of a workbook chart are repeated only when they are few: the agent reads the cells they come from.
const SHEET_POINTS = 24
const chartNs = ['http://schemas.openxmlformats.org/drawingml/2006/chart', 'http://purl.oclc.org/ooxml/drawingml/chart']
const diagramNs = ['http://schemas.openxmlformats.org/drawingml/2006/diagram', 'http://purl.oclc.org/ooxml/drawingml/diagram']
const sheetDrawingNs = ['http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing', 'http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing']

function clip(text: string): string {
  if (text.length <= FILE_OBJECT_CHARS) return text
  const last = text.charCodeAt(FILE_OBJECT_CHARS - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? FILE_OBJECT_CHARS - 1 : FILE_OBJECT_CHARS)
}
const some = <K extends string>(key: K, text: string | null | undefined) => (text?.trim() ? { [key]: clip(text.trim()) } : {}) as Partial<Record<K, string>>
const naming = (props: Element | undefined) => ({
  ...some('name', props?.getAttribute('name')), ...some('description', props?.getAttribute('descr') || props?.getAttribute('title'))
})

// ---- Charts ----
const PLOTS: Record<string, FilePlotType> = {
  barChart: 'column', bar3DChart: 'column', lineChart: 'line', line3DChart: 'line', areaChart: 'area', area3DChart: 'area',
  pieChart: 'pie', pie3DChart: 'pie', ofPieChart: 'pie', doughnutChart: 'doughnut', scatterChart: 'scatter', bubbleChart: 'bubble',
  radarChart: 'radar', stockChart: 'stock', surfaceChart: 'surface', surface3DChart: 'surface'
}
const val = (el: Element | undefined, ...names: string[]) => child(el, ...names)?.getAttribute('val') ?? undefined
const numeric = (text: string | undefined) => { const value = text?.trim() ? Number(text) : NaN; return Number.isFinite(value) ? value : null }

// The cells a series comes from, only when they are of the workbook itself: a list of cells, ranges, whole columns or rows
// with their sheet, or a defined name. Another workbook, a path or a link is not repeated, only said to be external.
const NAME = /^(?:([^\s'!,:()[\]\\/]+)!)?[\p{L}_][\p{L}\p{N}_.]*$/u
function local(text: string): boolean {
  if (NAME.test(text)) return true
  const inner = text.startsWith('(') && text.endsWith(')') ? text.slice(1, -1) : text
  const next = /\s*(?:'((?:[^']|'')+)'|([^\s'!,:()[\]\\/]+))!(?:\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d{1,7}:\$?\d{1,7})\s*(,|$)/iy
  for (;;) {
    const [, quoted, bare, end] = next.exec(inner) ?? []
    if (!XlsxSheetName.safeParse(quoted?.replaceAll("''", "'") ?? bare).success) return false
    if (!end) return true
  }
}
function reference(key: 'nameRef' | 'categoriesRef' | 'valuesRef' | 'xRef', el: Element | undefined): Partial<Series> {
  const text = (el && elementsOf(el).map(item => child(item, 'f')?.textContent).find(Boolean))?.slice(0, REFERENCE_CHARS + 1).trim()
  if (!text) return {}
  // One too long to give whole is left out: cut, it would name other cells.
  if (text.length <= REFERENCE_CHARS && local(text)) return text.length <= FILE_OBJECT_CHARS ? { [key]: text } : {}
  return /[[\\/]/.test(text) ? { external: true } : {}
}

type Saved = { points: string[]; format: string; cut: boolean }
// The points saved for a reference, or written in place; of several category levels, the innermost.
function saved(el: Element | undefined): Saved | undefined {
  const holder = el && elementsOf(el).flatMap(item => [item, ...elementsOf(item)]).find(item => /^(num|str|multiLvlStr)(Cache|Lit)$/.test(item.localName))
  if (!holder) return
  const points: string[] = []
  let cut = false
  for (const point of elementsOf(child(holder, 'lvl') ?? holder)) {
    const at = Number(point.getAttribute('idx') || NaN)
    if (point.localName !== 'pt' || !Number.isInteger(at) || at < 0) continue
    if (at >= FILE_OBJECT_POINTS) cut = true
    else points[at] ??= child(point, 'v')?.textContent ?? ''
  }
  return points.length ? { points: Array.from(points, text => text ?? ''), format: child(holder, 'formatCode')?.textContent?.slice(0, FORMAT_CHARS) ?? '', cut } : undefined
}
// A category as text; a date saved as a serial number, in ISO. The format is short here: a run of [ costs its square.
function categories({ points, format }: Saved, date1904: boolean): string[] {
  const code = format.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, ''), dated = /[dmyh]/i.test(code) && !/[#0?]|general/i.test(code.replace(/s\.0+/gi, 's'))
  return points.map(text => {
    const number = dated ? numeric(text) : null, serial = number === null ? -1 : number + (date1904 ? 1462 : 0)
    if (serial < 0 || serial > 2_958_465) return clip(text)
    const date = new Date(Math.round((serial - 25569) * 86400) * 1000).toISOString()
    return date.endsWith('T00:00:00.000Z') ? date.slice(0, 10) : date.slice(0, 19)
  })
}

function readChart(root: Element, workbook: boolean): Chart {
  const chart = child(root, 'chart'), area = child(chart, 'plotArea'), date1904 = ['1', 'true'].includes(val(root, 'date1904') ?? '')
  const plots = (area ? elementsOf(area) : []).filter(el => /Chart$/.test(el.localName)).map((el): Pick<Series, 'grouping'> & { type: FilePlotType; series: Element[] } => {
    const type = PLOTS[el.localName] ?? 'other', grouping = val(el, 'grouping')
    return {
      type: type === 'column' && val(el, 'barDir') === 'bar' ? 'bar' : type,
      ...(grouping === 'stacked' ? { grouping } : grouping === 'percentStacked' ? { grouping: 'percent' } : {}),
      series: elementsOf(el).filter(item => item.localName === 'ser').map((item, at) => [numeric(val(item, 'order')) ?? at, item] as const)
        .sort((a, b) => a[0] - b[0]).map(([, item]) => item)
    }
  })
  const [main] = plots, combo = plots.some(plot => plot.type !== main.type || plot.grouping !== main.grouping)
  const written = plots.flatMap(({ series, ...plot }) => series.map(item => ({ item, plot })))
  let cut = written.length > FILE_OBJECT_SERIES, cached = false, shared: string | undefined
  const series = written.slice(0, FILE_OBJECT_SERIES).map(({ item, plot }): Series => {
    const [tx, cat, value, x, size] = ['tx', 'cat', 'val', 'xVal', 'bubbleSize'].map(name => child(item, name))
    const y = value ?? child(item, 'yVal'), read = [cat, y, x, size].map(saved)
    const [words, numbers, across, sizes] = read
    const refs: Partial<Series> = workbook ? { ...reference('nameRef', tx), ...reference('categoriesRef', cat), ...reference('valuesRef', y), ...reference('xRef', x) } : {}
    cached ||= !!numbers
    const output: Series = { ...some('name', child(tx, 'v')?.textContent || saved(tx)?.points.join(' ')), ...(combo ? plot : {}) }
    if (!refs.valuesRef || read.every(part => !part || part.points.length <= SHEET_POINTS && !part.cut)) {
      cut ||= read.some(part => part?.cut)
      const names = words && categories(words, date1904), key = names && JSON.stringify(names)
      if (names && key !== shared) output.categories = names
      shared ??= key
      if (numbers) output.values = numbers.points.map(numeric)
      // Words along x: the points are only numbered.
      if (across?.points.some(text => numeric(text) !== null)) output.x = across.points.map(numeric)
      else if (across && !names) output.categories = across.points.map(clip)
      if (sizes) output.sizes = sizes.points.map(numeric)
    }
    return { ...output, ...refs }
  })
  const title = child(chart, 'title'), tx = child(title, 'tx')
  const said = descendants(child(tx, 'rich'), 'p').map(paragraphText).join(' ').replace(/\s+/g, ' ') || saved(tx)?.points.join(' ')
  return {
    // With a title and no text for it, Office shows the name of the only series.
    kind: 'chart', ...some('title', said || (title && !tx && series.length === 1 ? series[0].name : '')),
    type: combo ? 'combo' : main?.type ?? 'other', ...(!combo && main?.grouping ? { grouping: main.grouping } : {}),
    series, ...(cached ? {} : { cached: false }), ...(cut ? { truncated: true } : {})
  }
}

// ---- Room ----
function shorter(chart: Chart, points: number, count: number): Chart {
  const some = <T>(list: T[] | undefined) => points && list ? list.slice(0, points) : undefined
  return { ...chart, truncated: true, series: chart.series.slice(0, count).map(({ categories, values, x, sizes, ...rest }) => {
    const kept = { categories: some(categories), values: some(values), x: some(x), sizes: some(sizes) }
    return { ...rest, ...Object.fromEntries(Object.entries(kept).filter(([, list]) => list)) }
  }) }
}
// The object in at most `room` bytes: a chart loses points, then series; a diagram, lines.
function fit(object: FileObject, room: number): FileObject | undefined {
  if (fileObjectBytes(object) <= room) return object
  if (object.kind === 'chart') {
    const count = object.series.length
    let points = Math.max(0, ...object.series.flatMap(({ categories, values, x, sizes }) => [categories, values, x, sizes].map(list => list?.length ?? 0)))
    while (points) {
      points = points >> 1
      const cut = shorter(object, points, count)
      if (fileObjectBytes(cut) <= room) return cut
    }
    for (let series = count >> 1; ; series >>= 1) {
      const cut = shorter(object, 0, series)
      if (fileObjectBytes(cut) <= room) return cut
      if (!series) return
    }
  }
  if (object.kind === 'diagram') for (let lines = object.text.length >> 1; lines; lines >>= 1) {
    const cut = { ...object, text: object.text.slice(0, lines), truncated: true as const }
    if (fileObjectBytes(cut) <= room) return cut
  }
}

// ---- Drawings ----
type Drawn = { kind: 'chart' | 'chartex' | 'image' | 'diagram' | 'object' | 'vml'; element: Element; props?: Element }
const INNER: Record<string, Drawn['kind']> = { chart: 'chart', relIds: 'diagram', pic: 'image' }
// In document order, one at a time so that the caller stops at its limits. Deleted text and the older copy of a drawing
// (mc:Fallback) are skipped. null: nothing found yet, for the caller to look at the clock.
function* drawn(root: Element): Generator<Drawn | null> {
  const stack = [root]
  let seen = 0
  for (let el = stack.pop(); el; el = stack.pop()) {
    const name = el.localName
    if (++seen % STEP === 0) yield null
    if (name === 'del' || name === 'moveFrom' || name === 'Fallback') continue
    if (name === 'pic') { yield { kind: 'image', element: el, props: child(el, 'nvPicPr', 'cNvPr') }; continue }
    if (name === 'imagedata') { yield { kind: 'vml', element: el }; continue }
    if (name === 'object') {
      const embedded = child(el, 'OLEObject')
      if (embedded) { yield { kind: 'object', element: embedded }; continue }
    }
    if (name === 'inline' || name === 'anchor' || name === 'graphicFrame') {
      const data = child(el, 'graphic', 'graphicData'), inner = data && elementsOf(data)[0], what = inner?.localName ?? ''
      const props = name === 'graphicFrame' ? child(el, 'nvGraphicFramePr', 'cNvPr') : child(el, 'docPr')
      if (inner && Object.hasOwn(INNER, what)) {
        yield { kind: what === 'chart' && !chartNs.includes(inner.namespaceURI ?? '') ? 'chartex' : INNER[what], element: inner, props }
        continue
      }
      const embedded = what === 'oleObj' || what === 'AlternateContent' ? descendants(data, 'oleObj')[0] : undefined
      if (embedded) { yield { kind: 'object', element: embedded, props }; continue }
      if (what === 'tbl') continue
    }
    const inside = elementsOf(el)
    for (let at = inside.length - 1; at >= 0; at--) stack.push(inside[at])
  }
}

const left: FileObjects = { objects: [], truncated: true }

export class OfficeObjects {
  private limits: typeof DOCUMENT
  private partBytes: number
  private bytes = FILE_EXTRACT_OBJECT_BYTES
  private time = TOTAL_MS
  private began = 0
  private read = new Map<string, FileObject>()
  private relationLists = new Map<string, Relation[] | null>()
  private links = new WeakMap<Relation[], Map<string, Relation>>()

  // workbook: charts say the cells they come from.
  constructor(private zip: OfficeZip, private clock: SliceClock = newClock(), private workbook = false) {
    this.limits = workbook ? WORKBOOK : DOCUMENT
    this.partBytes = this.limits.all
  }

  of(sources: Source[], part: string, rels: Relation[]): Promise<FileObjects | undefined> {
    return this.timed(() => this.collect(sources, part, rels))
  }

  // The objects over a sheet, with the cells each one covers.
  sheet(part: string, id: string): Promise<FileObjects | undefined> {
    return this.timed(async () => {
      if (this.late()) return left
      const links = await this.relationsOf(part), path = this.target(links?.find(rel => rel.id === id), 'drawing', part)
      if (!links) return left
      if (!path) return
      const root = await this.part(path, sheetDrawingNs, 'wsDr'), rels = root && await this.relationsOf(path)
      if (root === null || rels === null) return left
      if (!root || !rels) return
      const anchors = elementsOf(root).flatMap(el => el.localName === 'AlternateContent' ? elementsOf(child(el, 'Choice') ?? el) : [el])
      return this.collect(anchors.map(element => ({ element, anchor: covered(element) })), path, rels)
    })
  }

  private async timed(work: () => Promise<FileObjects | undefined>): Promise<FileObjects | undefined> {
    this.began = performance.now()
    try { return await work() } catch { return left } finally {
      const took = performance.now() - this.began
      this.time -= took
      this.clock.objects += took
    }
  }

  // Too late in this slice, or in the extraction, to start one more object.
  private late(): boolean {
    const now = performance.now()
    return now - this.clock.start > this.limits.late || now - this.began > this.time
  }

  private async collect(sources: Source[], part: string, rels: Relation[]): Promise<FileObjects | undefined> {
    let links = this.links.get(rels)
    if (!links) this.links.set(rels, links = new Map(rels.map(rel => [rel.id, rel])))
    const objects: FileObject[] = [], last = this.bytes < this.limits.item, given = Math.min(this.bytes, this.limits.item) - 2
    let room = given, truncated = false
    scan: for (const { element, anchor } of sources) for (const item of drawn(element)) {
      if (this.late()) { truncated = true; break scan }
      if (!item) continue
      const object = objects.length < FILE_OBJECTS && room > 0 && fit({ ...await this.describe(item, part, links), ...(anchor ? { anchor } : {}) }, Math.min(room, OBJECT_BYTES))
      if (!object) { truncated = true; break scan }
      objects.push(object)
      room -= fileObjectBytes(object) + 1
    }
    // Once the document's room ends, the next items only say that they have objects.
    this.bytes = truncated && last ? 0 : this.bytes - (given - room)
    return objects.length || truncated ? { objects, ...(truncated ? { truncated: true as const } : {}) } : undefined
  }

  private target(rel: Relation | undefined, kind: string, part: string): string | undefined {
    try {
      const path = rel && related([rel], part, kind)
      return path && this.zip.has(path) ? path : undefined
    } catch { return }
  }

  // Every byte of XML read for objects comes out of the same budget, relationships included.
  private spend(path: string): boolean {
    const size = this.zip.size(path)
    if (size > this.limits.part || size > this.partBytes) return false
    this.partBytes -= size
    return true
  }

  // null: beyond the budget, unlike a part that is missing or invalid.
  private async part(path: string, ns: string[], name: string): Promise<Element | null | undefined> {
    if (!this.spend(path)) return null
    try { return await xml(this.zip, path, ns, name) } catch { return }
  }

  private async relationsOf(part: string): Promise<Relation[] | null> {
    let list = this.relationLists.get(part)
    if (list === undefined) {
      const path = relationsPath(part)
      list = !this.zip.has(path) ? [] : this.spend(path) ? await relations(this.zip, part).catch(() => []) : null
      this.relationLists.set(part, list)
    }
    return list
  }

  // A part is read once, however many drawings point to it, and kept already cut to one object's room.
  private async once(path: string, ns: string[], name: string, unread: FileObject, make: (root: Element) => FileObject): Promise<FileObject> {
    const key = name + ':' + path
    let object = this.read.get(key)
    if (!object) {
      const root = await this.part(path, ns, name)
      object = root ? fit(make(root), OBJECT_BYTES) ?? unread : root === null ? { ...unread, truncated: true } as FileObject : unread
      this.read.set(key, object)
    }
    return object
  }

  private async describe({ kind, element, props }: Drawn, part: string, links: Map<string, Relation>): Promise<FileObject> {
    const named = naming(props), rel = (name: string) => links.get(relId(element, name) ?? '')
    if (kind === 'chart' || kind === 'chartex') {
      const path = kind === 'chart' ? this.target(rel('id'), 'chart', part) : undefined
      const unread: FileObject = { kind: 'chart', type: 'other', series: [], cached: false }
      const chart = path ? await this.once(path, chartNs, 'chartSpace', unread, root => readChart(root, this.workbook)) : unread
      return { ...chart, ...some('description', named.description) } as Chart
    }
    if (kind === 'diagram') {
      const path = this.target(rel('dm'), 'diagramData', part), unread: FileObject = { kind: 'diagram', text: [] }
      const diagram = path ? await this.once(path, diagramNs, 'dataModel', unread, root => {
        const lines: string[] = []
        for (const paragraph of descendants(root, 'p')) {
          const line = paragraphText(paragraph)
          if (line.trim() && lines.push(clip(line)) > FILE_OBJECT_LINES) break
        }
        return { kind: 'diagram', text: lines.slice(0, FILE_OBJECT_LINES), ...(lines.length > FILE_OBJECT_LINES ? { truncated: true } : {}) }
      }) : unread
      return { ...diagram, ...named } as FileObject
    }
    if (kind === 'object') {
      const program = some('name', element.getAttribute('ProgID') || element.getAttribute('progId'))
      return { kind, ...program, ...named }
    }
    if (kind === 'vml') {
      const shape = element.parentNode as Element | null, title = Array.from(element.attributes).find(item => item.localName === 'title')?.value
      return { kind: 'image', ...some('name', title), ...some('description', shape?.getAttribute?.('alt')), ...this.picture([links.get(relId(element) ?? '')], part) }
    }
    const blip = child(element, 'blipFill', 'blip')
    return { kind: 'image', ...naming(child(element, 'nvPicPr', 'cNvPr')), ...named, ...this.picture(['embed', 'link'].map(name => links.get(relId(blip, name) ?? '')), part) }
  }

  // A picture's format comes from its part's name; one outside the package is only said to be linked, without its address.
  private picture(rels: Array<Relation | undefined>, part: string): { format?: string; linked?: true } {
    const path = rels.map(rel => this.target(rel, 'image', part)).find(Boolean), format = path && /\.([a-z0-9]{1,8})$/i.exec(path)?.[1].toLowerCase()
    return { ...(format ? { format: format === 'jpg' ? 'jpeg' : format } : {}), ...(rels.some(rel => rel?.external) ? { linked: true } : {}) }
  }
}

// The cells under a drawing: a range, or only where it starts when the file does not say where it ends.
function covered(el: Element): string | undefined {
  const corner = (name: string) => {
    const at = child(el, name), [row, column] = ['row', 'col'].map(key => { const text = child(at, key)?.textContent?.trim() ?? ''; return /^\d{1,7}$/.test(text) ? Number(text) + 1 : 0 })
    return row > 0 && column > 0 && row <= XLSX_MAX_ROWS && column <= XLSX_MAX_COLUMNS ? { row, column } : undefined
  }
  const from = corner('from'), to = corner('to')
  if (!from) return
  const start = xlsxAddress(from.row, from.column)
  return to && to.row >= from.row && to.column >= from.column && (to.row > from.row || to.column > from.column) ? start + ':' + xlsxAddress(to.row, to.column) : start
}
