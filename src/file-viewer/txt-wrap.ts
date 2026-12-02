// A TXT with its long lines wrapped at the width (F3, on by default): a paragraph of thousands of characters reads
// without sideways scrolling, and each line keeps its number on its first row. Wrapped lines have different heights,
// so nothing is positioned by arithmetic: lines come in blocks in the normal flow; only the blocks near the visible
// area hold their lines (measured once drawn), the others are empty boxes with an estimated or last measured height.
import { findMatches, type Match } from './search'
import type { DocumentView, ViewReport } from './view'
import { SHOWN_CHARS } from './txt-view'

export const BLOCK = 200
const LINE = 20, FONT = 13

// Rows a line takes at `cols` characters per row (tabs to the next multiple of 8): the estimate for a block not drawn.
export function estimateRows(length: number, cols: number): number {
  return Math.max(1, Math.ceil(Math.min(length, SHOWN_CHARS + 1) / Math.max(1, cols)))
}
// The block holding a 0-based line, and the block's first and last line.
export const blockOf = (line: number) => Math.floor(line / BLOCK)
export const blockLines = (block: number, total: number): [number, number] => [block * BLOCK, Math.min(total, (block + 1) * BLOCK) - 1]

type Block = { element: HTMLDivElement; filled: boolean; measured: number | null }

export class TxtWrapView implements DocumentView {
  private scale = 1
  private fitting = true
  private lastZoom = ''
  private matches: Match[] = []
  private current = -1
  private byLine = new Map<number, Match[]>()
  private lastReported = ''
  private frame: number | null = null
  private resizeTimer: ReturnType<typeof setTimeout> | undefined
  private width = 0
  private readonly blocks: Block[] = []
  private readonly scroller: HTMLDivElement
  private readonly sheet: HTMLDivElement
  private readonly observer: IntersectionObserver
  private readonly resize: ResizeObserver
  constructor(private readonly lines: string[], root: HTMLElement, private readonly report: ViewReport, startLine = 1, scale = 1, fitting = true) {
    this.scale = scale; this.fitting = fitting
    this.scroller = Object.assign(document.createElement('div'), { className: 'scroller' })
    this.sheet = Object.assign(document.createElement('div'), { className: 'sheet txt wrap' })
    this.scroller.append(this.sheet)
    root.replaceChildren(this.scroller)
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.block)
        if (entry.isIntersecting) this.fill(index)
        else this.empty(index)
      }
      this.schedule()
    }, { root: this.scroller, rootMargin: '150% 0px' })
    this.style()
    const count = Math.ceil(lines.length / BLOCK)
    for (let index = 0; index < count; index++) {
      const element = Object.assign(document.createElement('div'), { className: 'block' })
      element.dataset.block = String(index)
      this.blocks.push({ element, filled: false, measured: null })
      this.sheet.append(element)
    }
    this.width = this.scroller.clientWidth
    this.estimate()
    for (const block of this.blocks) this.observer.observe(block.element)
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    this.resize = new ResizeObserver(() => {
      if (this.dead || this.scroller.clientWidth === this.width) return
      clearTimeout(this.resizeTimer)
      this.resizeTimer = setTimeout(() => this.reflow(), 80)
    })
    this.resize.observe(this.scroller)
    this.report.zoom(this.scale, this.fitting); this.lastZoom = `${this.scale}:${this.fitting}`
    if (startLine > 1) requestAnimationFrame(() => { if (!this.dead) this.reveal(startLine - 1, 'start') })
    else this.schedule()
  }
  get total() { return Math.max(1, this.lines.length) }
  get line() { return this.currentLine() }
  get zoomState() { return { scale: this.scale, fitting: this.fitting } }
  private style() {
    this.sheet.style.setProperty('--line', `${Math.round(LINE * this.scale)}px`)
    this.sheet.style.setProperty('--font', `${FONT * this.scale}px`)
    this.sheet.style.setProperty('--gutter', `${String(this.lines.length).length + 2}ch`)
  }
  // Characters per row at this width and font: only for the boxes of blocks not drawn (a drawn block is measured).
  private cols(): number {
    const probe = Object.assign(document.createElement('span'), { className: 'tx', textContent: '0'.repeat(10) })
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'
    this.sheet.append(probe)
    const ch = probe.getBoundingClientRect().width / 10 || 8
    probe.remove()
    const gutter = (String(this.lines.length).length + 3) * ch
    return Math.max(8, Math.floor((this.scroller.clientWidth - gutter - 16) / ch))
  }
  private estimate() {
    const cols = this.cols(), line = Math.round(LINE * this.scale)
    this.blocks.forEach((block, index) => {
      if (block.filled) return
      const [first, last] = blockLines(index, this.lines.length)
      let rows = 0
      for (let at = first; at <= last; at++) rows += estimateRows(this.lines[at].length, cols)
      block.measured = null
      block.element.style.height = `${rows * line}px`
    })
  }
  private fill(index: number) {
    const block = this.blocks[index]
    if (!block || block.filled) return
    const [first, last] = blockLines(index, this.lines.length)
    const rows: HTMLElement[] = []
    for (let at = first; at <= last; at++) rows.push(this.row(at))
    block.element.style.height = ''
    block.element.replaceChildren(...rows)
    block.filled = true
    block.measured = block.element.offsetHeight
  }
  private empty(index: number) {
    const block = this.blocks[index]
    if (!block?.filled) return
    block.measured = block.element.offsetHeight
    block.element.style.height = `${block.measured}px`
    block.element.replaceChildren()
    block.filled = false
  }
  private redraw(index: number) {
    const block = this.blocks[index]
    if (!block?.filled) return
    block.filled = false
    this.fill(index)
  }
  private row(index: number): HTMLElement {
    const row = Object.assign(document.createElement('div'), { className: 'line' })
    row.dataset.line = String(index + 1)
    const number = Object.assign(document.createElement('span'), { className: 'no', textContent: String(index + 1) })
    number.setAttribute('aria-hidden', 'true')
    const text = document.createElement('span'); text.className = 'tx'
    const line = this.lines[index], shown = line.length > SHOWN_CHARS ? line.slice(0, SHOWN_CHARS) : line
    const hits = this.byLine.get(index)
    if (!hits) text.textContent = shown || '​'
    else {
      let at = 0
      for (const hit of hits) {
        if (hit.start >= shown.length) break
        if (hit.start > at) text.append(shown.slice(at, hit.start))
        text.append(Object.assign(document.createElement('mark'), { className: hit === this.matches[this.current] ? 'hit current' : 'hit', textContent: shown.slice(Math.max(at, hit.start), Math.min(shown.length, hit.end)) }))
        at = Math.max(at, Math.min(shown.length, hit.end))
      }
      if (at < shown.length) text.append(shown.slice(at))
    }
    if (shown !== line) text.append(Object.assign(document.createElement('span'), { className: 'cut', textContent: '…' }))
    row.append(number, text)
    return row
  }
  private dead = false
  private schedule() {
    if (this.frame !== null || this.dead) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      const current = this.currentLine(), key = `${current}/${this.total}`
      if (key !== this.lastReported) { this.lastReported = key; this.report.pages(current, this.total) }
    })
  }
  // The first line whose row reaches the top of the scroller (1-based).
  private currentLine(): number {
    if (!this.blocks.length) return 1
    const top = this.scroller.scrollTop + 1
    let low = 0, high = this.blocks.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.blocks[middle].element.offsetTop <= top) low = middle
      else high = middle - 1
    }
    const block = this.blocks[low], [first, last] = blockLines(low, this.lines.length)
    if (!block.filled) {
      const share = (top - block.element.offsetTop) / Math.max(1, block.element.offsetHeight)
      return Math.min(last, first + Math.floor(share * (last - first + 1))) + 1
    }
    const rows = block.element.children
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index] as HTMLElement
      if (row.offsetTop + row.offsetHeight > top) return first + index + 1
    }
    return last + 1
  }
  private rowOf(index: number): HTMLElement | null {
    const block = blockOf(index)
    this.fill(block)
    return this.blocks[block]?.element.children[index - block * BLOCK] as HTMLElement ?? null
  }
  // Width changed: the drawn blocks reflow by themselves; the others get new estimates. The line at the top stays.
  private reflow() {
    const keep = this.currentLine()
    this.width = this.scroller.clientWidth
    this.estimate()
    this.reveal(keep - 1, 'start')
  }
  private reveal(index: number, where: 'start' | 'third') {
    const row = this.rowOf(Math.min(this.lines.length - 1, Math.max(0, index)))
    if (!row) return
    const offset = where === 'third' ? this.scroller.clientHeight / 3 : 0
    this.scroller.scrollTop = Math.max(0, row.offsetTop - offset)
    this.schedule()
    return row
  }
  zoom(scale: number) { this.fitting = false; this.apply(scale) }
  // Wrapped lines always fit the width: fitted is 100%.
  fit() { this.fitting = true; this.apply(1) }
  private apply(scale: number) {
    if (scale !== this.scale) {
      const keep = this.currentLine()
      this.scale = scale
      this.style()
      this.estimate()
      this.reveal(keep - 1, 'start')
    }
    const key = `${this.scale}:${this.fitting}`
    if (key !== this.lastZoom) { this.lastZoom = key; this.report.zoom(this.scale, this.fitting) }
  }
  goTo(line: number, match?: number) {
    if (match !== undefined && this.matches[match]) return this.toCurrent(match)
    const row = this.reveal(Math.min(this.total, Math.max(1, line)) - 1, 'third')
    if (row) { row.classList.add('target'); setTimeout(() => row.classList.remove('target'), 1200) }
  }
  private toCurrent(match: number) {
    const previous = this.matches[this.current]
    this.current = match
    const hit = this.matches[match]
    if (previous) this.redraw(blockOf(previous.unit))
    this.redraw(blockOf(hit.unit))
    const row = this.rowOf(hit.unit)
    const mark = row?.querySelector<HTMLElement>('mark.hit.current')
    const target = mark ?? row
    if (!target) return
    const box = target.getBoundingClientRect(), view = this.scroller.getBoundingClientRect()
    if (box.top < view.top || box.bottom > view.bottom) this.scroller.scrollTop += box.top - view.top - this.scroller.clientHeight / 2
    this.schedule()
  }
  async search(query: string): Promise<Match[]> {
    const touched = new Set([...this.byLine.keys()].map(blockOf))
    this.matches = findMatches(this.lines, query, 5000)
    this.byLine = new Map()
    for (const match of this.matches) { this.byLine.set(match.unit, [...(this.byLine.get(match.unit) ?? []), match]); touched.add(blockOf(match.unit)) }
    this.current = this.matches.length ? 0 : -1
    for (const block of touched) this.redraw(block)
    if (this.matches[0]) this.toCurrent(0)
    return this.matches
  }
  pageOf(node: Node | null): number | null {
    const element = node instanceof Element ? node : node?.parentElement
    const line = element?.closest<HTMLElement>('.line')?.dataset.line
    return line ? Number(line) : null
  }
  // Replaced by the other mode: nothing of this view reports or reacts any more (its scroller is detached).
  destroy() { this.dead = true; this.observer.disconnect(); this.resize.disconnect(); clearTimeout(this.resizeTimer); if (this.frame !== null) cancelAnimationFrame(this.frame) }
}
