// D32: Codex writes its rollout only at the first prompt and rewrites it later, so a session file says little about
// which card owns it. On exit Codex prints "To continue this session, run: codex resume <id>" in its own terminal;
// the id is read from there (as Maestri harvests it from the tail lines). Only what comes after the last line that
// launched codex counts, so an id left on screen by an earlier session is never taken.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export function harvestCodexResume(lines: string[]): string | null {
  const rows = lines.map(line => line.trimEnd())
  const launch = rows.findLastIndex(row => /^PS [^>]*>\s*(?:&\s*)?codex(?:\.cmd|\.exe)?(?:\s|$)/i.test(row))
  // A long id may wrap: the rows after the launch are read as one text too.
  const after = rows.slice(launch + 1), joined = after.join('')
  const match = [...after.join('\n').matchAll(new RegExp(`codex resume (${UUID})`, 'gi'))].at(-1) ?? [...joined.matchAll(new RegExp(`codex resume (${UUID})`, 'gi'))].at(-1)
  return match ? match[1].toLowerCase() : null
}
