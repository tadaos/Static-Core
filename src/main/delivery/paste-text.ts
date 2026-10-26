import type { PasteEvidence } from './adapter'

const pattern = (value: string) => value.split('\n').map(row => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\n]*')
// Some TUIs drop symbol characters from a paste (an arrow, an emoji: 5.35, seen with '→' in Codex) while letters,
// digits, punctuation and spacing survive. Only an envelope that has symbols gets this second, symbol-less comparison,
// as strict as the first about everything else.
const SYMBOL = /\p{S}/u
const withoutSymbols = (value: string) => value.replace(/\p{S}/gu, '')
const sameText = (rendered: string, envelope: string) => rendered === envelope || rendered.replace(/\n/g, '') === envelope.replace(/\n/g, '') || new RegExp('^' + pattern(rendered) + '$').test(envelope)
export function pasteProof(rows: string[], envelope: string): PasteEvidence['proof'] {
  const lines = [...rows]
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

// We already observed an empty composer and performed our single paste. After
// three seconds, a visible request-specific prefix is sufficient product evidence.
export function pastePrefix(rows: string[], envelope: string): boolean {
  const lines = [...rows]
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  const visible = lines.join('\n')
  if (visible.replace(/\n/g, '').length < Math.min(64, envelope.replace(/\n/g, '').length)) return false
  if (new RegExp('^' + pattern(visible)).test(envelope)) return true
  return SYMBOL.test(envelope) && new RegExp('^' + pattern(withoutSymbols(visible))).test(withoutSymbols(envelope))
}
