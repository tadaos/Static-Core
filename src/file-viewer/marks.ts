// Search marks over rendered HTML (DOCX and PPTX in the viewer): the hits are CSS Custom Highlights over Ranges, so
// the document's DOM is never rewritten (docx-preview's runs, the selection and the text offsets stay as they are).
// Each unit (a paragraph, a slide) is one or more elements; its text is their text content in order.
import { findMatches, type Match } from './search'

export const HIT = 'stcore-hit', CURRENT = 'stcore-current'

// One unit's text and where each of its characters lives (text node and offset), for turning a hit into a Range.
export type UnitText = { text: string; nodes: Text[]; starts: number[] }
// Text in different blocks (table cells, paragraphs, a slide's lines, the texts of a chart) is joined with a line break
// that belongs to no node, so words of neighbouring cells neither run together in the list nor match across the boundary.
const BLOCK = 'p,td,th,li,h1,h2,h3,h4,h5,h6,section,header,footer,article,div,text'
export function unitText(elements: readonly Element[]): UnitText {
  const nodes: Text[] = [], starts: number[] = []
  let text = '', block: Element | null = null
  for (const element of elements) {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (!node.data) continue
      const owner = node.parentElement?.closest(BLOCK) ?? null
      if (text && owner !== block) text += '\n'
      block = owner
      nodes.push(node); starts.push(text.length); text += node.data
    }
  }
  return { text, nodes, starts }
}
// The text node and offset of character `at` (the last node's end for the text's end).
export function locate(unit: UnitText, at: number): [Text, number] | null {
  if (!unit.nodes.length) return null
  let low = 0, high = unit.nodes.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (unit.starts[middle] <= at) low = middle
    else high = middle - 1
  }
  return [unit.nodes[low], Math.min(unit.nodes[low].data.length, at - unit.starts[low])]
}
export function rangeOf(unit: UnitText, start: number, end: number): Range | null {
  const from = locate(unit, start), to = locate(unit, Math.max(start, end - 1))
  if (!from || !to) return null
  const range = new Range()
  range.setStart(from[0], from[1]); range.setEnd(to[0], Math.min(to[0].data.length, to[1] + 1))
  return range
}

// The hits of a query over the units, with the highlights set; current() moves the current mark and returns its Range.
export class Marks {
  private texts: UnitText[] = []
  private ranges: (Range | null)[] = []
  matches: Match[] = []
  constructor(private readonly units: () => readonly (readonly Element[])[]) {}
  search(query: string, limit = 5000): Match[] {
    this.texts = this.units().map(unitText)
    this.matches = findMatches(this.texts.map(unit => unit.text), query, limit)
    this.ranges = this.matches.map(match => rangeOf(this.texts[match.unit], match.start, match.end))
    const all = this.ranges.filter((range): range is Range => !!range)
    if (all.length) CSS.highlights.set(HIT, new Highlight(...all)); else CSS.highlights.delete(HIT)
    CSS.highlights.delete(CURRENT)
    return this.matches
  }
  // The text node where a hit of the last search starts (for labeling it by where it is).
  nodeAt(unit: number, offset: number): Text | null { const at = this.texts[unit] && locate(this.texts[unit], offset); return at ? at[0] : null }
  current(index: number): Range | null {
    const range = this.ranges[index] ?? null
    if (range) CSS.highlights.set(CURRENT, new Highlight(range)); else CSS.highlights.delete(CURRENT)
    return range
  }
}
