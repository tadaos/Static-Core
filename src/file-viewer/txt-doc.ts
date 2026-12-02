// A TXT in the viewer: wrapped lines by default (F3), one row per line when the card turns "Quebrar linhas" off.
// Switching rebuilds the view on the same line, zoom and search; the line numbers are the file's either way.
import type { Match } from './search'
import { TxtView } from './txt-view'
import { TxtWrapView } from './txt-wrap'
import type { DocumentView, ViewReport } from './view'

export class TxtDocument implements DocumentView {
  private inner: TxtView | TxtWrapView
  private wrapped = true
  private query = ''
  constructor(private readonly lines: string[], private readonly root: HTMLElement, private readonly report: ViewReport) {
    this.inner = new TxtWrapView(lines, root, report)
  }
  get total() { return this.inner.total }
  zoom(scale: number) { this.inner.zoom(scale) }
  fit() { this.inner.fit() }
  goTo(unit: number, match?: number) { this.inner.goTo(unit, match) }
  search(query: string): Promise<Match[]> { this.query = query; return this.inner.search(query) }
  pageOf(node: Node | null) { return this.inner.pageOf(node) }
  wrap(on: boolean) {
    if (on === this.wrapped) return
    const line = this.inner.line, { scale, fitting } = this.inner.zoomState
    this.inner.destroy()
    this.wrapped = on
    this.inner = on ? new TxtWrapView(this.lines, this.root, this.report, line, scale, fitting) : new TxtView(this.lines, this.root, this.report, line, scale, fitting)
    // The marks come back with the same search, staying on the line the reader was at.
    if (this.query.trim()) { const view = this.inner; void view.search(this.query).then(() => { if (view === this.inner) view.goTo(line) }) }
  }
}
