// An XLSX in the File card's viewer (F6): a read-only grid of the values the file saved. SheetJS reads the workbook in
// a worker (xlsx-worker.ts) after the extractor's ZIP reader checked and inflated every member within its limits; the
// page reads the formats, tables and comments, which are small (xlsx-styles.ts, xlsx-look.ts), and draws the model on
// white, as the sheet's paper, whatever the app's theme. Sheets are the units (the card's bar goes through them; tabs at the bottom too); the grid
// draws only the rows and columns in view; a cell shows its formatted value, and the bar above it the formula and the
// value saved for it, separately ("sem valor salvo" when there is none). No formula runs, no link opens, nothing is
// fetched. A selected cell is reported with its sheet and address, for Observações and Pedir ao agente.
import { drawChart } from './chart-view'
import { guard, parseXml, partsOf, zipError } from './docx-view'
import { imageUrls } from './images'
import { MAX_ZOOM, MIN_ZOOM } from './layout'
import { findMatches, type Match } from './search'
import { cellName, MAX_COLUMNS, MAX_ROWS, parseCell, placeLabel, type GridBook, type GridCell, type GridSheet } from './xlsx-cells'
import { readRules, type Conditional } from './xlsx-conditional'
import { readObjects, type Corner, type SheetObject } from './xlsx-drawings'
import { lines, Looks, readExtras, type Extras, type Line } from './xlsx-look'
import { barBox, cellText, family, fontPx, indentOf, make, PADDING, place, sideOf, textWidth, wraps } from './xlsx-paint'
import { resolver } from './xlsx-refs'
import { readStyles, type Styles } from './xlsx-styles'
import type { DocumentView, ViewError, ViewReport } from './view'
import type { WorkerAnswer, WorkerRequest } from './xlsx-worker'

// How long the worker may take before the page gives up (main's own load timeout is 30 s).
export const READ_TIMEOUT = 25_000
// The rest of a workbook the first read cut: read in the background, unless its sheets are too large for the memory of
// the page's process.
const REST_TIMEOUT = 180_000, REST_BYTES = 120 * 1024 * 1024
// Chromium cannot lay out a taller box (2^25 px): the zoom stops before the last rows would be lost.
const MAX_HEIGHT = 33_000_000
// Floating objects drawn on a sheet.
const MAX_OBJECTS = 2000, TOO_MANY = `imagens e gráficos além dos primeiros ${MAX_OBJECTS}`
const HEADER_HEIGHT = 20, MIN_ROW_HEADER = 40, OVERSCAN = 2
// The columns a text may run over at each side of its cell, and the most of the grid that frozen panes may take.
const REACH = 30, MOST_FROZEN = 0.6

export type CellSelection = { sheet: number; name: string; cell: string; text: string }
export type XlsxReport = ViewReport & { cell(selection: CellSelection | null): void }

export async function openXlsx(data: ArrayBuffer, root: HTMLElement, report: XlsxReport, rest = true): Promise<XlsxView> {
  const zip = guard(new Uint8Array(data))
  if (!zip.has('xl/workbook.xml')) throw 'invalid_document' as ViewError
  try { await zip.verifyRemaining() } catch (error) { throw zipError(error) }
  const parts = partsOf(zip), url = imageUrls(zip)
  const [book, styles] = await Promise.all([new Promise<GridBook>((resolve, reject) => {
    const stop = work({ data }, READ_TIMEOUT, answer => {
      if (answer.type === 'book') { stop(); resolve(answer.book) } else if (answer.type === 'error') reject(answer.error as ViewError)
    }, late => reject((late ? 'limit_exceeded' : 'invalid_document') as ViewError))
  }), readStyles(parts, parseXml)])
  // Read once: coming back to a sheet takes nothing more from the charts' budget.
  const once = <T>(from: (path: string) => Promise<T>) => { const read = new Map<string, Promise<T>>(); return (path: string) => { let found = read.get(path); if (!found) read.set(path, found = from(path)); return found } }
  // With the workbook's cells, for the charts that saved no values; again from the start when one waits for rows that
  // came later (parts of its own: the charts already read are kept by them).
  const drawings = () => { const cells = resolver(book), own = partsOf(zip); return { cells, objects: once(path => readObjects(own, parseXml, path, cells.resolve)) } }
  let drawn = drawings()
  const view = new XlsxView(root, report, book, styles, {
    objects: path => drawn.objects(path), extras: once(path => readExtras(parts, parseXml, path)), url,
    grown: () => { const waits = drawn.cells.waits; if (waits) drawn = drawings(); return waits }
  })
  const cut = book.sheets.flatMap((sheet, index) => sheet.cut ? [index] : [])
  const bytes = [...zip.names()].filter(name => /^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/.test(name)).reduce((sum, name) => sum + zip.size(name), 0)
  // rest is false when a preview of this revision went down before: the same read would take it down again.
  if (cut.length && rest && bytes <= REST_BYTES) view.loadRest(data, cut)
  return view
}
// One request to a worker of its own. fail(late) when it breaks or takes too long; the returned function ends it.
function work(request: WorkerRequest, timeout: number, answer: (data: WorkerAnswer) => void, fail: (late: boolean) => void): () => void {
  const worker = new Worker(new URL('./xlsx-worker.ts', import.meta.url), { type: 'module' })
  const stop = () => { clearTimeout(timer); worker.terminate() }
  const timer = setTimeout(() => { stop(); fail(true) }, timeout)
  worker.onmessage = (event: MessageEvent<WorkerAnswer>) => { if (event.data.type === 'error' || event.data.type === 'done') stop(); answer(event.data) }
  worker.onerror = () => { stop(); fail(false) }
  worker.postMessage(request)
  return stop
}

// Positions of rows or columns at scale 1: start of each one and the total (sizes from the file, the default otherwise).
export function offsets(count: number, sizes: Record<number, number>, size: number): Float64Array<ArrayBuffer> {
  const starts = new Float64Array(count + 1)
  for (let i = 0; i < count; i++) starts[i + 1] = starts[i] + (sizes[i] ?? size)
  return starts
}
// The index whose span contains `at` (binary search over the starts).
export function indexAt(starts: Float64Array, at: number): number {
  let low = 0, high = starts.length - 2
  if (high < 0) return 0
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= at) low = middle
    else high = middle - 1
  }
  return low
}
type Merge = [number, number, number, number]
// The merges over each row of a window, so a cell only looks at its own row's.
export function mergesByRow(merges: readonly Merge[], first: number, last: number): Map<number, Merge[]> {
  const rows = new Map<number, Merge[]>()
  for (const merge of merges) for (let r = Math.max(first, merge[0]); r <= Math.min(last, merge[2]); r++) {
    const row = rows.get(r)
    if (row) row.push(merge); else rows.set(r, [merge])
  }
  return rows
}
// What a sheet's note says of the charts that are not drawn; null when all of them are.
export function chartsAsText(objects: readonly SheetObject[]): string | null {
  const count = objects.reduce((sum, object) => sum + (object.asText ?? 0), 0)
  return count ? `desenho de ${count} ${count === 1 ? 'gráfico' : 'gráficos'} (os dados aparecem como texto)` : null
}
// Where the grid gets what floats over a sheet, and its tables and comments, by the sheet's part. grown: tells it that a
// sheet has more rows than before; true when the objects should be asked for again.
type Drawings = { objects(path: string): Promise<SheetObject[]>; extras(path: string): Promise<Extras>; url(part: string): Promise<string>; grown(): boolean }
type Hit = { sheet: number; row: number; column: number }

export class XlsxView implements DocumentView {
  private sheetIndex = 0
  private scale = 1
  private fitting = true
  private lastZoom = ''
  private selected: { row: number; column: number } | null = null
  private hits: Hit[] = []
  private current = -1
  private hitKeys = new Set<string>()
  private columns: Float64Array<ArrayBuffer> = new Float64Array(1)
  private rows: Float64Array<ArrayBuffer> = new Float64Array(1)
  private merges = new Map<string, Merge>()
  // `end`: the object's right and bottom at scale 1.
  private objects: { object: SheetObject; element: HTMLElement; end: [number, number] }[] = []
  private looks!: Looks
  private comments: Extras['comments'] = new Map()
  // The header cells with a filter button: row, first and last column.
  private filters: [number, number, number][] = []
  private pinned = { rows: 0, columns: 0 }
  private loading = false
  private frame: number | null = null
  private readonly frameBox: HTMLDivElement
  private readonly scroller: HTMLDivElement
  private readonly body: HTMLDivElement
  private readonly columnHead: HTMLDivElement
  private readonly rowHead: HTMLDivElement
  private readonly corner: HTMLDivElement
  private readonly nameBox: HTMLElement
  private readonly content: HTMLElement
  private readonly saved: HTMLElement
  private readonly note: HTMLElement
  private readonly tabs: HTMLElement
  constructor(root: HTMLElement, private readonly report: XlsxReport, private readonly book: GridBook, private readonly styles: Styles, private readonly drawings: Drawings) {
    const wrap = make('div', 'xlsx')
    const bar = make('div', 'xl-bar')
    this.nameBox = make('output', 'xl-name'); this.nameBox.setAttribute('aria-label', 'Célula')
    this.content = make('output', 'xl-content'); this.content.setAttribute('aria-label', 'Conteúdo da célula')
    this.saved = make('output', 'xl-saved')
    bar.append(this.nameBox, this.content, this.saved)
    this.note = make('p', 'xl-note'); this.note.hidden = true
    this.frameBox = make('div', 'xl-frame')
    this.corner = make('div', 'xl-corner')
    this.columnHead = make('div', 'xl-cols'); this.rowHead = make('div', 'xl-rows')
    this.columnHead.setAttribute('aria-hidden', 'true'); this.rowHead.setAttribute('aria-hidden', 'true')
    this.scroller = make('div', 'xl-scroller'); this.scroller.tabIndex = 0
    this.scroller.setAttribute('role', 'grid'); this.scroller.setAttribute('aria-readonly', 'true')
    this.body = make('div', 'xl-body')
    this.body.style.fontFamily = family(styles.normal.font); this.body.style.color = styles.normal.color
    this.scroller.append(this.body)
    this.frameBox.append(this.corner, this.columnHead, this.rowHead, this.scroller)
    this.tabs = make('nav', 'xl-tabs'); this.tabs.setAttribute('aria-label', 'Abas')
    book.sheets.forEach((sheet, index) => {
      const tab = make('button', `xl-tab${sheet.hidden ? ' hidden-sheet' : ''}`, sheet.name)
      tab.type = 'button'
      const color = styles.color(sheet.tab)
      if (color) tab.style.borderTop = `3px solid ${color}`
      if (sheet.hidden) tab.title = sheet.hidden === 2 ? 'Aba muito oculta: o Excel não a mostra' : 'Aba oculta no Excel'
      tab.addEventListener('click', () => this.show(index))
      this.tabs.append(tab)
    })
    wrap.append(bar, this.note, this.frameBox, this.tabs)
    root.replaceChildren(wrap)
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    this.scroller.addEventListener('mousedown', event => this.pick(event))
    this.scroller.addEventListener('keydown', event => this.key(event))
    new ResizeObserver(() => this.schedule()).observe(this.scroller)
    // The page itself never scrolls (only the grid and the tab bar do). With overflow:hidden on both html and body, the
    // body is a scroll container of its own that a focus or a reveal moves (the bar and headers left the view): clip
    // makes it no scroll container at all.
    document.documentElement.style.overflow = 'clip'; document.body.style.overflow = 'clip'
    document.body.scrollTop = 0; document.body.scrollLeft = 0
    // Opens on the sheet Excel opens on (the workbook's active tab), else the first visible one.
    const active = book.active !== undefined && !book.sheets[book.active]?.hidden ? book.active : book.sheets.findIndex(sheet => !sheet.hidden)
    this.show(Math.max(0, active), true)
    this.reportZoom()
  }
  get total() { return Math.max(1, this.book.sheets.length) }
  private get sheet(): GridSheet { return this.book.sheets[this.sheetIndex] }

  // A sheet in the grid: sizes, merges, the note of what it leaves out, back to the top left.
  private show(index: number, first = false) {
    if (!this.book.sheets[index]) return
    const changed = index !== this.sheetIndex || first
    this.sheetIndex = index
    const sheet = this.sheet
    if (changed) {
      this.measure()
      this.merges = new Map(sheet.merges.map(merge => [`${merge[0]}:${merge[1]}`, merge]))
      this.objects = []
      this.dress(null)
      void this.loadExtras(sheet)
      void this.loadObjects(sheet)
      this.scroller.scrollTop = 0; this.scroller.scrollLeft = 0
      this.selected = null
      Array.from(this.tabs.children).forEach((tab, i) => { tab.classList.toggle('on', i === index); tab.setAttribute('aria-current', String(i === index)) })
      // The tab in view, scrolling only the tab bar (scrollIntoView would move the page too).
      const tab = this.tabs.children[index] as HTMLElement | undefined
      if (tab && (tab.offsetLeft < this.tabs.scrollLeft || tab.offsetLeft + tab.offsetWidth > this.tabs.scrollLeft + this.tabs.clientWidth)) this.tabs.scrollLeft = tab.offsetLeft - 8
      this.describeSheet()
      this.select(null)
      this.report.pages(index + 1, this.total)
    }
    this.layout()
  }
  private measure() {
    const sheet = this.sheet
    this.columns = offsets(sheet.columns, sheet.columnPx, sheet.defaultColumnPx)
    this.rows = offsets(sheet.rows, sheet.rowPx, sheet.defaultRowPx)
  }
  private leaves(said: string | null) { const { leftOut } = this.sheet; if (said && !leftOut.includes(said)) leftOut.push(said) }
  // How the sheet's cells look, with its tables and comments once they are read.
  private dress(extras: Extras | null) {
    const sheet = this.sheet
    if (sheet.rules && this.ruled?.sheet !== sheet) {
      let rules: Conditional | null = null
      try {
        const root = parseXml(sheet.rules).documentElement
        // The browser's parser answers a broken text with a document that says so.
        if (root.localName !== 'rules') throw new Error('invalid_rules')
        rules = readRules(root, sheet, this.styles)
      } catch { this.leaves('formatação condicional (não pôde ser lida)') }
      this.ruled = { sheet, rules }
      this.leaves(rules?.skipped ?? null)
    }
    this.looks = new Looks(this.styles, sheet, extras?.tables, sheet.rules ? this.ruled?.rules : null)
    if (this.looks.unknown.length) this.leaves('estilo de tabela que a prévia não conhece')
    this.comments = extras?.comments ?? new Map()
    this.filters = [...(sheet.filter ? [sheet.filter] : []), ...(extras?.tables ?? []).filter(table => table.filter && table.header).map(({ range }): [number, number, number] => [range[0], range[1], range[3]])]
  }
  private ruled: { sheet: GridSheet; rules: Conditional | null } | null = null
  private async loadExtras(sheet: GridSheet) {
    const extras = sheet.path ? await this.drawings.extras(sheet.path).catch(() => undefined) : null
    if (sheet !== this.sheet) return
    if (extras === undefined) this.leaves('tabelas e comentários (não puderam ser lidos)')
    this.dress(extras ?? null)
    this.describeSheet()
    if (this.selected) this.fillBar(this.selected, sheet.data[this.selected.row]?.[this.selected.column])
    this.schedule()
  }
  // The sheet's pictures, charts and text boxes, over the cells; the grid grows to reach the ones below its last row.
  private readonly asText = new WeakMap<GridSheet, string>()
  private reading = 0
  private async loadObjects(sheet: GridSheet) {
    const reading = ++this.reading
    const objects = sheet.path ? await this.drawings.objects(sheet.path).catch((): SheetObject[] => { const said = 'imagens e gráficos (não puderam ser lidos)'; if (!sheet.leftOut.includes(said)) sheet.leftOut.push(said); return [] }) : []
    if (sheet !== this.sheet || reading !== this.reading) return
    const texts = chartsAsText(objects.slice(0, MAX_OBJECTS)), before = this.asText.get(sheet)
    // Said again when the objects were read again: fewer charts may be text now.
    if (before) sheet.leftOut = sheet.leftOut.filter(said => said !== before)
    if (texts) { sheet.leftOut.push(texts); this.asText.set(sheet, texts) }
    if (objects.length > MAX_OBJECTS && !sheet.leftOut.includes(TOO_MANY)) sheet.leftOut.push(TOO_MANY)
    this.objects = objects.slice(0, MAX_OBJECTS).map(object => {
      const element = make('div', 'xl-object')
      // A chart is drawn by layout(), which knows its size; Excel gives one with no fill of its own a white card.
      if (object.chart) element.classList.toggle('xl-chart', object.chart.fill === undefined)
      else if (object.image) {
        const image = make('img', ''); image.alt = ''
        this.drawings.url(object.image).then(src => { image.src = src }, () => { image.alt = 'Imagem não lida' })
        element.append(image)
      } else { const label = make('div', 'shape-label'); label.append(...(object.lines ?? []).map(line => make('p', '', line))); element.append(label) }
      return { object, element, end: [0, 0] }
    })
    if (!sheet.cut) for (const { from, to } of objects) {
      sheet.rows = Math.min(MAX_ROWS, Math.max(sheet.rows, (to ?? from).row + 2)); sheet.columns = Math.min(MAX_COLUMNS, Math.max(sheet.columns, (to ?? from).column + 2))
    }
    this.measure(); this.describeSheet(); this.layout()
  }
  // Reads the sheets the first pass cut again, whole, and puts each in its place when it is complete.
  loadRest(data: ArrayBuffer, cut: number[]) {
    this.loading = true
    let rows: GridSheet['data'] = []
    const end = () => { this.loading = false; this.describeSheet() }
    work({ data, rest: cut }, REST_TIMEOUT, answer => {
      if (answer.type === 'rows') for (const row of answer.rows) rows.push(row)
      else if (answer.type === 'sheet') {
        this.book.sheets[answer.index] = { ...answer.sheet, data: rows }
        rows = []
        const again = this.drawings.grown()
        if (answer.index !== this.sheetIndex) { if (again) void this.loadObjects(this.sheet) } else { this.merges = new Map(this.sheet.merges.map(merge => [`${merge[0]}:${merge[1]}`, merge])); this.measure(); this.dress(null); this.layout(); void this.loadExtras(this.sheet); void this.loadObjects(this.sheet) }
      } else end()
    }, end)
    this.describeSheet()
  }
  private describeSheet() {
    const sheet = this.sheet, parts: string[] = []
    if (this.book.recalculates) parts.push('O arquivo pede recálculo ao abrir: os valores salvos das fórmulas podem estar desatualizados.')
    if (sheet.hidden) parts.push(sheet.hidden === 2 ? 'Aba muito oculta no Excel.' : 'Aba oculta no Excel.')
    if (sheet.cut) parts.push(`A prévia mostra até a linha ${sheet.rows.toLocaleString('pt-BR')}${sheet.cut.rows > sheet.rows ? ` de ${sheet.cut.rows.toLocaleString('pt-BR')}` : ''}. ${this.loading ? 'Carregando o restante…' : 'O restante não cabe na prévia: abra no Excel para ver tudo.'}`)
    if (sheet.leftOut.length) parts.push(`Fora desta grade: ${sheet.leftOut.join(', ')}.`)
    this.note.textContent = parts.join(' ')
    this.note.hidden = !parts.length
  }
  private layout() {
    const s = this.scale = Math.min(this.scale, MAX_HEIGHT / Math.max(1, this.rows[this.rows.length - 1]))
    this.reportZoom()
    const rowHeader = Math.max(MIN_ROW_HEADER, String(this.sheet.rows).length * 8 + 12) * s, head = HEADER_HEIGHT * s
    this.frameBox.style.setProperty('--rh', `${rowHeader}px`); this.frameBox.style.setProperty('--ch', `${head}px`)
    this.frameBox.style.fontSize = `${11 * s}px`
    this.body.style.fontSize = `${fontPx(this.styles.normal.size, s)}px`
    this.body.style.width = `${this.columns[this.columns.length - 1] * s}px`
    this.body.style.height = `${this.rows[this.rows.length - 1] * s}px`
    const at = ({ row, column, x, y }: Corner) => [this.columns[Math.min(column, this.sheet.columns)] + x, this.rows[Math.min(row, this.sheet.rows)] + y]
    for (const item of this.objects) {
      const { object, element } = item, [left, top] = at(object.from), [right, bottom] = item.end = object.to ? at(object.to) as [number, number] : [left + object.width, top + object.height]
      Object.assign(element.style, { left: `${left * s}px`, top: `${top * s}px`, width: `${Math.max(0, right - left) * s}px`, height: `${Math.max(0, bottom - top) * s}px` })
      // At scale 1, once; the zoom only stretches it.
      if (object.chart && !element.childNodes.length) {
        const drawing = drawChart(object.chart, right - left, bottom - top)
        drawing.setAttribute('width', '100%'); drawing.setAttribute('height', '100%')
        element.append(drawing)
      }
    }
    this.draw()
  }
  private schedule() {
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => { this.frame = null; this.draw() })
  }
  // The frozen rows and columns, unless they would take most of a small card: then the sheet scrolls whole.
  private pin(): { rows: number; columns: number } {
    const { frozen } = this.sheet, s = this.scale, rows = Math.min(frozen?.rows ?? 0, this.sheet.rows - 1), columns = Math.min(frozen?.columns ?? 0, this.sheet.columns - 1)
    return { rows: this.rows[rows] * s <= this.scroller.clientHeight * MOST_FROZEN ? rows : 0, columns: this.columns[columns] * s <= this.scroller.clientWidth * MOST_FROZEN ? columns : 0 }
  }
  // Only what is in view: the scrolling cells, and over them the frozen rows, columns and their corner, which stick to
  // the edges by themselves; then the headers and the selection.
  private draw() {
    const s = this.scale, sheet = this.sheet, { rows: fr, columns: fc } = this.pinned = this.pin()
    const top = this.scroller.scrollTop / s, left = this.scroller.scrollLeft / s
    const height = this.scroller.clientHeight / s, width = this.scroller.clientWidth / s
    const r0 = Math.max(fr, indexAt(this.rows, top + this.rows[fr]) - OVERSCAN), r1 = Math.min(sheet.rows - 1, indexAt(this.rows, top + height) + OVERSCAN)
    const c0 = Math.max(fc, indexAt(this.columns, left + this.columns[fc]) - OVERSCAN), c1 = Math.min(sheet.columns - 1, indexAt(this.columns, left + width) + OVERSCAN)
    const x = (c: number) => this.columns[c] * s, y = (r: number) => this.rows[r] * s
    const panes: HTMLElement[] = []
    // A pane is an empty sticky box at the sheet's origin; what it shows is cut at its edges.
    const pane = (name: string, rows: [number, number], columns: [number, number]) => {
      const holder = make('div', `xl-pane ${name}`), cut = place(make('div', 'xl-cut'), x(columns[0]), y(rows[0]), x(columns[1] + 1) - x(columns[0]), y(rows[1] + 1) - y(rows[0]))
      const shift = make('div', 'xl-shift'); shift.style.left = `${-x(columns[0])}px`; shift.style.top = `${-y(rows[0])}px`
      shift.append(this.paint(rows[0], rows[1], columns[0], columns[1]))
      cut.append(shift)
      if (rows[0] < fr) cut.append(make('div', 'xl-freeze across'))
      if (columns[0] < fc) cut.append(make('div', 'xl-freeze down'))
      holder.append(cut); panes.push(holder)
      return shift
    }
    const main = this.paint(r0, r1, c0, c1)
    const upper = fr ? pane('top', [0, fr - 1], [c0, c1]) : null, side = fc ? pane('left', [r0, r1], [0, fc - 1]) : null, corner = fr && fc ? pane('top left', [0, fr - 1], [0, fc - 1]) : null
    // What floats over the sheet stays with the frozen cells it is all over.
    const floating: HTMLElement[] = []
    for (const { object, element, end } of this.objects) {
      const high = !!fr && object.from.row < fr && end[1] <= this.rows[fr] + 1, near = !!fc && object.from.column < fc && end[0] <= this.columns[fc] + 1
      const home = high && near ? corner : high ? upper : near ? side : null
      if (home) home.append(element); else floating.push(element)
    }
    const selection = this.selectionBox(), at = this.selected
    if (selection && at) (at.row < fr ? at.column < fc ? corner : upper : at.column < fc ? side : null)?.append(selection)
    this.body.replaceChildren(...panes, main, ...floating, ...(selection && !selection.parentNode ? [selection] : []))
    // Headers follow the scroll, the frozen ones do not.
    const columnLabels = document.createDocumentFragment()
    const column = (c: number, from: number) => {
      const label = make('div', `xl-h${this.selected?.column === c ? ' on' : ''}${c < fc ? ' pinned' : ''}`, cellName(0, c).replace(/\d+$/, ''))
      label.style.left = `${x(c) - from}px`; label.style.width = `${x(c + 1) - x(c)}px`
      if (x(c + 1) === x(c)) label.hidden = true
      columnLabels.append(label)
    }
    for (let c = 0; c < fc; c++) column(c, 0)
    for (let c = c0; c <= c1; c++) column(c, this.scroller.scrollLeft)
    this.columnHead.replaceChildren(columnLabels)
    const rowLabels = document.createDocumentFragment()
    const row = (r: number, from: number) => {
      if (y(r + 1) === y(r)) return
      const label = make('div', `xl-h${this.selected?.row === r ? ' on' : ''}${r < fr ? ' pinned' : ''}`, String(r + 1))
      label.style.top = `${y(r) - from}px`; label.style.height = `${y(r + 1) - y(r)}px`
      rowLabels.append(label)
    }
    for (let r = 0; r < fr; r++) row(r, 0)
    for (let r = r0; r <= r1; r++) row(r, this.scroller.scrollTop)
    this.rowHead.replaceChildren(rowLabels)
  }
  // The cells of a window: grid lines, fills (which cover them), data bars, borders, then the texts (a merge as one box)
  // and the marks of comments and filters. Text runs over the empty cells beside it, as in Excel.
  private paint(r0: number, r1: number, c0: number, c1: number): DocumentFragment {
    const s = this.scale, sheet = this.sheet, looks = this.looks, out = document.createDocumentFragment()
    const x = (c: number) => this.columns[c] * s, y = (r: number) => this.rows[r] * s
    const lined = document.createDocumentFragment(), fills = document.createDocumentFragment(), cells = document.createDocumentFragment(), marks = document.createDocumentFragment()
    // Hidden rows, maybe a million of them, and columns take no place.
    const rows: number[] = [], columns: number[] = []
    for (let r = r0; r <= r1; r++) if (y(r + 1) !== y(r)) rows.push(r)
    for (let c = c0; c <= c1; c++) if (x(c + 1) !== x(c)) columns.push(c)
    if (!rows.length || !columns.length) return out
    if (sheet.gridLines) {
      for (const c of columns) lined.append(place(make('div', 'xl-vline'), x(c + 1) - 1, y(r0), 1, y(r1 + 1) - y(r0)))
      for (const r of rows) lined.append(place(make('div', 'xl-hline'), x(c0), y(r + 1) - 1, x(c1 + 1) - x(c0), 1))
    }
    // Merges that start before the window but reach into it are drawn too.
    const merges = [...this.merges.values()].filter(merge => merge[0] <= r1 && merge[2] >= r0 && merge[1] <= c1 + 30 && merge[3] >= c0 - 30)
    const byRow = mergesByRow(merges, r0, r1)
    const mergeAt = (r: number, c: number) => byRow.get(r)?.find(merge => c >= merge[1] && c <= merge[3])
    const covered = (r: number, c: number) => { const merge = mergeAt(r, c); return !!merge && (r !== merge[0] || c !== merge[1]) }
    // Fills cover the grid line before the cell too; a merge with none covers the lines inside it.
    const fill = (background: string, left: number, top: number, right: number, bottom: number) => { const element = place(make('div', 'xl-fill'), left, top, right - left, bottom - top); element.style.background = background; fills.append(element) }
    const extra = (r: number, c: number, right: number, bottom: number) => {
      const { format, bar } = looks.at(r, c)
      if (format.diagonal) fill(format.diagonal, x(c), y(r), right - 1, bottom - 1)
      if (bar) fills.append(place(barBox(bar, right - x(c), bottom - y(r)), x(c), y(r), right - x(c), bottom - y(r)))
    }
    for (const r of rows) {
      // Neighbours of one color are one box.
      const spans: { background: string; from: number; to: number }[] = []
      columns.forEach((c, i) => {
        const background = mergeAt(r, c) ? undefined : looks.at(r, c).format.fill, last = spans.at(-1)
        if (!background) return
        if (last?.background === background && last.to === columns[i - 1] && !background.includes('gradient')) last.to = c
        else spans.push({ background, from: c, to: c })
      })
      for (const { background, from, to } of spans) fill(background, x(from) - 1, y(r) - 1, x(to + 1), y(r + 1))
      for (const c of columns) if (!mergeAt(r, c)) extra(r, c, x(c + 1), y(r + 1))
    }
    for (const merge of merges) {
      const [r, c, r2, c2] = merge, background = looks.at(r, c).format.fill
      if (background) fill(background, x(c) - 1, y(r) - 1, x(c2 + 1), y(r2 + 1)); else fill('#fff', x(c), y(r), x(c2 + 1) - 1, y(r2 + 1) - 1)
      extra(r, c, x(c2 + 1), y(r2 + 1))
    }
    const same = (r: number, c: number, r2: number, c2: number) => { const merge = mergeAt(r, c); return !!merge && merge === mergeAt(r2, c2) }
    const { across, down } = lines(rows, columns, (r, c) => looks.at(r, c).format, same)
    const borders = document.createDocumentFragment(), thick = ({ edge }: Line) => edge.style === 'double' ? Math.max(3, Math.floor(3 * s)) : Math.max(1, Math.floor(edge.width * s))
    for (const line of across) {
      const size = thick(line), over = size >> 1, element = place(make('div', 'xl-line'), x(line.from) - 1 - over, y(line.at) - 1 - over, x(line.to + 1) - x(line.from) + 1 + 2 * over, 0)
      element.style.borderTop = `${size}px ${line.edge.style} ${line.edge.color}`; borders.append(element)
    }
    for (const line of down) {
      const size = thick(line), element = place(make('div', 'xl-line'), x(line.at) - 1 - (size >> 1), y(line.from) - 1, 0, y(line.to + 1) - y(line.from) + 1)
      element.style.borderLeft = `${size}px ${line.edge.style} ${line.edge.color}`; borders.append(element)
    }

    const empty = (r: number, c: number) => { const cell = sheet.data[r]?.[c]; return !cell?.text && !cell?.missing && !mergeAt(r, c) }
    const drawn = new Set<string>(), hit = this.hits[this.current]
    const box = (r: number, c: number) => {
      const key = `${r}:${c}`, cell = sheet.data[r]?.[c]
      if (drawn.has(key) || !cell) return
      drawn.add(key)
      const merge = this.merges.get(key), { format, hidden } = looks.at(r, c), r2 = merge ? merge[2] : r
      let c2 = merge ? merge[3] : c
      // Centered across the empty cells beside it that ask for the same.
      if (!merge && format.horizontal === 'centerContinuous') while (c2 + 1 < sheet.columns && c2 - c < REACH && empty(r, c2 + 1) && looks.at(r, c2 + 1).format.horizontal === 'centerContinuous') c2++
      const own = x(c2 + 1) - x(c), tall = y(r2 + 1) - y(r)
      if (!own || !tall) return
      let from = c, to = c2 + 1
      if (!merge && cell.kind === 's' && cell.text && !wraps(cell, format) && format.rotation === undefined && !format.shrink && format.horizontal !== 'fill') {
        const want = textWidth(cell.text.slice(0, 1000), format, this.styles.normal, s) + (2 * PADDING + indentOf(format)) * s, side = sideOf(cell, format)
        // The room missing at each side of the cell.
        const lack = side === 'center' ? (want - own) / 2 : want - own
        if (lack > 0 && side !== 'right') while (to < sheet.columns && to - c2 < REACH && x(to) - x(c2 + 1) < lack && empty(r, to)) to++
        if (lack > 0 && side !== 'left') while (from > 0 && c - from < REACH && x(c) - x(from) < lack && empty(r, from - 1)) from--
        // No grid line crosses the text.
        if (sheet.gridLines) for (let at = from; at < to - 1; at++) if (!looks.at(r, at).format.fill && !looks.at(r, at + 1).format.fill) lined.append(place(make('div', 'xl-patch'), x(at + 1) - 1, y(r), 1, tall - 1))
      }
      // A cell has no room for more; the bar shows the whole text of the selected one.
      const element = place(cellText(cell, format, this.styles, s, { own, before: x(c) - x(from), after: x(to) - x(c2 + 1), most: format.wrap || merge ? 5000 : 1000, hidden: !!hidden }), x(from), y(r), x(to) - x(from), tall)
      if (merge) element.classList.add('merged')
      if (this.hitKeys.has(`${this.sheetIndex}:${key}`)) element.classList.add('hit')
      if (hit && hit.sheet === this.sheetIndex && hit.row === r && hit.column === c) element.classList.add('current')
      const text = element.firstElementChild as HTMLElement
      if (cell.link) { text.classList.add('inert-link'); text.title = `Link: ${cell.link} (não abre pela prévia)` }
      if (cell.missing) element.classList.add('no-value')
      cells.append(element)
    }
    for (const merge of merges) if (merge[1] <= c1 && merge[3] >= c0) box(merge[0], merge[1])
    for (const r of rows) {
      const row = sheet.data[r]
      // Text running in from a cell beside the window is drawn from that cell.
      if (row) for (let c = Math.max(0, c0 - REACH); c <= Math.min(sheet.columns - 1, c1 + REACH); c++) if (row[c] && (c >= c0 && c <= c1 || row[c].kind === 's' && !this.merges.has(`${r}:${c}`)) && !covered(r, c)) box(r, c)
      for (const c of columns) {
        const comment = this.comments.get(`${r}:${c}`), last = comment || this.filters.length ? this.merges.get(`${r}:${c}`)?.[3] ?? c : c
        if (comment) { const mark = make('div', 'xl-comment'); mark.title = comment; mark.style.left = `${x(last + 1) - 8 * s}px`; mark.style.top = `${y(r)}px`; mark.style.borderWidth = `0 ${7 * s}px ${7 * s}px 0`; marks.append(mark) }
        if (this.filters.some(([row, first, end]) => row === r && c >= first && c <= end)) { const size = Math.min(16 * s, y(r + 1) - y(r) - 2, x(last + 1) - x(c)), mark = place(make('div', 'xl-filter'), x(last + 1) - size - 2, y(r + 1) - size - 2, size, size); mark.title = 'Filtro do Excel (não filtra pela prévia)'; marks.append(mark) }
      }
    }
    out.append(lined, fills, borders, cells, marks)
    return out
  }
  private selectionBox(): HTMLElement | null {
    if (!this.selected) return null
    const { row, column } = this.selected, merge = this.merges.get(`${row}:${column}`), s = this.scale
    return place(make('div', 'xl-selection'), this.columns[column] * s - 1, this.rows[row] * s - 1, (this.columns[(merge ? merge[3] : column) + 1] - this.columns[column]) * s + 1, (this.rows[(merge ? merge[2] : row) + 1] - this.rows[row]) * s + 1)
  }

  // The merge a cell belongs to, as its top-left cell.
  private anchorOf(row: number, column: number): { row: number; column: number } {
    for (const merge of this.merges.values()) if (row >= merge[0] && row <= merge[2] && column >= merge[1] && column <= merge[3]) return { row: merge[0], column: merge[1] }
    return { row, column }
  }
  private pick(event: MouseEvent) {
    if (event.button !== 0) return
    // The default focus would scroll the page itself to the grid (the bar and headers left the view): focus without it.
    event.preventDefault()
    this.scroller.focus({ preventScroll: true })
    const box = this.scroller.getBoundingClientRect(), s = this.scale
    // Over a frozen pane the place does not depend on the scroll.
    const at = (from: number, frozen: number, scroll: number) => (from < frozen * s ? from : from + scroll) / s
    const left = at(event.clientX - box.left, this.columns[this.pinned.columns], this.scroller.scrollLeft), top = at(event.clientY - box.top, this.rows[this.pinned.rows], this.scroller.scrollTop)
    if (left > this.columns[this.columns.length - 1] || top > this.rows[this.rows.length - 1]) return
    this.select(this.anchorOf(indexAt(this.rows, top), indexAt(this.columns, left)))
  }
  private key(event: KeyboardEvent) {
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Enter: [1, 0], Tab: [0, 1] }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    const from = this.selected ?? { row: 0, column: 0 }
    const merge = this.merges.get(`${from.row}:${from.column}`)
    let row = from.row + move[0], column = from.column + move[1]
    if (merge && move[0] > 0) row = merge[2] + 1
    if (merge && move[1] > 0) column = merge[3] + 1
    row = Math.min(this.sheet.rows - 1, Math.max(0, row)); column = Math.min(this.sheet.columns - 1, Math.max(0, column))
    this.select(this.anchorOf(row, column), true)
  }
  // Selects a cell (null clears), fills the formula bar and tells the card.
  private select(at: { row: number; column: number } | null, scroll = false) {
    this.selected = at
    const cell = at ? this.sheet.data[at.row]?.[at.column] : undefined
    this.fillBar(at, cell)
    if (at && scroll) this.reveal(at.row, at.column)
    this.report.cell(at ? { sheet: this.sheetIndex + 1, name: this.sheet.name, cell: cellName(at.row, at.column), text: cell && !cell.missing ? cell.text : '' } : null)
    this.schedule()
  }
  private fillBar(at: { row: number; column: number } | null, cell: GridCell | undefined) {
    const merge = at && this.merges.get(`${at.row}:${at.column}`)
    this.nameBox.textContent = at ? cellName(at.row, at.column) + (merge ? `:${cellName(merge[2], merge[3])}` : '') : ''
    this.content.replaceChildren(); this.saved.replaceChildren()
    this.content.classList.remove('formula'); this.saved.className = 'xl-saved'; this.saved.title = ''
    const comment = at && this.comments.get(`${at.row}:${at.column}`)
    const remark = () => { if (comment) { this.saved.textContent = `${this.saved.textContent ? `${this.saved.textContent} · ` : ''}Comentário: ${comment}`; this.saved.title = this.saved.textContent } }
    if (!at || !cell) return remark()
    if (cell.formula !== undefined || cell.array) {
      this.content.classList.add('formula')
      const formula = cell.formula ? `=${cell.formula}` : '(fórmula de matriz)'
      this.content.append(make('span', 'xl-fx', 'ƒx'), document.createTextNode(cell.array ? `{${formula}}` : formula))
      if (cell.array) this.content.title = `Parte da fórmula de matriz ${cell.array}`
      if (cell.missing) { this.saved.classList.add('missing'); this.saved.textContent = 'Sem valor salvo: o Excel calcula ao abrir' }
      else this.saved.textContent = `Valor salvo: ${cell.text}${cell.raw && cell.raw !== cell.text ? ` (${cell.raw})` : ''}`
      this.saved.title = 'O último valor que o arquivo guardou para esta fórmula. A prévia não calcula fórmulas.'
    } else {
      this.content.textContent = cell.raw ?? cell.text
      if (cell.raw && cell.raw !== cell.text) this.saved.textContent = `Mostrado: ${cell.text}`
    }
    if (cell.link) this.saved.textContent = `${this.saved.textContent ? `${this.saved.textContent} · ` : ''}Link: ${cell.link} (não abre pela prévia)`
    remark()
  }
  private reveal(row: number, column: number, center = false) {
    const s = this.scale
    const top = this.rows[row] * s, bottom = this.rows[row + 1] * s, left = this.columns[column] * s, right = this.columns[column + 1] * s
    const view = this.scroller, pin = this.pinned = this.pin(), high = this.rows[pin.rows] * s, wide = this.columns[pin.columns] * s
    // A frozen cell is always in view; the others stay clear of the frozen ones.
    if (row >= pin.rows && (center || top < view.scrollTop + high || bottom > view.scrollTop + view.clientHeight)) view.scrollTop = Math.max(0, center ? top - Math.max(high, view.clientHeight / 3) : top < view.scrollTop + high ? top - high : bottom - view.clientHeight)
    if (column >= pin.columns && (center || left < view.scrollLeft + wide || right > view.scrollLeft + view.clientWidth)) view.scrollLeft = Math.max(0, center ? left - Math.max(wide, view.clientWidth / 3) : left < view.scrollLeft + wide ? left - wide : right - view.clientWidth)
    this.schedule()
  }

  zoom(scale: number) { this.fitting = false; this.apply(scale) }
  // A grid has no width to fit: Ajustar à largura is 100%, as for text.
  fit() { this.fitting = true; this.apply(1) }
  private apply(scale: number) {
    scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale))
    if (scale !== this.scale) {
      const before = this.scale
      const { scrollTop, scrollLeft } = this.scroller
      this.scale = scale
      this.layout()
      // The layout may have kept a smaller scale (MAX_HEIGHT).
      this.scroller.scrollTop = scrollTop * this.scale / before; this.scroller.scrollLeft = scrollLeft * this.scale / before
    }
    this.reportZoom()
  }
  private reportZoom() {
    const key = `${this.scale}:${this.fitting}`
    if (key !== this.lastZoom) { this.lastZoom = key; this.report.zoom(this.scale, this.fitting) }
  }
  // goTo: a sheet (1-based), or a hit of the last search.
  goTo(unit: number, match?: number) {
    if (match !== undefined && this.hits[match]) return this.toHit(match)
    this.show(Math.min(this.total, Math.max(1, unit)) - 1)
  }
  // A cell of a sheet, by its number or name (an anchor "Aba!A1", a changed cell of a proposal): shown and selected.
  goToCell(sheet: number | string, address: string): boolean {
    const index = typeof sheet === 'number' ? sheet - 1 : this.book.sheets.findIndex(item => item.name === sheet)
    const place = parseCell(address)
    if (!this.book.sheets[index] || !place) return false
    this.show(index)
    if (place.row >= this.sheet.rows || place.column >= this.sheet.columns) return false
    const at = this.anchorOf(place.row, place.column)
    this.reveal(at.row, at.column, true)
    this.select(at)
    return true
  }
  private toHit(index: number) {
    this.current = index
    const hit = this.hits[index]
    this.show(hit.sheet)
    this.reveal(hit.row, hit.column, true)
    this.select({ row: hit.row, column: hit.column })
  }
  // Hits in the shown text of every sheet, in sheet, row and column order.
  async search(query: string): Promise<Match[]> {
    const places: Hit[] = [], texts: string[] = []
    this.book.sheets.forEach((sheet, index) => sheet.data.forEach((row, r) => {
      if (row) for (const key of Object.keys(row)) { const c = Number(key), cell = row[c]; if (cell.text) { places.push({ sheet: index, row: r, column: c }); texts.push(cell.text) } }
    }))
    const matches = findMatches(texts, query, 5000)
    this.hits = matches.map(match => places[match.unit])
    this.hitKeys = new Set(this.hits.map(hit => `${hit.sheet}:${hit.row}:${hit.column}`))
    this.current = -1
    this.places = places
    if (this.hits.length) this.toHit(0); else this.schedule()
    return matches
  }
  private places: Hit[] = []
  describe(match: Match): { page: number; label?: string } {
    const place = this.places[match.unit]
    if (!place) return { page: 1 }
    return { page: place.sheet + 1, label: placeLabel(this.book.sheets[place.sheet].name, cellName(place.row, place.column)) }
  }
  pageOf(): number | null { return this.sheetIndex + 1 }
}
