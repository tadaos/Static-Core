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
  if (row.type === 'goTo' && Number.isInteger(row.page) && (row.page as number) >= 1) return { type: 'goTo', page: row.page as number }
  return null
}

export function emit(event: FileViewEvent): void { console.log(EVENT_PREFIX + JSON.stringify(event)) }

// Matches (0-based units) as the event says them: 1-based like goTo, at most 100, each quote at most 240 characters
// with the hit kept whole when it fits.
export function searchResults(matches: readonly Match[], limit = MAX_RESULTS): Extract<FileViewEvent, { type: 'searchResults' }> {
  return { type: 'searchResults', truncated: matches.length > limit, matches: matches.slice(0, limit).map(match => ({ page: match.unit + 1, text: snippet(match) })) }
}
function snippet({ before, hit, after }: Match): string {
  const flatHit = hit.replace(/\s+/g, ' ')
  if (flatHit.length >= MAX_SNIPPET) return flatHit.slice(0, MAX_SNIPPET)
  const room = MAX_SNIPPET - flatHit.length, left = Math.min(before.length, Math.ceil(room / 2)), right = Math.min(after.length, room - left)
  const extraLeft = Math.min(before.length - left, room - left - right)
  return before.slice(before.length - left - extraLeft) + flatHit + after.slice(0, right)
}

export function selection(text: string, page: number | null): Extract<FileViewEvent, { type: 'selection' }> {
  const clipped = text.slice(0, MAX_SELECTION)
  return clipped ? { type: 'selection', text: clipped, page } : { type: 'selection', text: '', page: null }
}
