// What docx-preview drops from a Word part, rewritten before it parses the part into elements it does draw: content
// controls inside tables, simple fields, moved text and custom XML wrappers, embedded objects, text boxes (alone, in
// shapes other than v:shape, in groups), charts (a marked drawing, which docx-view.ts fills with the chart once the
// page is rendered) and, as text in their place, SmartArt and the charts that are not drawn. Without this their content
// disappears with no notice. Changes the parsed part in place; docx-preview looks only at local names.
import { child, descendants, elementsOf } from './ooxml'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', V = 'urn:schemas-microsoft-com:vml'

const make = (like: Element, ns: string, name: string, children: Node[] = []) => {
  const el = like.ownerDocument.createElementNS(ns, name)
  for (const item of children) el.appendChild(item)
  return el
}
const replace = (el: Element, nodes: Node[]) => { for (const node of nodes) el.parentNode?.insertBefore(node, el); el.parentNode?.removeChild(el) }
const unwrap = (el: Element | undefined) => el && replace(el, elementsOf(el))

// VML lengths in points (1pt, 0.5in, 12px; a bare number is in pixels).
const POINTS: Record<string, number> = { pt: 1, in: 72, cm: 28.35, mm: 2.835, px: 0.75, '': 0.75 }
const length = (value = '') => { const match = /^(-?[\d.]+)(pt|in|cm|mm|px|)$/.exec(value.trim()); return match ? Number(match[1]) * POINTS[match[2]] : 0 }
const styleOf = (el: Element) => new Map((el.getAttribute('style') ?? '').split(';').map(rule => rule.split(':').map(part => part.trim()) as [string, string]))
const pair = (value: string | null, fallback: number) => { const [x, y] = (value ?? '').split(','); return [Number(x) || fallback, Number(y) || fallback] }

// A shape with text becomes a v:shape holding its background and its text box: docx-preview draws both only there.
function textShape(shape: Element) {
  const box = child(shape, 'textbox')
  if (!box) return
  const paint = (name: string, flag: string, fallback: string) => shape.getAttribute(flag)?.startsWith('f') ? null : shape.getAttribute(name)?.split(' ')[0] || fallback
  const fill = paint('fillcolor', 'filled', 'white'), stroke = paint('strokecolor', 'stroked', 'black')
  const back = make(shape, V, shape.localName === 'oval' ? 'oval' : 'rect')
  if (fill) back.setAttribute('fillcolor', fill)
  if (stroke) { const line = make(shape, V, 'stroke'); line.setAttribute('color', stroke); back.appendChild(line) }
  const drawn = make(shape, V, 'shape', [back, box])
  drawn.setAttribute('style', shape.getAttribute('style') ?? '')
  replace(shape, [drawn])
}
// A group's shapes as shapes of their own: each position goes from the group's coordinates to points in the page.
function flatten(group: Element, left: number, top: number, scale: [number, number]): Element[] {
  return elementsOf(group).flatMap(shape => {
    const style = styleOf(shape), at = (name: string) => Number.parseFloat(style.get(name) ?? '') || 0
    const x = left + at('left') * scale[0], y = top + at('top') * scale[1], width = at('width') * scale[0], height = at('height') * scale[1]
    if (shape.localName === 'group') return flattenIn(shape, x, y, width, height)
    if (!['shape', 'rect', 'roundrect', 'oval'].includes(shape.localName)) return []
    shape.setAttribute('style', `position:absolute;margin-left:${x}pt;margin-top:${y}pt;width:${width}pt;height:${height}pt`)
    return [shape]
  })
}
function flattenIn(group: Element, left: number, top: number, width: number, height: number) {
  const [spanX, spanY] = pair(group.getAttribute('coordsize'), 1000), [originX, originY] = pair(group.getAttribute('coordorigin'), 0)
  const scale: [number, number] = [width / spanX, height / spanY]
  return flatten(group, left - originX * scale[0], top - originY * scale[1], scale)
}
function ungroup(group: Element) {
  const style = styleOf(group), width = length(style.get('width')), height = length(style.get('height'))
  const shapes = flattenIn(group, length(style.get('margin-left')), length(style.get('margin-top')), width, height)
  // A group in the line of text keeps its room there.
  if (style.get('position') !== 'absolute') { const room = make(group, V, 'shape'); room.setAttribute('style', `width:${width}pt;height:${height}pt`); shapes.push(room) }
  replace(group, shapes)
}
// A drawing with text boxes and no VML version: each text box in the line of text, at the drawing's size.
function textBoxes(drawing: Element): Element | null {
  const extent = descendants(drawing, 'extent')[0], size = (name: string) => Number(extent?.getAttribute(name) ?? 0) / 12700
  const boxes = descendants(drawing, 'txbxContent')
  return boxes.length ? make(drawing, W, 'pict', boxes.map(content => {
    const shape = make(drawing, V, 'shape', [make(drawing, V, 'textbox', [content])])
    shape.setAttribute('style', `width:${size('cx')}pt;height:${size('cy')}pt`)
    return shape
  })) : null
}
function lines(like: Element, text: string[]) {
  return text.flatMap((line, i) => { const t = make(like, W, 't'); t.textContent = line; return i ? [make(like, W, 'br'), t] : [t] })
}

// A chart's drawing keeps its size and place in the line and holds, for docx-preview to parse, a picture whose
// relationship is the mark (a string): the parsed picture is then found by it.
function marked(drawing: Element, mark: string): Element {
  const blip = make(drawing, W, 'blip'), data = descendants(drawing, 'graphicData')[0]
  blip.setAttribute('embed', mark)
  for (const item of elementsOf(data)) data.removeChild(item)
  data.appendChild(make(drawing, W, 'pic', [make(drawing, W, 'blipFill', [blip]), make(drawing, W, 'spPr')]))
  return drawing
}
// graphics: for each chart and diagram drawing of this part, read beforehand, its text (graphicLines) or the mark of a
// chart to draw.
export function rewriteWord(root: Element, graphics: Map<Element, string[] | string>) {
  for (const [drawing, shown] of graphics) {
    // Inside mc:AlternateContent the whole choice gives way to the drawing or the text.
    const choice = drawing.parentNode?.parentNode as Element | null, place = choice?.localName === 'AlternateContent' ? choice : drawing
    if (typeof shown !== 'string') replace(place, lines(drawing, shown))
    else if (marked(drawing, shown) !== place) replace(place, [drawing])
  }
  for (const alternate of descendants(root, 'AlternateContent')) {
    if (child(alternate, 'Fallback') && elementsOf(child(alternate, 'Fallback')!).length) { const choice = child(alternate, 'Choice'); if (choice) alternate.removeChild(choice) }
    else replace(alternate, elementsOf(child(alternate, 'Choice') ?? alternate))
  }
  for (const drawing of descendants(root, 'drawing')) { const boxes = textBoxes(drawing); if (boxes) replace(drawing, [boxes]) }
  for (const sdt of descendants(root, 'sdt')) { const content = child(sdt, 'sdtContent'); replace(sdt, content ? elementsOf(content) : []) }
  for (const name of ['customXml', 'fldSimple', 'dir', 'bdo']) for (const el of descendants(root, name)) unwrap(el)
  for (const [from, to] of [['moveTo', 'ins'], ['moveFrom', 'del'], ['object', 'pict'], ['cr', 'br'], ['ptab', 'tab']]) for (const el of descendants(root, from)) replace(el, [make(el, W, to, elementsOf(el))])
  for (const link of descendants(root, 'hyperlink')) for (const name of ['ins', 'smartTag']) for (const el of descendants(link, name)) unwrap(el)
  // The characters Google Docs marks its own objects with (around a code block, for one), each in a run of its own: no
  // font has them. Only in the runs it writes (all of them with a zeroed w:rsidDel), as icon fonts use the same codes.
  for (const run of descendants(root, 'r')) if (/^0+$/.test(Array.from(run.attributes).find(item => item.localName === 'rsidDel')?.value ?? '')) {
    const texts = elementsOf(run).filter(el => el.localName === 't')
    if (/^[\uec00-\uec0f]+$/.test(texts.map(el => el.textContent ?? '').join(''))) for (const el of texts) run.removeChild(el)
  }
  // Outer groups first: a nested one is flattened with them.
  for (const group of descendants(root, 'group')) if (group.parentNode && (group.parentNode as Element).localName !== 'group') ungroup(group)
  for (const name of ['shape', 'rect', 'roundrect', 'oval']) for (const shape of descendants(root, name)) textShape(shape)
}
