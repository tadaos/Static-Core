import { withoutSymbols } from './paste-text'

// D62 (as the Maestri does, progress/v5/maestri-referencia-2026-10-29.md §3.2): what is written to deliver a prompt.
// With bracketed paste on, one write of the whole text between the paste markers; without it, 1 KB pieces 30 ms
// apart, so a TUI reading its input in small reads keeps up. The Enter is never in the plan: the confirmation loop
// (host.ts) sends it once the text shows before the cursor.
export type DeliveryWrite = { data: string; delayMs: number }
export const PLAN_CHUNK = 1024
export const PLAN_CHUNK_DELAY_MS = 30

// agentBinary: the agent's launch binary, for a plan of its own later; every agent has the same plan for now.
export function planDelivery({ text, bracketed }: { text: string; bracketed: boolean; agentBinary?: string | null }): { writes: DeliveryWrite[] } {
  if (bracketed) return { writes: [{ data: '\x1b[200~' + text + '\x1b[201~', delayMs: 0 }] }
  const writes: DeliveryWrite[] = []
  // Split by code point, never inside a surrogate pair.
  const points = Array.from(text)
  for (let i = 0; i < points.length; i += PLAN_CHUNK) writes.push({ data: points.slice(i, i + PLAN_CHUNK).join(''), delayMs: i ? PLAN_CHUNK_DELAY_MS : 0 })
  return { writes }
}

// Whether the end of the text still sits before the cursor (the composer holds it, unsent): the last 40 characters,
// or the whole text when shorter, compared without whitespace (a TUI wraps and indents it), down to the part on the
// cursor's own row; or the marker a TUI shows for a long paste. Symbols a TUI drops ('→', '—', D46) are left out of
// both sides when the text has any.
export const TAIL_CHARS = 40
export function tailBeforeCursor(before: string, text: string): boolean {
  if (/\[Pasted (?:text #\d+(?: \+\d+ lines?)?|Content \d+ chars)\]\s*$/.test(before)) return true
  const tail = Array.from(text.trimEnd()).slice(-TAIL_CHARS).join('')
  return endsWith(before, tail, value => value) || endsWith(before, tail, withoutSymbols)
}
function endsWith(before: string, text: string, clean: (value: string) => string): boolean {
  const squash = (value: string) => clean(value).replace(/\s+/g, '')
  const tail = squash(text), shown = squash(before)
  if (!tail || !shown) return false
  let common = 0
  while (common < tail.length && common < shown.length && tail[tail.length - 1 - common] === shown[shown.length - 1 - common]) common++
  // The cursor's row may hold only the text's last few characters (a composer drawn row by row): all of that row, its
  // prompt glyph aside, is then the text's end.
  return common === tail.length || common > 0 && common === shown.replace(/^[❯›>]/, '').length
}
