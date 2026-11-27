// Search in the File card's viewer (plano-arquivos §6): the same rule for a PDF's pages and a TXT's lines. Case and
// accents are ignored ("acao" finds "Ação"), and each hit keeps its place in the original text, so the viewer can mark
// it and the list can quote it.

export type Match = { unit: number; start: number; end: number; before: string; hit: string; after: string }

// One original character's folded form: lower case, without combining marks (NFD splits "ã" into "a" + "~").
const foldChar = (char: string) => char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// The folded text and, for each of its code units, the original index it came from (a fold can change the length).
export function fold(text: string): { folded: string; origin: number[] } {
  let folded = ''
  const origin: number[] = []
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index) ?? 0, width = code > 0xffff ? 2 : 1
    const part = foldChar(text.slice(index, index + width))
    for (let unit = 0; unit < part.length; unit++) origin.push(index)
    folded += part
    index += width
  }
  origin.push(text.length)
  return { folded, origin }
}

const CONTEXT = 32
// Every hit of `query` in `texts` (one entry per page or line), in order, up to `limit`. Blank query, no hits.
export function findMatches(texts: readonly string[], query: string, limit = 500): Match[] {
  const needle = fold(query.trim()).folded
  const matches: Match[] = []
  if (!needle) return matches
  for (let unit = 0; unit < texts.length && matches.length < limit; unit++) {
    const text = texts[unit]
    // Plain ASCII (most of a log) folds to its lower case, index for index, without the per-character work.
    const ascii = !/[^\x00-\x7f]/.test(text)
    const { folded, origin } = ascii ? { folded: text.toLowerCase(), origin: null } : fold(text)
    for (let at = folded.indexOf(needle); at !== -1 && matches.length < limit; at = folded.indexOf(needle, at + needle.length)) {
      const start = origin ? origin[at] : at, end = origin ? origin[at + needle.length] ?? text.length : at + needle.length
      matches.push({ unit, start, end, before: quote(text.slice(Math.max(0, start - CONTEXT), start), 'start'), hit: text.slice(start, end), after: quote(text.slice(end, end + CONTEXT), 'end') })
    }
  }
  return matches
}
// The quoted context in one line: whitespace collapsed, cut where it was cut.
function quote(text: string, side: 'start' | 'end') {
  const flat = text.replace(/\s+/g, ' ')
  return side === 'start' ? flat.trimStart() : flat.trimEnd()
}
