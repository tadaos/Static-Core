// A TXT in the File card's viewer with "Quebrar linhas" off: read-only, numbered lines, no wrapping (a line is a line,
// as the agent's line numbers say). Every line has the same height, so only the lines near the visible area are in
// the DOM and a 50 MiB log scrolls like a small one. Wrapped (the default, F3) is txt-wrap.ts; txt-doc.ts switches.
import { findMatches, type Match } from './search'
import type { DocumentView, ViewReport } from './view'

const LINE = 20, FONT = 13, OVERSCAN = 40
// A line longer than this shows cut (with …); the search still covers all of it.
export const SHOWN_CHARS = 20000

// The lines to draw for a scroll position: plain arithmetic, every line has the same height.
export function lineRange(scrollTop: number, viewport: number, lineHeight: number, total: number, overscan = OVERSCAN): [number, number] {
  if (!total) return [0, -1]
  const first = Math.floor(scrollTop / lineHeight), last = Math.ceil((scrollTop + viewport) / lineHeight)
  return [Math.max(0, first - overscan), Math.min(total - 1, last + overscan)]
}

export class TxtView implements DocumentView {
  private scale = 1
  private matches: Match[] = []
  private current = -1
  private fitting = true
  private lastZoom = ''
  private byLine = new Map<number, Match[]>()
  private frame: number | null = null
  private drawn: [number, number] = [0, -1]
  private lastReported = ''
  private readonly scroller: HTMLDivElement
  private readonly sheet: HTMLDivElement
  private readonly longest: number
  constructor(private readonly lines: string[], root: HTMLElement, private readonly report: ViewReport, startLine = 1, scale = 1, fitting = true) {
    this.scroller = Object.assign(document.createElement('div'), { className: 'scroller' })
    this.sheet = Object.assign(document.createElement('div'), { className: 'sheet txt' })
    this.scroller.append(this.sheet)
    root.replaceChildren(this.scroller)
    this.longest = Math.min(SHOWN_CHARS + 1, lines.reduce((max, line) => Math.max(max, line.length), 0))
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    new ResizeObserver(() => this.schedule()).observe(this.scroller)
    this.layout()
    this.fitting = fitting
    this.apply(scale)
    if (startLine > 1) this.scroller.scrollTop = (startLine - 1) * this.lineHeight
  }
  get total() { return Math.max(1, this.lines.length) }
  get line() { return Math.min(this.total, Math.floor(this.scroller.scrollTop / this.lineHeight) + 1) }
  get zoomState() { return { scale: this.scale, fitting: this.fitting } }
  // Replaced by the wrapped view: its detached scroller's observers must not report a position any more.
  private dead = false
  destroy() { this.dead = true; if (this.frame !== null) cancelAnimationFrame(this.frame) }
  private get lineHeight() { return Math.round(LINE * this.scale) }
  private layout() {
    const digits = String(this.lines.length).length
    this.sheet.style.setProperty('--line', `${this.lineHeight}px`)
    this.sheet.style.setProperty('--font', `${FONT * this.scale}px`)
    this.sheet.style.setProperty('--gutter', `${digits + 2}ch`)
    this.sheet.style.height = `${this.lines.length * this.lineHeight}px`
    this.sheet.style.width = `calc(${digits + 2}ch + ${this.longest + 2}ch)`
    this.drawn = [0, -1]
    this.sheet.replaceChildren()
    this.schedule()
  }
  private schedule() {
    if (this.frame !== null || this.dead) return
    this.frame = requestAnimationFrame(() => { this.frame = null; this.update() })
  }
  private update() {
    const range = lineRange(this.scroller.scrollTop, this.scroller.clientHeight, this.lineHeight, this.lines.length)
    if (range[0] !== this.drawn[0] || range[1] !== this.drawn[1]) {
      this.drawn = range
      const rows: HTMLElement[] = []
      for (let index = range[0]; index <= range[1]; index++) rows.push(this.row(index))
      this.sheet.replaceChildren(...rows)
    }
    const current = Math.min(this.total, Math.floor(this.scroller.scrollTop / this.lineHeight) + 1), key = `${current}/${this.total}`
    if (key !== this.lastReported) { this.lastReported = key; this.report.pages(current, this.total) }
  }
  private row(index: number): HTMLElement {
    const row = Object.assign(document.createElement('div'), { className: 'line' })
    row.style.top = `${index * this.lineHeight}px`
    row.dataset.line = String(index + 1)
    const number = Object.assign(document.createElement('span'), { className: 'no', textContent: String(index + 1) })
    number.setAttribute('aria-hidden', 'true')
    const text = document.createElement('span'); text.className = 'tx'
    const line = this.lines[index], shown = line.length > SHOWN_CHARS ? line.slice(0, SHOWN_CHARS) : line
    const hits = this.byLine.get(index)
    if (!hits) text.textContent = shown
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
  zoom(scale: number) {
    this.fitting = false
    this.apply(scale)
  }
  // Lines do not wrap, so a TXT "fitted to the width" is its 100%.
  fit() {
    this.fitting = true
    this.apply(1)
  }
  private apply(scale: number) {
    if (scale !== this.scale) {
      const line = this.scroller.scrollTop / this.lineHeight
      this.scale = scale
      this.layout()
      this.scroller.scrollTop = line * this.lineHeight
    }
    const key = `${this.scale}:${this.fitting}`
    if (key !== this.lastZoom) { this.lastZoom = key; this.report.zoom(this.scale, this.fitting) }
  }
  goTo(line: number, match?: number) {
    if (match !== undefined && this.matches[match]) return this.toCurrent(match)
    const index = Math.min(this.total, Math.max(1, line)) - 1
    this.scroller.scrollTop = Math.max(0, index * this.lineHeight - this.scroller.clientHeight / 3)
    this.flash(index)
  }
  // The hit as the current one: its line in view, redrawn with the mark, and the mark scrolled in sideways if needed.
  private toCurrent(match: number) {
    this.current = match
    const index = this.matches[match].unit
    const top = index * this.lineHeight
    if (top < this.scroller.scrollTop || top > this.scroller.scrollTop + this.scroller.clientHeight - this.lineHeight)
      this.scroller.scrollTop = Math.max(0, top - this.scroller.clientHeight / 3)
    this.drawn = [0, -1]
    this.update()
    this.sheet.querySelector('mark.hit.current')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }
  private flash(index: number) {
    requestAnimationFrame(() => {
      const row = this.sheet.querySelector<HTMLElement>(`.line[data-line="${index + 1}"]`)
      row?.classList.add('target'); setTimeout(() => row?.classList.remove('target'), 1200)
    })
  }
  async search(query: string): Promise<Match[]> {
    this.matches = findMatches(this.lines, query, 5000)
    this.byLine = new Map()
    for (const match of this.matches) this.byLine.set(match.unit, [...(this.byLine.get(match.unit) ?? []), match])
    this.current = this.matches.length ? 0 : -1
    this.drawn = [0, -1]
    this.update()
    if (this.matches[0]) this.toCurrent(0)
    return this.matches
  }
  pageOf(node: Node | null): number | null {
    const element = node instanceof Element ? node : node?.parentElement
    const line = element?.closest<HTMLElement>('.line')?.dataset.line
    return line ? Number(line) : null
  }
}
