// A PPTX in the File card's viewer (F3, E2): every slide drawn from pptx.ts's model, one under the other, with its
// speaker notes below it. Units are slides (slide:N of file_read); a hit in the notes is labeled as such. All
// the text is in the page from the start, so search covers the whole deck; a slide's pictures are read from the
// package only when it comes near the visible area. Nothing of the file runs or is fetched: text is text, pictures
// are blobs of the package in <img>, colors and sizes go through the style API.
import { guard, parseXml, partsOf } from './docx-view'
import { FlowView, type SearchUnit, type Unit } from './flow-view'
import { fitWidth } from './layout'
import { imageUrls } from './images'
import { shaded, veilOf, type FillMode, type Rect } from './geometry'
import { drawChart } from './chart-view'
import { readDeck, type Deck, type Fill, type Gradient, type Paragraph, type Picture, type Shape, type Slide, type Text } from './pptx'
import type { Line } from './theme'
import type { DocumentView, ViewError, ViewReport } from './view'

export async function openPptx(data: ArrayBuffer, root: HTMLElement, report: ViewReport, say: (text: string) => void): Promise<DocumentView> {
  const zip = guard(new Uint8Array(data))
  let deck: Deck
  try { deck = await readDeck(partsOf(zip), parseXml) }
  catch (error) {
    if (error instanceof Error && error.message === 'file_limit_exceeded') throw 'limit_exceeded' as ViewError
    if (error instanceof Error && error.message === 'file_password_required') throw 'password_required' as ViewError
    throw 'invalid_document' as ViewError
  }
  if (deck.cut) say(`A apresentação passa do limite da prévia: ela para no slide ${deck.slides.length} de ${deck.total}, que pode estar incompleto. Abra no PowerPoint para ver tudo.`)
  return new PptxView(root, report, deck, imageUrls(zip))
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const element = document.createElement(tag); element.className = className
  if (text !== undefined) element.textContent = text
  return element
}
// What the drawing leaves out of a slide, said under it.
export function leftOut(slide: Pick<Slide, 'pictures' | 'graphics'>): string {
  const parts = [[slide.pictures, 'imagem não desenhada', 'imagens não desenhadas'], [slide.graphics, 'gráfico ou objeto mostrado como texto', 'gráficos ou objetos mostrados como texto']] as const
  const said = parts.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
  return said.length ? `Neste slide: ${said.join(', ')}.` : ''
}

// Pictures waiting for their slide to come near the visible area.
type Waiting = { image: HTMLImageElement; part: string }[]
function drawPicture(picture: Picture, into: HTMLElement, waiting: Waiting) {
  if (!picture.part) { into.append(make('div', 'shape-label', picture.label)); return }
  const [left, top, right, bottom] = picture.crop, frame = make('div', 'shape-picture'), image = make('img', '')
  const width = 1 / Math.max(0.01, 1 - left - right), height = 1 / Math.max(0.01, 1 - top - bottom)
  Object.assign(image.style, { width: `${width * 100}%`, height: `${height * 100}%`, left: `${-left * width * 100}%`, top: `${-top * height * 100}%` })
  image.alt = ''
  frame.append(image); into.append(frame)
  waiting.push({ image, part: picture.part })
}
const svgOf = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
  return element
}
let ids = 0
// A CSS gradient over the shape's box, for the paths of its outline.
function gradientOf({ angle, stops }: Gradient, mode: FillMode, { width, height }: Shape['box']) {
  const x = Math.sin(angle * Math.PI / 180), y = -Math.cos(angle * Math.PI / 180), half = (Math.abs(width * x) + Math.abs(height * y)) / 2
  const element = svgOf('linearGradient', { id: `stcore-g${++ids}`, gradientUnits: 'userSpaceOnUse', x1: width / 2 - x * half, y1: height / 2 - y * half, x2: width / 2 + x * half, y2: height / 2 + y * half })
  element.append(...stops.map(({ at, color }) => { const stop = svgOf('stop', { offset: `${at}%` }); stop.style.stopColor = shaded(color, mode); return stop }))
  return element
}
// The fill and the outline, behind the shape's text.
function drawBack(shape: Shape, into: HTMLElement, waiting: Waiting) {
  const { fill, line, outline, picture, box } = shape
  if (!fill && !line && !picture) return
  const drawn = picture ?? (fill && 'picture' in fill ? fill.picture : undefined), back = make('div', 'shape-back')
  if (outline === 'rect') {
    if (fill && 'css' in fill) back.style.background = fill.css
    if (drawn) drawPicture(drawn, back, waiting)
    if (line) back.style.border = border(line)
    into.append(back)
    return
  }
  // One SVG with the outline's paths in order; a picture is HTML behind it, clipped to the paths that take the fill.
  const svg = svgOf('svg'), defs = svgOf('defs'), filled = outline.paths.filter(path => path.fill !== 'none')
  svg.classList.add('shape-line')
  if (drawn && (picture || filled.length)) {
    drawPicture(drawn, back, waiting)
    if (filled.length) {
      const clip = svgOf('clipPath', { id: `stcore-c${++ids}` })
      clip.append(...filled.map(({ d }) => svgOf('path', { d, 'clip-rule': 'evenodd' })))
      defs.append(clip)
      back.style.clipPath = `url("#${clip.id}")`
    }
    into.append(back)
  }
  const gradients = new Map<FillMode, string>()
  const paint = (mode: FillMode): string => {
    if (mode === 'none') return ''
    if (drawn) { const veil = veilOf(mode); return veil ? `rgb(${veil[0]} ${veil[0]} ${veil[0]} / ${veil[1]})` : '' }
    if (!fill || !('css' in fill)) return ''
    if (!fill.gradient) return shaded(fill.css, mode)
    if (!gradients.has(mode)) { const gradient = gradientOf(fill.gradient, mode, box); defs.append(gradient); gradients.set(mode, `url("#${gradient.id}")`) }
    return gradients.get(mode)!
  }
  const add = (d: string, color: string, stroked?: Line, dash = stroked?.dash) => {
    if (!color && !stroked) return
    const path = svgOf('path', { d, 'fill-rule': 'evenodd' })
    if (color) path.style.fill = color
    if (stroked) Object.assign(path.style, { stroke: stroked.color, strokeWidth: `${stroked.width}px`, strokeDasharray: dash ? `${stroked.width * 4} ${stroked.width * 3}` : '' })
    svg.append(path)
  }
  for (const path of outline.paths) {
    const stroked = path.stroke ? line : undefined
    if (path.line === undefined) add(path.d, paint(path.fill), stroked)
    else { add(path.d, paint(path.fill)); add(path.line, '', stroked) }
    if (stroked && path.heads) add(path.heads, stroked.color)
    if (stroked && path.arrows) add(path.arrows, '', stroked, false)
  }
  if (defs.childNodes.length) svg.prepend(defs)
  if (svg.childNodes.length) into.append(svg)
}
const border = (line: Line) => `${line.width}px ${line.dash ? 'dashed' : 'solid'} ${line.color}`
function drawParagraph(paragraph: Paragraph): HTMLElement {
  const element = make('p', '')
  Object.assign(element.style, { textAlign: paragraph.align, paddingLeft: `${paragraph.left}px`, textIndent: `${paragraph.indent}px`, marginTop: `${paragraph.before}px`, marginBottom: `${paragraph.after}px`, lineHeight: paragraph.line, fontSize: `${paragraph.runs[0].size}px` })
  if (paragraph.bullet) {
    const bullet = make('span', 'bullet', paragraph.bullet.text)
    Object.assign(bullet.style, { color: paragraph.bullet.color ?? paragraph.runs[0].color, minWidth: `${Math.max(0, -paragraph.indent)}px` })
    if (paragraph.bullet.font) bullet.style.fontFamily = JSON.stringify(paragraph.bullet.font)
    element.append(bullet)
  }
  for (const run of paragraph.runs) {
    const span = make('span', '', run.text)
    Object.assign(span.style, { fontSize: `${run.shift ? run.size * 0.65 : run.size}px`, color: run.color, fontWeight: run.bold ? '700' : '400', fontStyle: run.italic ? 'italic' : '', textDecoration: [run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' '), verticalAlign: run.shift > 0 ? 'super' : run.shift < 0 ? 'sub' : '' })
    if (run.font) span.style.fontFamily = `${JSON.stringify(run.font)}, Calibri, "Segoe UI", sans-serif`
    element.append(span)
  }
  // An empty paragraph keeps its line.
  if (!paragraph.runs.some(run => run.text)) element.append(document.createElement('br'))
  return element
}
function drawText(text: Text, { width, height }: Shape['box'], place?: Rect): HTMLElement {
  const body = make('div', `shape-text${text.nowrap ? ' nowrap' : ''}`)
  if (place) body.style.inset = `${place.top}px ${width - place.right}px ${height - place.bottom}px ${place.left}px`
  body.style.padding = text.insets.map(inset => `${inset}px`).join(' ')
  body.style.justifyContent = text.anchor
  if (text.vertical) { body.style.writingMode = 'vertical-rl'; if (text.vertical === 'vert270') body.style.rotate = '180deg' }
  body.append(...text.paragraphs.map(drawParagraph))
  return body
}
function drawTable(table: NonNullable<Shape['table']>, waiting: Waiting): HTMLElement {
  const element = make('table', 'shape-table'), columns = document.createElement('colgroup')
  for (const width of table.columns) { const column = document.createElement('col'); column.style.width = `${width}px`; columns.append(column) }
  element.append(columns)
  for (const row of table.rows) {
    const line = element.insertRow(); line.style.height = `${row.height}px`
    for (const cell of row.cells) {
      const box = line.insertCell()
      box.colSpan = cell.columns; box.rowSpan = cell.rows
      box.style.padding = cell.text.insets.map(inset => `${inset}px`).join(' '); box.style.verticalAlign = cell.text.anchor
      ;[box.style.borderTop, box.style.borderRight, box.style.borderBottom, box.style.borderLeft] = cell.lines.map(side => side ? border(side) : '')
      if (cell.fill && 'css' in cell.fill) box.style.background = cell.fill.css
      else if (cell.fill) drawPicture(cell.fill.picture, box, waiting)
      box.append(...cell.text.paragraphs.map(drawParagraph))
    }
  }
  return element
}
function drawShapes(shapes: Shape[], into: HTMLElement, waiting: Waiting) {
  for (const shape of shapes) {
    const element = make('div', 'shape'), { box } = shape
    Object.assign(element.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, rotate: box.rotate ? `${box.rotate}deg` : '' })
    // A flip mirrors the drawing, not the text.
    const drawing = shape.children ? element : make('div', 'shape-drawing')
    if (box.flipX || box.flipY) drawing.style.scale = `${box.flipX ? -1 : 1} ${box.flipY ? -1 : 1}`
    if (shape.children) drawShapes(shape.children, element, waiting)
    else { drawBack(shape, drawing, waiting); if (drawing.childNodes.length) element.append(drawing) }
    if (shape.table) element.append(drawTable(shape.table, waiting))
    if (shape.chart) element.append(drawChart(shape.chart, box.width, box.height))
    if (shape.text) element.append(drawText(shape.text, box, shape.textBox))
    if (shape.label) { const label = make('div', 'shape-label'); label.append(...shape.label.map(line => make('p', '', line))); element.append(label) }
    into.append(element)
  }
}
function drawBackground(fill: Fill, into: HTMLElement, waiting: Waiting) {
  if ('css' in fill) into.style.background = fill.css
  else if (fill.picture.part) drawPicture(fill.picture, into, waiting)
}

class PptxView extends FlowView {
  constructor(root: HTMLElement, report: ViewReport, private readonly deck: Deck, url: (part: string) => Promise<string>) {
    super(root, 'pptx-sheet', report)
    const units: Unit[] = [], search: SearchUnit[] = [], pictures = new Map<Element, Waiting>()
    const near = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) if (isIntersecting) {
        near.unobserve(target)
        for (const { image, part } of pictures.get(target) ?? []) url(part).then(src => { image.src = src }, () => { image.alt = 'Imagem não lida' })
      }
    }, { root: this.scroller, rootMargin: '100% 0px' })
    if (!deck.slides.length) this.sheet.append(make('p', 'slide-empty', 'A apresentação não tem slides.'))
    for (const slide of deck.slides) {
      const article = make('article', `slide${slide.hidden ? ' hidden-slide' : ''}`), waiting: Waiting = []
      article.dataset.unit = String(slide.number)
      article.style.width = `${deck.width}px`
      const head = make('header', 'slide-head')
      head.append(make('span', 'slide-no', `Slide ${slide.number}`), make('span', 'slide-title', slide.title ?? 'Sem título'))
      if (slide.hidden) head.append(make('span', 'slide-flag', 'oculto'))
      const paper = make('div', 'slide-paper'), decoration = make('div', 'slide-layer'), body = make('div', 'slide-layer')
      paper.style.height = `${deck.height}px`
      drawBackground(slide.background, paper, waiting)
      drawShapes(slide.decoration, decoration, waiting)
      drawShapes(slide.shapes, body, waiting)
      paper.append(decoration, body)
      article.append(head, paper)
      const missing = leftOut(slide)
      if (missing) article.append(make('p', 'slide-missing', missing))
      // What the master repeats on every slide is drawn but not searched.
      const elements: HTMLElement[] = [body]
      if (slide.notes.length) {
        const notes = make('section', 'slide-notes')
        notes.append(make('h3', 'notes-title', 'Notas'))
        for (const text of slide.notes) notes.append(make('p', 'notes-text', text))
        article.append(notes)
        elements.push(notes)
      }
      this.sheet.append(article)
      units.push({ number: slide.number, elements: [article] })
      search.push({ page: slide.number, elements, label: at => at?.parentElement?.closest('.slide-notes') ? `Slide ${slide.number} · notas` : undefined })
      if (waiting.length) { pictures.set(article, waiting); near.observe(article) }
    }
    this.units = units
    this.searchUnits = search
    this.started()
  }
  protected fitScale() { return Math.floor(fitWidth([this.deck], this.scroller.clientWidth) * 1000) / 1000 }
}
