import type { PasteEvidence } from './adapter'

const pattern = (value: string) => value.split('\n').map(row => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\n]*')
// Some TUIs drop characters from a paste (5.35: '→' in Codex; D46, delivery capture 2026-10-28: the dash '—') while
// letters (accents included), digits, ASCII punctuation and spacing survive. Only an envelope that has such characters
// (anything outside letters, marks, digits, whitespace and printable ASCII) gets this second comparison without them,
// as strict as the first about everything else.
const SYMBOL = /[^\p{L}\p{M}\p{N}\s\x21-\x7e]/u
const withoutSymbols = (value: string) => value.replace(/[^\p{L}\p{M}\p{N}\s\x21-\x7e]/gu, '')
const sameText = (rendered: string, envelope: string) => rendered === envelope || rendered.replace(/\n/g, '') === envelope.replace(/\n/g, '') || new RegExp('^' + pattern(rendered) + '$').test(envelope)
// A full-screen TUI paints every cell: a real row comes padded with spaces to the terminal's width (Codex 0.164 and
// Claude 2.1 captures). The padding is not part of the paste, and the envelope's own trailing spaces cannot be seen.
const visibleRows = (rows: string[]) => rows.map(row => row.trimEnd())
export function pasteProof(rows: string[], whole: string): PasteEvidence['proof'] {
  const lines = visibleRows(rows), envelope = whole.trimEnd()
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  if (sameText(lines.join('\n'), envelope)) return 'full-text'
  const rendered = lines.join('\n')
  if (SYMBOL.test(envelope) && rendered.trim() && sameText(withoutSymbols(rendered), withoutSymbols(envelope))) return 'symbols-dropped'
  for (const match of rendered.matchAll(/\[…\]|\[\.\.\.\]|\[\d+ (?:lines?|characters?) (?:omitted|hidden)\]|…|\.{3}/g)) {
    const prefix = rendered.slice(0, match.index), suffix = rendered.slice(match.index! + match[0].length)
    if (prefix.replace(/\n/g, '').length < 64 || suffix.replace(/\n/g, '').length < 64) continue
    const start = new RegExp('^' + pattern(prefix)).exec(envelope), end = new RegExp(pattern(suffix) + '$').exec(envelope)
    if (start && end && start[0].length + end[0].length < envelope.length) return 'collapsed-marker'
  }
  return null
}

// The character counts a TUI may show for the whole envelope collapsed into a marker: its code points, or those left
// once the symbols it drops are gone (D50, Codex 0.164 delivery capture 2026-10-28: 1756 characters with four '→',
// shown as "[Pasted Content 1752 chars]").
export function pastedCounts(whole: string): number[] {
  const all = [...whole].length, kept = [...withoutSymbols(whole)].length
  return all === kept ? [all] : [all, kept]
}

// We already observed an empty composer and performed our single paste. After
// three seconds, a visible request-specific prefix is sufficient product evidence. So is its end: a long paste
// scrolls the composer to its last rows, the first ones out of view (Claude 2.1.312, live test 2026-10-28).
export function pastePrefix(rows: string[], whole: string): boolean {
  const lines = visibleRows(rows), envelope = whole.trimEnd()
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  const visible = lines.join('\n')
  const long = (text: string, all: string) => text.replace(/\n/g, '').length >= Math.min(64, all.replace(/\n/g, '').length)
  const part = (text: string, all: string) => long(text, all) && (new RegExp('^' + pattern(text)).test(all) || new RegExp(pattern(text) + '$').test(all))
  return part(visible, envelope) || SYMBOL.test(envelope) && part(withoutSymbols(visible), withoutSymbols(envelope))
}
