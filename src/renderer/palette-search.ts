// The command palette's search (prototype §9): without accents or case; a substring first, a subsequence as the fallback.
export type Command = { id: string; group: string; label: string; run(): void }
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export function matches(label: string, query: string) {
  const text = fold(label), wanted = fold(query.trim())
  if (!wanted || text.includes(wanted)) return true
  let at = 0
  for (const char of text) if (char === wanted[at]) at++
  return at === wanted.length
}
export function rank(commands: readonly Command[], query: string) {
  const wanted = fold(query.trim())
  return commands.filter(command => matches(command.label, query)).sort((a, b) => Number(!fold(a.label).includes(wanted)) - Number(!fold(b.label).includes(wanted)))
}
