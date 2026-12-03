import type { Match } from './search'

// What the page does with a loaded document, PDF or TXT alike: units are pages or lines, 1-based as in goTo.
// fit() keeps the document fitted to the width until a zoom(); match is an index in the last search's hits.
export interface DocumentView {
  readonly total: number
  zoom(scale: number): void
  fit(): void
  goTo(unit: number, match?: number): void
  search(query: string): Promise<Match[]>
  pageOf(node: Node | null): number | null
  // TXT only (F3): long lines wrap at the width, on by default.
  wrap?(on: boolean): void
  // DOCX and PPTX (F3): the unit and label of a hit, when the hit's search unit is not a navigation unit.
  describe?(match: Match): { page: number; label?: string }
  // XLSX (F6): a cell of a sheet (1-based), shown and selected; false when the sheet or the cell is not in the grid.
  goToCell?(sheet: number | string, cell: string): boolean
}
export type ViewReport = { pages(unit: number, total: number): void; zoom(scale: number, fit: boolean): void }
export type ViewError = 'load_failed' | 'invalid_document' | 'password_required' | 'limit_exceeded'
