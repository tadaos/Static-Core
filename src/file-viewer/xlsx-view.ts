// An XLSX in the File card's viewer (F6): a read-only grid of the values the file saved. SheetJS reads the workbook in
// a worker (xlsx-worker.ts) after the extractor's ZIP reader checked and inflated every member within its limits; the
// page only draws the model. Sheets are the units (the card's bar goes through them; tabs at the bottom too); the grid
// draws only the rows and columns in view; a cell shows its formatted value, and the bar above it the formula and the
// value saved for it, separately ("sem valor salvo" when there is none). No formula runs, no link opens, nothing is
// fetched. A selected cell is reported with its sheet and address, for Observações and Pedir ao agente.
import { drawChart } from './chart-view'
import { guard, parseXml, partsOf, zipError } from './docx-view'
import { imageUrls } from './images'
import { MAX_ZOOM, MIN_ZOOM } from './layout'
import { findMatches, type Match } from './search'
import { cellName, MAX_COLUMNS, MAX_ROWS, parseCell, placeLabel, type GridBook, type GridCell, type GridSheet } from './xlsx-cells'
import { readObjects, type Corner, type SheetObject } from './xlsx-drawings'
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

export type CellSelection = { sheet: number; name: string; cell: string; text: string }
export type XlsxReport = ViewReport & { cell(selection: CellSelection | null): void }

export async function openXlsx(data: ArrayBuffer, root: HTMLElement, report: XlsxReport, rest = true): Promise<XlsxView> {
  const zip = guard(new Uint8Array(data))
  if (!zip.has('xl/workbook.xml')) throw 'invalid_document' as ViewError
  try { await zip.verifyRemaining() } catch (error) { throw zipError(error) }
  const book = await new Promise<GridBook>((resolve, reject) => {
    const stop = work({ data }, READ_TIMEOUT, answer => {
      if (answer.type === 'book') { stop(); resolve(answer.book) } else if (answer.type === 'error') reject(answer.error as ViewError)
    }, late => reject((late ? 'limit_exceeded' : 'invalid_document') as ViewError))
  })
  const parts = partsOf(zip), url = imageUrls(zip), read = new Map<string, Promise<SheetObject[]>>()
  // Read once: coming back to a sheet takes nothing more from the charts' budget.
  const objects = (path: string) => { let found = read.get(path); if (!found) read.set(path, found = readObjects(parts, parseXml, path)); return found }
  const view = new XlsxView(root, report, book, { objects, url })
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

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const element = document.createElement(tag); element.className = className
  if (text !== undefined) element.textContent = text
  return element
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
// Text over a fill: white on a dark fill (the file's font colors are not available).
export function inkOn(fill: string): string | undefined {
  const value = Number.parseInt(fill.slice(1), 16)
  const [r, g, b] = [value >> 16 & 255, value >> 8 & 255, value & 255].map(c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.35 ? '#ffffff' : undefined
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
// Where the grid gets what floats over a sheet, by the sheet's part.
type Drawings = { objects(path: string): Promise<SheetObject[]>; url(part: string): Promise<string> }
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
  private objects: { object: SheetObject; element: HTMLElement }[] = []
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
  constructor(root: HTMLElement, private readonly report: XlsxReport, private readonly book: GridBook, private readonly drawings: Drawings) {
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
    this.scroller.append(this.body)
    this.frameBox.append(this.corner, this.columnHead, this.rowHead, this.scroller)
    this.tabs = make('nav', 'xl-tabs'); this.tabs.setAttribute('aria-label', 'Abas')
    book.sheets.forEach((sheet, index) => {
      const tab = make('button', `xl-tab${sheet.hidden ? ' hidden-sheet' : ''}`, sheet.name)
      tab.type = 'button'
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
      void this.loadObjects(sheet)
      this.scroller.scrollTop = 0; this.scroller.scrollLeft = 0
      this.selected = null
      this.frameBox.classList.toggle('no-lines', !sheet.gridLines)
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
  // The sheet's pictures, charts and text boxes, over the cells; the grid grows to reach the ones below its last row.
  private async loadObjects(sheet: GridSheet) {
    const objects = sheet.path ? await this.drawings.objects(sheet.path).catch((): SheetObject[] => { const said = 'imagens e gráficos (não puderam ser lidos)'; if (!sheet.leftOut.includes(said)) sheet.leftOut.push(said); return [] }) : []
    if (sheet !== this.sheet) return
    const texts = chartsAsText(objects.slice(0, MAX_OBJECTS))
    if (texts && !sheet.leftOut.includes(texts)) sheet.leftOut.push(texts)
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
      return { object, element }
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
        if (answer.index === this.sheetIndex) { this.merges = new Map(this.sheet.merges.map(merge => [`${merge[0]}:${merge[1]}`, merge])); this.measure(); this.layout(); void this.loadObjects(this.sheet) }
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
    this.body.style.width = `${this.columns[this.columns.length - 1] * s}px`
    this.body.style.height = `${this.rows[this.rows.length - 1] * s}px`
    const at = ({ row, column, x, y }: Corner) => [this.columns[Math.min(column, this.sheet.columns)] + x, this.rows[Math.min(row, this.sheet.rows)] + y]
    for (const { object, element } of this.objects) {
      const [left, top] = at(object.from), [right, bottom] = object.to ? at(object.to) : [left + object.width, top + object.height]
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
  // Only what is in view: grid lines, the cells with something to show (a merge as one box), headers, hits and the
  // selection. Left-aligned text runs over empty cells to its right, as in Excel.
  private draw() {
    const s = this.scale, sheet = this.sheet
    const top = this.scroller.scrollTop / s, left = this.scroller.scrollLeft / s
    const height = this.scroller.clientHeight / s, width = this.scroller.clientWidth / s
    const r0 = Math.max(0, indexAt(this.rows, top) - OVERSCAN), r1 = Math.min(sheet.rows - 1, indexAt(this.rows, top + height) + OVERSCAN)
    const c0 = Math.max(0, indexAt(this.columns, left) - OVERSCAN), c1 = Math.min(sheet.columns - 1, indexAt(this.columns, left + width) + OVERSCAN)
    const x = (c: number) => this.columns[c] * s, y = (r: number) => this.rows[r] * s
    const cells = document.createDocumentFragment(), lines = document.createDocumentFragment()
    for (let c = c0; c <= c1 + 1 && c <= sheet.columns; c++) {
      const line = make('div', 'xl-vline'); line.style.left = `${x(c) - 1}px`; line.style.top = `${y(r0)}px`; line.style.height = `${y(r1 + 1) - y(r0)}px`; lines.append(line)
    }
    for (let r = r0; r <= r1 + 1 && r <= sheet.rows; r++) {
      // Hidden rows, maybe a million of them, take no place.
      if (r > r0 && y(r) === y(r - 1)) continue
      const line = make('div', 'xl-hline'); line.style.top = `${y(r) - 1}px`; line.style.left = `${x(c0)}px`; line.style.width = `${x(c1 + 1) - x(c0)}px`; lines.append(line)
    }
    // Merges that start before the window but reach into it are drawn too.
    const merges = [...this.merges.values()].filter(merge => merge[0] <= r1 && merge[2] >= r0 && merge[1] <= c1 + 30 && merge[3] >= c0 - 30)
    const byRow = mergesByRow(merges, r0, r1)
    const covered = (r: number, c: number) => !!byRow.get(r)?.some(merge => c >= merge[1] && c <= merge[3] && (r !== merge[0] || c !== merge[1]))
    const drawn = new Set<string>()
    const box = (r: number, c: number) => {
      const key = `${r}:${c}`
      if (drawn.has(key)) return
      drawn.add(key)
      const merge = this.merges.get(key)
      const cell = sheet.data[r]?.[c]
      if (!cell && !merge) return
      const r2 = merge ? merge[2] : r, c2 = merge ? merge[3] : c
      // Hidden rows and columns.
      if (x(c2 + 1) === x(c) || y(r2 + 1) === y(r)) return
      const element = make('div', `xl-cell${cell ? ` k-${cell.kind}` : ''}${merge ? ' merged' : ''}${this.hitKeys.has(`${this.sheetIndex}:${r}:${c}`) ? ' hit' : ''}`)
      const hit = this.hits[this.current]
      if (hit && hit.sheet === this.sheetIndex && hit.row === r && hit.column === c) element.classList.add('current')
      let span = x(c2 + 1) - x(c)
      if (cell && !merge && !cell.fill && !cell.wrap && cell.kind === 's' && cell.text) span = this.overflow(r, c, c1 + 1, span, covered)
      element.style.left = `${x(c)}px`; element.style.top = `${y(r)}px`; element.style.width = `${span}px`; element.style.height = `${y(r2 + 1) - y(r)}px`
      if (span > x(c2 + 1) - x(c)) element.classList.add('runs')
      if (cell?.fill) { element.style.background = cell.fill; const ink = inkOn(cell.fill); if (ink) element.style.color = ink }
      else if (merge) element.classList.add('blank')
      if (cell?.wrap) element.classList.add('wrap')
      if (cell) {
        // A cell has no room for more; the bar shows the whole text of the selected one.
        const most = cell.wrap || merge ? 5000 : 1000
        const text = make('span', 'xl-text', cell.missing ? '' : cell.text.length > most ? `${cell.text.slice(0, most)}…` : cell.text)
        if (cell.link) { text.classList.add('inert-link'); text.title = `Link: ${cell.link} (não abre pela prévia)` }
        element.append(text)
        if (cell.missing) element.classList.add('no-value')
      }
      cells.append(element)
    }
    for (const merge of merges) if (merge[1] <= c1 && merge[3] >= c0) box(merge[0], merge[1])
    for (let r = r0; r <= r1; r++) {
      if (y(r + 1) === y(r)) continue
      const row = sheet.data[r]
      // Text running in from a cell left of the window is drawn from that cell.
      if (row) for (let c = Math.max(0, c0 - 30); c < c0; c++) if (row[c]?.kind === 's' && !covered(r, c) && !this.merges.has(`${r}:${c}`)) box(r, c)
      if (row) for (let c = c0; c <= c1; c++) if (row[c] && !covered(r, c)) box(r, c)
    }
    const selection = this.selectionBox()
    this.body.replaceChildren(lines, cells, ...this.objects.map(item => item.element), ...(selection ? [selection] : []))
    // Headers follow the scroll.
    const columnLabels = document.createDocumentFragment()
    for (let c = c0; c <= c1; c++) {
      const label = make('div', `xl-h${this.selected?.column === c ? ' on' : ''}`, cellName(0, c).replace(/\d+$/, ''))
      label.style.left = `${x(c) - this.scroller.scrollLeft}px`; label.style.width = `${x(c + 1) - x(c)}px`
      if (x(c + 1) === x(c)) label.hidden = true
      columnLabels.append(label)
    }
    this.columnHead.replaceChildren(columnLabels)
    const rowLabels = document.createDocumentFragment()
    for (let r = r0; r <= r1; r++) {
      if (y(r + 1) === y(r)) continue
      const label = make('div', `xl-h${this.selected?.row === r ? ' on' : ''}`, String(r + 1))
      label.style.top = `${y(r) - this.scroller.scrollTop}px`; label.style.height = `${y(r + 1) - y(r)}px`
      rowLabels.append(label)
    }
    this.rowHead.replaceChildren(rowLabels)
  }
  // How far a left-aligned text may run: over the empty cells to its right, up to the window's edge and the text's width.
  private overflow(r: number, c: number, limit: number, own: number, covered: (r: number, c: number) => boolean): number {
    const row = this.sheet.data[r]!
    const s = this.scale
    const text = row[c]!.text, want = text.length * 7 * s + 6
    if (want <= own) return own
    let end = c + 1
    while (end < Math.min(limit + 30, this.sheet.columns) && !row[end]?.text && !row[end]?.missing && !covered(r, end) && !this.merges.has(`${r}:${end}`) && this.columns[end] * s - this.columns[c] * s < want) end++
    return Math.max(own, this.columns[end] * s - this.columns[c] * s)
  }
  private selectionBox(): HTMLElement | null {
    if (!this.selected) return null
    const { row, column } = this.selected, merge = this.merges.get(`${row}:${column}`)
    const s = this.scale, element = make('div', 'xl-selection')
    element.style.left = `${this.columns[column] * s - 1}px`; element.style.top = `${this.rows[row] * s - 1}px`
    element.style.width = `${(this.columns[(merge ? merge[3] : column) + 1] - this.columns[column]) * s + 1}px`
    element.style.height = `${(this.rows[(merge ? merge[2] : row) + 1] - this.rows[row]) * s + 1}px`
    return element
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
    const left = (event.clientX - box.left + this.scroller.scrollLeft) / s, top = (event.clientY - box.top + this.scroller.scrollTop) / s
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
    this.content.classList.remove('formula'); this.saved.className = 'xl-saved'
    if (!at || !cell) return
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
  }
  private reveal(row: number, column: number, center = false) {
    const s = this.scale
    const top = this.rows[row] * s, bottom = this.rows[row + 1] * s, left = this.columns[column] * s, right = this.columns[column + 1] * s
    const view = this.scroller
    if (center || top < view.scrollTop || bottom > view.scrollTop + view.clientHeight) view.scrollTop = Math.max(0, center ? top - view.clientHeight / 3 : top < view.scrollTop ? top : bottom - view.clientHeight)
    if (center || left < view.scrollLeft || right > view.scrollLeft + view.clientWidth) view.scrollLeft = Math.max(0, center ? left - view.clientWidth / 3 : left < view.scrollLeft ? left : right - view.clientWidth)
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
