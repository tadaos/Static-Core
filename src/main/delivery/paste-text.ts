import type { PasteEvidence } from './adapter'

const pattern = (value: string) => value.split('\n').map(row => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\n]*')
export function pasteProof(rows: string[], envelope: string): PasteEvidence['proof'] {
  const lines = [...rows]
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  if (lines.join('\n') === envelope || lines.join('') === envelope.replace(/\n/g, '') || new RegExp('^' + pattern(lines.join('\n')) + '$').test(envelope)) return 'full-text'
  const rendered = lines.join('\n')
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
  return new RegExp('^' + pattern(visible)).test(envelope)
}
