import type { Match } from './search'

// What the page does with a loaded document, PDF or TXT alike: units are pages or lines, 1-based as in goTo.
export interface DocumentView {
  readonly total: number
  zoom(scale: number): void
  goTo(unit: number): void
  search(query: string): Promise<Match[]>
  pageOf(node: Node | null): number | null
}
export type ViewError = 'load_failed' | 'invalid_document' | 'password_required'
