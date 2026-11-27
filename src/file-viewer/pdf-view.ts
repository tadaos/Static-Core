// A PDF in the File card's viewer (plano-arquivos §2, contrato 6.6): pdf.js on the bytes main served, in this page's
// isolated guest. Pages are drawn only near the visible area (the rest are boxes of the right size), each with its
// canvas and a text layer for selecting and marking hits. No annotation layer: no links, forms or scripts run, and
// pdf.js 6 has no eval path left to turn off (isEvalSupported is gone; the page's CSP forbids eval anyway).
import { getDocument, GlobalWorkerOptions, InvalidPDFException, PasswordException, RenderingCancelledException, TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist'
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { CSS_UNITS, fitScale, stack, pageAt, visibleRange, type Size } from './layout'
import { findMatches, type Match } from './search'
import type { DocumentView, ViewError, ViewReport } from './view'

GlobalWorkerOptions.workerSrc = workerUrl
// A canvas never above this many pixels (zoomed-in large pages draw at a lower resolution instead of failing).
const MAX_PIXELS = 16_777_216
const HIGHLIGHT_LIMIT = 5000

type Slot = { element: HTMLDivElement; drawn: number; task: RenderTask | null; layer: TextLayer | null; token: number }
type PageText = { text: string; starts: number[]; lengths: number[] }
type Report = ViewReport & { noText(): void }

export async function openPdf(data: ArrayBuffer, root: HTMLElement, report: Report): Promise<DocumentView> {
  const assets = new URL('pdfjs/', location.href).href
  const task = getDocument({
    data: new Uint8Array(data), cMapUrl: `${assets}cmaps/`, cMapPacked: true, standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`, iccUrl: `${assets}iccs/`, enableXfa: false, useSystemFonts: false, stopAtErrors: false
  })
  let doc: PDFDocumentProxy
  try { doc = await task.promise }
  catch (error) { throw viewError(error) }
  return new PdfView(doc, root, report).start()
}
function viewError(error: unknown): ViewError {
  if (error instanceof PasswordException) return 'password_required'
  if (error instanceof InvalidPDFException) return 'invalid_document'
  return 'load_failed'
}

class PdfView implements DocumentView {
  private scale = 1
  private sizes: Size[] = []
  private tops: number[] = []
  private heights: number[] = []
  private slots: Slot[] = []
  private texts: (PageText | null)[] = []
  private contents: (TextContent | null)[] = []
  private textsDone: Promise<void> = Promise.resolve()
  private matches: Match[] = []
  private current = -1
  private reveal = false
  private query = ''
  private frame: number | null = null
  private lastReported = ''
  private lastZoom = ''
  private fitting = false
  private fitTimer: ReturnType<typeof setTimeout> | undefined
  private readonly scroller: HTMLDivElement
  private readonly sheet: HTMLDivElement
  constructor(private readonly doc: PDFDocumentProxy, root: HTMLElement, private readonly report: Report) {
    this.scroller = Object.assign(document.createElement('div'), { className: 'scroller' })
    this.sheet = Object.assign(document.createElement('div'), { className: 'sheet pdf' })
    this.scroller.append(this.sheet)
    root.replaceChildren(this.scroller)
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    // Resizing the card (or maximizing it, or the grid) refits while fitted; debounced, since a zoom redraws every page.
    new ResizeObserver(() => {
      this.schedule()
      if (this.fitting) { clearTimeout(this.fitTimer); this.fitTimer = setTimeout(() => this.refit(), 100) }
    }).observe(this.scroller)
  }
  get total() { return this.doc.numPages }

  async start(): Promise<this> {
    const first = (await this.doc.getPage(1)).getViewport({ scale: 1 })
    // Until each page's own size is known, every page takes the first one's (most documents have one size).
    this.sizes = Array.from({ length: this.total }, () => ({ width: first.width, height: first.height }))
    this.texts = Array(this.total).fill(null); this.contents = Array(this.total).fill(null)
    this.slots = this.sizes.map((_, index) => {
      const element = Object.assign(document.createElement('div'), { className: 'page' })
      element.dataset.page = String(index + 1)
      this.sheet.append(element)
      return { element, drawn: 0, task: null, layer: null, token: 0 }
    })
    this.layout()
    // A document opens fitted to the width (the card may then ask for its own zoom).
    this.fitting = true; this.refit()
    this.textsDone = this.readPages()
    return this
  }
  // Every page's size and text, one at a time in the worker: the text feeds the search and says whether the PDF has
  // any (a scanned one has none).
  private async readPages() {
    let changed = false, any = false
    for (let index = 0; index < this.total; index++) {
      const page = await this.doc.getPage(index + 1)
      const { width, height } = page.getViewport({ scale: 1 })
      if (width !== this.sizes[index].width || height !== this.sizes[index].height) { this.sizes[index] = { width, height }; changed = true }
      const content = await page.getTextContent().catch(() => null)
      this.contents[index] = content
      this.texts[index] = pageText(content)
      if (this.texts[index]!.text.trim()) any = true
    }
    if (changed) { this.relayout(); this.refit() }
    if (!any) this.report.noText()
  }

  private layout() {
    const css = this.scale * CSS_UNITS
    const { tops, total } = stack(this.sizes, css)
    this.tops = tops; this.heights = this.sizes.map(size => Math.round(size.height * css))
    this.sheet.style.height = `${total}px`
    this.sheet.style.width = `${Math.max(...this.sizes.map(size => Math.floor(size.width * css))) + 24}px`
    this.slots.forEach((slot, index) => {
      const style = slot.element.style
      style.top = `${tops[index]}px`; style.width = `${Math.floor(this.sizes[index].width * css)}px`; style.height = `${this.heights[index]}px`
      // The text layer's sizes are pdf.js CSS math over these (setLayerDimensions); without them it collapses.
      style.setProperty('--scale-factor', String(css)); style.setProperty('--user-unit', '1'); style.setProperty('--total-scale-factor', String(css))
      style.setProperty('--scale-round-x', '1px'); style.setProperty('--scale-round-y', '1px')
    })
    this.schedule()
  }
  // A new layout keeps the reader on the same spot of the same page.
  private relayout() {
    const anchor = this.anchor()
    for (const slot of this.slots) this.clear(slot)
    this.layout()
    this.scroller.scrollTop = this.tops[anchor.page] + anchor.fraction * this.heights[anchor.page]
  }
  private anchor() {
    const page = Math.max(0, pageAt(this.tops, this.heights, this.scroller.scrollTop))
    return { page, fraction: this.heights[page] ? (this.scroller.scrollTop - this.tops[page]) / this.heights[page] : 0 }
  }
  private schedule() {
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => { this.frame = null; this.update() })
  }
  private update() {
    const [first, last] = visibleRange(this.tops, this.heights, this.scroller.scrollTop, this.scroller.clientHeight, 1)
    this.slots.forEach((slot, index) => {
      if (index >= first && index <= last) { if (slot.drawn !== this.scale) void this.draw(index) }
      else if (slot.drawn || slot.task) this.clear(slot)
    })
    const current = pageAt(this.tops, this.heights, this.scroller.scrollTop + this.scroller.clientHeight / 3) + 1
    const key = `${current}/${this.total}`
    if (key !== this.lastReported) { this.lastReported = key; this.report.pages(current, this.total) }
  }
  private clear(slot: Slot) {
    slot.token++
    slot.task?.cancel(); slot.task = null
    slot.layer?.cancel(); slot.layer = null
    for (const canvas of slot.element.querySelectorAll('canvas')) { canvas.width = 0; canvas.height = 0 }
    slot.element.replaceChildren()
    slot.drawn = 0
  }
  private async draw(index: number) {
    const slot = this.slots[index], scale = this.scale, token = ++slot.token
    slot.task?.cancel(); slot.layer?.cancel()
    slot.drawn = scale
    let page: PDFPageProxy
    try { page = await this.doc.getPage(index + 1) } catch { return }
    if (token !== slot.token) return
    const viewport = page.getViewport({ scale: scale * CSS_UNITS })
    const output = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / Math.max(1, viewport.width * viewport.height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width * output); canvas.height = Math.floor(viewport.height * output)
    canvas.style.width = `${Math.floor(viewport.width)}px`; canvas.style.height = `${Math.floor(viewport.height)}px`
    const layer = Object.assign(document.createElement('div'), { className: 'textLayer' })
    slot.element.replaceChildren(canvas, layer)
    slot.task = page.render({ canvas, viewport, transform: output !== 1 ? [output, 0, 0, output, 0, 0] : undefined })
    try { await slot.task.promise }
    catch (error) { if (!(error instanceof RenderingCancelledException) && token === slot.token) slot.element.classList.add('failed'); return }
    finally { if (token === slot.token) slot.task = null }
    if (token !== slot.token) return
    const content = this.contents[index] ?? await page.getTextContent().catch(() => null)
    if (!content || token !== slot.token) return
    slot.layer = new TextLayer({ textContentSource: content, container: layer, viewport })
    try { await slot.layer.render() } catch { return }
    if (token !== slot.token) return
    this.mark(index)
    if (this.reveal && this.matches[this.current]?.unit === index) this.showCurrent()
  }
  // The current hit centered in view, once its page is drawn (virtualized pages draw only near the visible area).
  private showCurrent() {
    const mark = this.slots[this.matches[this.current]?.unit]?.element.querySelector('mark.hit.current')
    if (!mark) return
    this.reveal = false
    mark.scrollIntoView({ block: 'center', inline: 'center' })
  }
  private toCurrent() {
    const hit = this.matches[this.current]
    if (!hit) return
    this.slots.forEach((slot, index) => { if (slot.layer) this.mark(index) })
    this.reveal = true
    if (this.slots[hit.unit].layer) this.showCurrent()
    if (this.reveal) this.scroller.scrollTop = this.tops[hit.unit] - 6
  }
  // The hits on one drawn page, marked in its text layer (each item's span holds exactly its string).
  private mark(index: number) {
    const slot = this.slots[index], text = this.texts[index], layer = slot.layer
    if (!layer || !text) return
    const divs = layer.textDivs, strings = layer.textContentItemsStr
    divs.forEach((div, item) => { if (div.firstElementChild) div.textContent = strings[item] })
    const current = this.matches[this.current]
    const hits = this.matches.filter(match => match.unit === index)
    if (!hits.length) return
    divs.forEach((div, item) => {
      const start = text.starts[item], end = start + text.lengths[item]
      const inside = hits.filter(hit => hit.start < end && hit.end > start)
      if (!inside.length) return
      const string = strings[item], parts: Node[] = []
      let at = 0
      for (const hit of inside) {
        const from = Math.max(0, hit.start - start), to = Math.min(string.length, hit.end - start)
        if (from > at) parts.push(document.createTextNode(string.slice(at, from)))
        parts.push(Object.assign(document.createElement('mark'), { className: hit === current ? 'hit current' : 'hit', textContent: string.slice(Math.max(from, at), to) }))
        at = Math.max(at, to)
      }
      if (at < string.length) parts.push(document.createTextNode(string.slice(at)))
      div.replaceChildren(...parts)
    })
  }

  zoom(scale: number) {
    this.fitting = false
    this.apply(scale)
  }
  fit() {
    this.fitting = true
    this.refit()
  }
  // While fitted: the scale that fits the widest page to the scroller (not while the page is hidden, width ~0).
  private refit() {
    if (!this.fitting || this.scroller.clientWidth < 48) return
    this.apply(fitScale(this.sizes, this.scroller.clientWidth))
  }
  private apply(scale: number) {
    if (scale !== this.scale) {
      const anchor = this.anchor()
      this.scale = scale
      for (const slot of this.slots) this.clear(slot)
      this.layout()
      this.scroller.scrollTop = this.tops[anchor.page] + anchor.fraction * this.heights[anchor.page]
    }
    const key = `${this.scale}:${this.fitting}`
    if (key !== this.lastZoom) { this.lastZoom = key; this.report.zoom(this.scale, this.fitting) }
  }
  goTo(page: number, match?: number) {
    if (match !== undefined && this.matches[match]) { this.current = match; return this.toCurrent() }
    const index = Math.min(this.total, Math.max(1, page)) - 1
    this.scroller.scrollTop = this.tops[index] - 6
  }
  async search(query: string): Promise<Match[]> {
    this.query = query
    await this.textsDone
    if (query !== this.query) return []
    this.matches = findMatches(this.texts.map(text => text?.text ?? ''), query, HIGHLIGHT_LIMIT)
    this.current = this.matches.length ? 0 : -1
    this.reveal = false
    this.slots.forEach((slot, index) => { if (slot.layer) this.mark(index) })
    if (this.matches[0]) {
      const index = this.matches[0].unit
      if (this.tops[index] > this.scroller.scrollTop + this.scroller.clientHeight || this.tops[index] + this.heights[index] < this.scroller.scrollTop) this.toCurrent()
    }
    return this.matches
  }
  // The page a selection starts on (1-based), or null.
  pageOf(node: Node | null): number | null {
    const element = node instanceof Element ? node : node?.parentElement
    const page = element?.closest<HTMLElement>('.page')?.dataset.page
    return page ? Number(page) : null
  }
}

// The searchable text of a page: its items joined as the text layer lays them out (a line break after an item that
// ends a line), with where each item starts, so a hit maps back to the spans it covers.
function pageText(content: TextContent | null): PageText {
  const starts: number[] = [], lengths: number[] = []
  let text = ''
  for (const item of content?.items ?? []) {
    if (!('str' in item)) continue
    const row = item as TextItem
    starts.push(text.length); lengths.push(row.str.length)
    text += row.str + (row.hasEOL ? '\n' : '')
  }
  return { text, starts, lengths }
}
