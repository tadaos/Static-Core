// What floats over an XLSX sheet: its pictures, its charts (chart.ts, from the values the file saved for them or, when it
// saved none, from the cells they point to; as text when they are not drawn, or inside a group) and its text boxes as
// text. Read from the sheet's drawing part when the sheet is shown; SheetJS does not read them.
import { chartOf, type Chart, type Resolve } from './chart'
import { readTheme } from './theme'
import { child, descendants, elementsOf, graphicLines, imageType, readRels, relId, relTarget, textLines, undrawable, type ParseXml, type Parts } from './ooxml'

// A corner: a cell and the pixels inside it.
export type Corner = { row: number; column: number; x: number; y: number }
export type SheetObject = { from: Corner; to: Corner | null; width: number; height: number; image?: string; chart?: Chart; lines?: string[]
  // How many charts the lines stand for.
  asText?: number
}
const WORKBOOK = 'xl/workbook.xml'
// More graphics of one group than this are not even said.
const MAX_FRAMES = 100

const px = (emu: string | null | undefined) => Math.round((Number(emu) || 0) / 9525)
const corner = (el: Element | undefined): Corner | null => {
  if (!el) return null
  const value = (name: string) => child(el, name)?.textContent ?? '0'
  return { row: Math.max(0, Number(value('row')) || 0), column: Math.max(0, Number(value('col')) || 0), x: px(value('colOff')), y: px(value('rowOff')) }
}
export async function readObjects(parts: Parts, parse: ParseXml, sheet: string, resolve?: Resolve): Promise<SheetObject[]> {
  const path = relTarget(await readRels(parts, parse, sheet), sheet, { type: 'drawing' })
  if (!path || !parts.has(path)) return []
  const rels = await readRels(parts, parse, path), objects: SheetObject[] = [], theme = await readTheme(parts, parse, WORKBOOK)
  for (const anchor of elementsOf(parse(await parts.text(path)).documentElement)) {
    const position = child(anchor, 'pos'), extent = child(anchor, 'ext')
    const place = {
      from: corner(child(anchor, 'from')) ?? { row: 0, column: 0, x: px(position?.getAttribute('x')), y: px(position?.getAttribute('y')) },
      to: corner(child(anchor, 'to')), width: px(extent?.getAttribute('cx')), height: px(extent?.getAttribute('cy'))
    }
    const pictures = descendants(anchor, 'pic'), frames = descendants(anchor, 'graphicFrame').slice(0, MAX_FRAMES)
    const chart = frames.length === 1 && !child(anchor, 'grpSp') ? await chartOf(parts, parse, rels, path, frames[0], theme, resolve) : null
    if (chart) { objects.push({ ...place, chart }); continue }
    if (pictures.length === 1 && !child(anchor, 'grpSp')) {
      const image = relTarget(rels, path, { id: relId(child(pictures[0], 'blipFill', 'blip'), 'embed') })
      objects.push({ ...place, ...(image && imageType(image) ? { image } : { lines: [undrawable(image)] }) })
      continue
    }
    const said: string[] = []
    for (const frame of frames) said.push(...await graphicLines(parts, parse, rels, path, frame) ?? [])
    const asText = frames.filter(frame => descendants(frame, 'chart').length).length
    const lines = [...said, ...textLines(anchor), ...(pictures.length ? [`${pictures.length} ${pictures.length === 1 ? 'imagem' : 'imagens'} em grupo, não desenhadas na prévia`] : [])]
    if (lines.length) objects.push({ ...place, lines, ...(asText ? { asText } : {}) })
  }
  return objects
}
