// The viewer page's side of the transport (contrato 6.6, "Transporte do visualizador sem preload"): main dispatches
// commands as a window CustomEvent and reads events from console.log lines. The page has no preload and no other way
// out; what it says is presentation data, checked again by main. Types only from the protocol: importing its values
// would bundle zod into the page.
import type { FileViewCommand, FileViewEvent } from '../../packages/protocol/file'
import type { Match } from './search'

export const COMMAND_EVENT = 'stcore-file-command'
export const EVENT_PREFIX = 'stcore-file-event:'
export const MAX_RESULTS = 100, MAX_SNIPPET = 240, MAX_SELECTION = 8192, MAX_QUERY = 512
export const MIN_SCALE = 0.25, MAX_SCALE = 5

// A command as main dispatched it, or null for anything outside the contract (never trusted to be well formed).
export function parseCommand(detail: unknown): FileViewCommand | null {
  if (!detail || typeof detail !== 'object') return null
  const row = detail as Record<string, unknown>
  if (row.type === 'zoom' && typeof row.scale === 'number' && row.scale >= MIN_SCALE && row.scale <= MAX_SCALE) return { type: 'zoom', scale: row.scale }
  if (row.type === 'search' && typeof row.query === 'string' && row.query.length <= MAX_QUERY) return { type: 'search', query: row.query }
  if (row.type === 'goTo' && Number.isInteger(row.page) && (row.page as number) >= 1) {
    // F6: a cell of a sheet (A1, no $), never with a match.
    if (row.cell !== undefined) {
      if (row.match !== undefined || typeof row.cell !== 'string' || !CELL.test(row.cell)) return null
      if (row.sheet === undefined) return { type: 'goTo', page: row.page as number, cell: row.cell }
      return typeof row.sheet === 'string' && SHEET.test(row.sheet) ? { type: 'goTo', page: row.page as number, cell: row.cell, sheet: row.sheet } : null
    }
    if (row.match === undefined) return { type: 'goTo', page: row.page as number }
    if (Number.isInteger(row.match) && (row.match as number) >= 0 && (row.match as number) < MAX_RESULTS) return { type: 'goTo', page: row.page as number, match: row.match as number }
    return null
  }
  if (row.type === 'fit') return { type: 'fit' }
  if (row.type === 'wrap' && typeof row.on === 'boolean') return { type: 'wrap', on: row.on }
  if (row.type === 'theme' && [row.accent, row.accent2, row.bg].every(color => typeof color === 'string' && COLOR.test(color)))
    return { type: 'theme', accent: row.accent as string, accent2: row.accent2 as string, bg: row.bg as string }
  return null
}
const COLOR = /^#[0-9a-f]{6}$/i
const CELL = /^[A-Z]{1,3}[1-9]\d{0,6}$/, SHEET = /^[^\p{Cc}\\/:?*[\]]{1,31}$/u
// The user's theme as main passed it in the page's query (F1b), or null when a color is missing or not #rrggbb.
export function themeFromQuery(params: URLSearchParams): Extract<FileViewCommand, { type: 'theme' }> | null {
  return parseCommand({ type: 'theme', accent: params.get('accent'), accent2: params.get('accent2'), bg: params.get('bg') }) as Extract<FileViewCommand, { type: 'theme' }> | null
}
// The three theme colors on the page's root: tokens.css derives every other --sc-* from them.
export function applyTheme(root: HTMLElement, theme: Extract<FileViewCommand, { type: 'theme' }>): void {
  root.style.setProperty('--sc-accent', theme.accent); root.style.setProperty('--sc-accent2', theme.accent2); root.style.setProperty('--sc-bg', theme.bg)
}

export function emit(event: FileViewEvent): void { console.log(EVENT_PREFIX + JSON.stringify(event)) }

// Matches (0-based units) as the event says them: 1-based like goTo, at most 100, each quote at most 240 characters
// with the hit kept whole when it fits.
// A format whose search units are not its navigation units (DOCX tables, PPTX notes, F3) describes each hit itself.
export type Describe = (match: Match) => { page: number; label?: string }
export function searchResults(matches: readonly Match[], limit = MAX_RESULTS, describe?: Describe): Extract<FileViewEvent, { type: 'searchResults' }> {
  return { type: 'searchResults', truncated: matches.length > limit, matches: matches.slice(0, limit).map(match => {
    const place = describe?.(match) ?? { page: match.unit + 1 }
    return place.label ? { page: place.page, text: snippet(match), label: place.label.slice(0, 40) } : { page: place.page, text: snippet(match) }
  }) }
}
function snippet({ before, hit, after }: Match): string {
  const flatHit = hit.replace(/\s+/g, ' ')
  if (flatHit.length >= MAX_SNIPPET) return flatHit.slice(0, MAX_SNIPPET)
  const room = MAX_SNIPPET - flatHit.length, left = Math.min(before.length, Math.ceil(room / 2)), right = Math.min(after.length, room - left)
  const extraLeft = Math.min(before.length - left, room - left - right)
  return before.slice(before.length - left - extraLeft) + flatHit + after.slice(0, right)
}

// A spreadsheet cell (F6) is a selection even when empty: its place is what the card anchors to.
// A sheet name outside Excel's rules (never in a valid file) goes without it.
export function cellSelection(text: string, sheet: number, cell: string, name?: string): Extract<FileViewEvent, { type: 'selection' }> {
  const event: Extract<FileViewEvent, { type: 'selection' }> = { type: 'selection', text: text.slice(0, MAX_SELECTION), page: sheet, cell }
  return name && SHEET.test(name) ? { ...event, sheet: name } : event
}
export function selection(text: string, page: number | null): Extract<FileViewEvent, { type: 'selection' }> {
  const clipped = text.slice(0, MAX_SELECTION)
  return clipped ? { type: 'selection', text: clipped, page } : { type: 'selection', text: '', page: null }
}
