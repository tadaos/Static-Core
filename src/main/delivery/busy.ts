// D57 (analysis 2026-10-28): what marks a turn still running, told from transcript text by its shape and its place.
// A status line starts at the row's first column (a reply is indented, or prefixed "●" by Claude and "•" by Codex
// with other words), and only rows after the last echo of a prompt count: "esc to interrupt" or "* loading…" quoted in a
// prompt, in history or in a reply never keeps the agent busy.
const DONE = /^✻\s+.*·\s*done\b/i
const SPINNER = /^[·✢✳✶✻✽*] \S.*(?:…|\.\.\.)/
const ECHO = /^(?:>|›|❯)[  ]\S/

export type Status = 'interrupt' | 'hooks' | 'spinner' | 'working'
export function statusLine(line: string): Status | null {
  // Alone on its row, or after a status separator ("(5s · esc to interrupt)", "(3s • esc to interrupt)").
  if (/^\(?esc to interrupt\)?$/i.test(line.trim()) || /[·•]\s*esc to interrupt\b/i.test(line)) return 'interrupt'
  if (/^(?:[·✢✳✶✻✽*] )?running \w+ hooks\b/i.test(line)) return 'hooks'
  if (!DONE.test(line) && SPINNER.test(line)) return 'spinner'
  if (/^(?:[•◦●] )?(?:working|thinking)\b(?=\s*(?:[.…(]|$))/i.test(line)) return 'working'
  return null
}

// The rows a status can be drawn in: after the last prompt echo above the composer (top: its first row, -1 when there is
// none) and the footer below it (footer: the first row after the composer), never the composer's own text.
export function liveRows(lines: string[], top: number, footer = lines.length): string[] {
  const end = top < 0 ? lines.length : top
  let start = 0
  for (let row = end - 1; row >= 0; row--) if (ECHO.test(lines[row])) { start = row + 1; break }
  // The echo's own continuation rows, indented under it.
  while (start > 0 && start < end && /^ {2}\S/.test(lines[start])) start++
  return lines.slice(start, end).concat(top < 0 ? [] : lines.slice(footer))
}

export function liveStatus(lines: string[], top: number, footer?: number, kinds: readonly Status[] = ['interrupt', 'hooks', 'spinner', 'working']): Status | null {
  for (const line of liveRows(lines, top, footer)) {
    const status = statusLine(line)
    if (status && kinds.includes(status)) return status
  }
  return null
}
