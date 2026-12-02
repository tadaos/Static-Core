// The part DOCX and PPTX share in the viewer (F3): an HTML document in one scroller, scaled with CSS zoom, with
// numbered units (a paragraph, a slide) that goTo scrolls to and the page/total report follows, and search marks as
// CSS highlights (marks.ts). Each format builds the content and says what its units are.
import { MAX_ZOOM, MIN_ZOOM } from './layout'
import { Marks } from './marks'
import type { Match } from './search'
import type { DocumentView, ViewReport } from './view'

// A unit to navigate to: its elements (a paragraph split by a page break has two) and its 1-based number.
export type Unit = { number: number; elements: HTMLElement[] }
// What the search covers: the navigable units and, for DOCX, the tables between them (a hit there is described by
// the paragraph before and a label).
export type SearchUnit = { page: number; elements: HTMLElement[]; label?: (at: Text | null) => string | undefined }

export abstract class FlowView implements DocumentView {
  protected scale = 1
  private fitting = true
  private lastZoom = ''
  private lastReported = ''
  private frame: number | null = null
  private fitTimer: ReturnType<typeof setTimeout> | undefined
  protected units: Unit[] = []
  protected searchUnits: SearchUnit[] = []
  private marks = new Marks(() => this.searchUnits.map(unit => unit.elements))
  readonly scroller: HTMLDivElement
  readonly sheet: HTMLDivElement
  constructor(root: HTMLElement, className: string, private readonly report: ViewReport) {
    this.scroller = Object.assign(document.createElement('div'), { className: 'scroller' })
    this.sheet = Object.assign(document.createElement('div'), { className: `sheet flow ${className}` })
    this.scroller.append(this.sheet)
    root.replaceChildren(this.scroller)
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    new ResizeObserver(() => {
      this.schedule()
      if (this.fitting) { clearTimeout(this.fitTimer); this.fitTimer = setTimeout(() => this.apply(this.fitScale()), 80) }
    }).observe(this.scroller)
  }
  get total() { return Math.max(1, this.units.length) }
  // The scale that fits the content's natural width (at zoom 1) in the scroller.
  protected abstract fitScale(): number
  // Called once the content is in the sheet: reports the zoom and the first position.
  protected started() { this.apply(this.fitScale()); this.schedule() }

  private schedule() {
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      const current = this.currentUnit(), key = `${current}/${this.total}`
      if (key !== this.lastReported) { this.lastReported = key; this.report.pages(current, this.total) }
    })
  }
  // The last unit whose top is above a third of the visible area (or the first).
  private currentUnit(): number {
    if (!this.units.length) return 1
    const line = this.scroller.getBoundingClientRect().top + Math.min(40, this.scroller.clientHeight / 3)
    let low = 0, high = this.units.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.units[middle].elements[0].getBoundingClientRect().top <= line) low = middle
      else high = middle - 1
    }
    return this.units[low].number
  }
  zoom(scale: number) { this.fitting = false; this.apply(scale) }
  fit() { this.fitting = true; this.apply(this.fitScale()) }
  private apply(scale: number) {
    scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale))
    if (scale !== this.scale) {
      const keep = this.currentUnit()
      this.scale = scale
      this.sheet.style.zoom = String(scale)
      if (keep > 1) this.scrollTo(this.units[keep - 1]?.elements[0], 0)
    }
    const key = `${this.scale}:${this.fitting}`
    if (key !== this.lastZoom) { this.lastZoom = key; this.report.zoom(this.scale, this.fitting) }
  }
  private scrollTo(target: Element | null | undefined, offset: number) {
    if (!target) return
    const box = target.getBoundingClientRect(), view = this.scroller.getBoundingClientRect()
    this.scroller.scrollTop += box.top - view.top - offset
    this.schedule()
  }
  goTo(unit: number, match?: number) {
    if (match !== undefined && this.marks.matches[match]) return this.toCurrent(match)
    const target = this.units[Math.min(this.units.length, Math.max(1, unit)) - 1]
    if (!target) return
    this.scrollTo(target.elements[0], this.scroller.clientHeight / 3)
    for (const element of target.elements) { element.classList.add('unit-target'); setTimeout(() => element.classList.remove('unit-target'), 1200) }
  }
  private toCurrent(index: number) {
    const range = this.marks.current(index)
    if (!range) return
    const box = range.getBoundingClientRect(), view = this.scroller.getBoundingClientRect()
    if (box.top < view.top || box.bottom > view.bottom) this.scroller.scrollTop += box.top - view.top - this.scroller.clientHeight / 2
    if (box.left < view.left || box.right > view.right) this.scroller.scrollLeft += box.left - view.left - this.scroller.clientWidth / 2
    this.schedule()
  }
  async search(query: string): Promise<Match[]> {
    const matches = this.marks.search(query)
    if (matches.length) this.toCurrent(0)
    return matches
  }
  // How a hit is said in the card's list: its unit number and, when the unit alone would mislead, a label.
  describe(match: Match): { page: number; label?: string } {
    const unit = this.searchUnits[match.unit]
    const label = unit?.label?.(this.marks.nodeAt(match.unit, match.start))
    return label ? { page: unit.page, label } : { page: unit?.page ?? 1 }
  }
  pageOf(node: Node | null): number | null {
    const element = node instanceof Element ? node : node?.parentElement
    const unit = element?.closest<HTMLElement>('[data-unit]')?.dataset.unit
    return unit ? Number(unit) : null
  }
}
