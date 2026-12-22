// What floats over an XLSX sheet: its pictures, and its text boxes and charts as text (a chart shows the values the
// file saved for it). Read from the sheet's drawing part when the sheet is shown; SheetJS does not read them.
import { child, descendants, elementsOf, graphicLines, imageType, readRels, relId, relTarget, textLines, undrawable, type ParseXml, type Parts } from './ooxml'

// A corner: a cell and the pixels inside it.
export type Corner = { row: number; column: number; x: number; y: number }
export type SheetObject = { from: Corner; to: Corner | null; width: number; height: number; image?: string; lines?: string[] }

const px = (emu: string | null | undefined) => Math.round((Number(emu) || 0) / 9525)
const corner = (el: Element | undefined): Corner | null => {
  if (!el) return null
  const value = (name: string) => child(el, name)?.textContent ?? '0'
  return { row: Math.max(0, Number(value('row')) || 0), column: Math.max(0, Number(value('col')) || 0), x: px(value('colOff')), y: px(value('rowOff')) }
}
export async function readObjects(parts: Parts, parse: ParseXml, sheet: string): Promise<SheetObject[]> {
  const path = relTarget(await readRels(parts, parse, sheet), sheet, { type: 'drawing' })
  if (!path || !parts.has(path)) return []
  const rels = await readRels(parts, parse, path), objects: SheetObject[] = []
  for (const anchor of elementsOf(parse(await parts.text(path)).documentElement)) {
    const position = child(anchor, 'pos'), extent = child(anchor, 'ext')
    const place = {
      from: corner(child(anchor, 'from')) ?? { row: 0, column: 0, x: px(position?.getAttribute('x')), y: px(position?.getAttribute('y')) },
      to: corner(child(anchor, 'to')), width: px(extent?.getAttribute('cx')), height: px(extent?.getAttribute('cy'))
    }
    const pictures = descendants(anchor, 'pic'), frame = descendants(anchor, 'graphicFrame')[0]
    if (pictures.length === 1 && !child(anchor, 'grpSp')) {
      const image = relTarget(rels, path, { id: relId(child(pictures[0], 'blipFill', 'blip'), 'embed') })
      objects.push({ ...place, ...(image && imageType(image) ? { image } : { lines: [undrawable(image)] }) })
      continue
    }
    const lines = [...(frame && await graphicLines(parts, parse, rels, path, frame) || []), ...textLines(anchor), ...(pictures.length ? [`${pictures.length} ${pictures.length === 1 ? 'imagem' : 'imagens'} em grupo, não desenhadas na prévia`] : [])]
    if (lines.length) objects.push({ ...place, lines })
  }
  return objects
}
