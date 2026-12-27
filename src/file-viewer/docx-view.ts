// A DOCX in the File card's viewer (F3): docx-preview draws an approximate layout of the bytes main served, inside this
// page's isolated guest. The ZIP is checked first by the extractor's own reader (sizes, member count, encryption), so
// a bomb or an encrypted package never reaches the parser. Tracked changes are visible; alt chunks (embedded HTML)
// and comments are not drawn; links are inert, their destination in the tooltip; images linked from outside the file
// are not fetched (main and the CSP deny the network anyway). What docx-preview would drop silently is rewritten first
// (docx-xml.ts), charts are drawn by chart-view.ts in the box it leaves for them, and the page says what is still left out.
// Units are the body's paragraphs in the extractor's order (p:N of file_read); a table is searched as part of
// the flow and described as "Tabela N" (table:N in the CLI). Headers and footers are drawn but not units nor searched.
import { parseAsync, renderDocument, type Options } from 'docx-preview'
import { OfficeZip } from '../file-extractor/zip'
import { chartOf, type Chart } from './chart'
import { drawChart } from './chart-view'
import { rewriteWord } from './docx-xml'
import { fitWidth } from './layout'
import { FlowView, type SearchUnit, type Unit } from './flow-view'
import { descendants, graphicLines, imageType, readRels, type Parts } from './ooxml'
import { number, px, readTheme } from './theme'
import type { DocumentView, ViewError, ViewReport } from './view'

const OPTIONS: Partial<Options> = {
  className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true, renderChanges: true,
  renderComments: false, renderAltChunks: false, renderHeaders: true, renderFooters: true, renderFootnotes: true,
  renderEndnotes: true, useBase64URL: false, experimental: false, debug: false
}
const IMAGE_REL = /\/relationships\/image$/

// The package as the extractor reads it, or the viewer error that stops before the parser.
export function guard(bytes: Uint8Array<ArrayBuffer>): OfficeZip {
  try { return new OfficeZip(bytes) }
  catch (error) { throw zipError(error) }
}
export function zipError(error: unknown): ViewError {
  const code = error instanceof Error ? error.message : ''
  if (code === 'file_password_required') return 'password_required'
  if (code === 'file_limit_exceeded') return 'limit_exceeded'
  return 'invalid_document'
}
// Images whose relationship points outside the package (TargetMode="External"), in every part's relationships.
export async function externalImages(zip: OfficeZip): Promise<number> {
  let count = 0
  for (const name of [...zip.names()].filter(name => /(^|\/)_rels\/[^/]+\.rels$/.test(name))) {
    const text = new TextDecoder().decode(await zip.xml(name))
    const root = new DOMParser().parseFromString(text, 'application/xml').documentElement
    for (const rel of Array.from(root.children)) if (rel.getAttribute('TargetMode') === 'External' && IMAGE_REL.test(rel.getAttribute('Type') ?? '')) count++
  }
  return count
}

// The package's parts as text, for the readers shared by the formats (ooxml.ts).
export const partsOf = (zip: OfficeZip): Parts => ({ has: name => zip.has(name), text: async name => new TextDecoder().decode(await zip.xml(name)) })
export const parseXml = (text: string) => new DOMParser().parseFromString(text, 'application/xml')

// docx-preview's document: its parts parse themselves again from a rewritten root (0.4.1 has no hook before parsing).
type WordPart = { path: string; parseXml(root: Element): void }
type WordFile = { parts: WordPart[]; documentPart?: { body?: { children?: Parsed[] } } }
// A chart to draw, at the size of its drawing.
type Placed = { chart: Chart; width: number; height: number }
const MARK = 'stcore-chart-'
// Rewrites the parts with text; `missing` is what the preview still leaves out, in words, and `charts` what drawCharts
// puts in the rendered page, by the number in its mark.
async function complete(doc: WordFile, zip: OfficeZip): Promise<{ missing: string[]; charts: Placed[] }> {
  const parts = partsOf(zip), charts: Placed[] = [], main = doc.parts.find(part => /(^|\/)document\d*\.xml$/.test(part.path))?.path
  const theme = await readTheme(parts, parseXml, main ?? 'word/document.xml')
  let graphics = 0, html = 0
  for (const part of doc.parts.filter(part => /(^|\/)(document|header|footer|footnotes|endnotes)\d*\.xml$/.test(part.path))) {
    const root = parseXml(await parts.text(part.path)).documentElement, rels = await readRels(parts, parseXml, part.path)
    const shown = new Map<Element, string[] | string>()
    for (const drawing of descendants(root, 'drawing')) {
      const chart = await chartOf(parts, parseXml, rels, part.path, drawing, theme), extent = descendants(drawing, 'extent')[0]
      if (chart) { shown.set(drawing, MARK + charts.length); charts.push({ chart, width: px(number(extent, 'cx', 5486400)), height: px(number(extent, 'cy', 3200400)) }); continue }
      const lines = await graphicLines(parts, parseXml, rels, part.path, drawing)
      if (lines) { shown.set(drawing, lines); graphics++ }
    }
    html += descendants(root, 'altChunk').length
    rewriteWord(root, shown)
    part.parseXml(root)
    if (charts.length) markCharts(part, charts.length)
  }
  const names = [...zip.names()], comments = names.find(name => /(^|\/)comments\.xml$/.test(name))
  const said = [
    [names.filter(name => /\/media\/[^/]+$/.test(name) && !imageType(name)).length, 'imagem em formato que a prévia não desenha (EMF, WMF, TIFF)', 'imagens em formato que a prévia não desenha (EMF, WMF, TIFF)'],
    [graphics, 'gráfico ou diagrama (mostrado como texto)', 'gráficos ou diagramas (mostrados como texto)'],
    [comments ? descendants(parseXml(await parts.text(comments)).documentElement, 'comment').length : 0, 'comentário do Word', 'comentários do Word'],
    [html, 'trecho HTML incorporado', 'trechos HTML incorporados']
  ] as const
  return { missing: said.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`), charts }
}
// The parsed picture of each mark becomes an empty box with the mark as its class (docx-preview would look for its file).
function markCharts(part: WordPart, count: number) {
  const { body, rootElement, notes } = part as { body?: Parsed; rootElement?: Parsed; notes?: Parsed[] }
  const left = [body, rootElement, ...(notes ?? [])]
  for (let node = left.pop(); node || left.length; node = left.pop()) {
    if (!node) continue
    const number = node.type === 'image' && node.src?.startsWith(MARK) ? Number(node.src.slice(MARK.length)) : -1
    if (Number.isInteger(number) && number >= 0 && number < count) Object.assign(node, { type: 'drawing', className: MARK + number, cssStyle: {}, children: [] })
    else for (const child of node.children ?? []) left.push(child)
  }
}
// The charts in the rendered page. A header's comes once for each page: their weight is bounded together.
const CHARTS_WEIGHT = 300_000
function drawCharts(nodes: Node[], charts: Placed[]) {
  let left = CHARTS_WEIGHT
  for (const node of charts.length ? nodes : []) if (node instanceof Element) for (const box of Array.from(node.querySelectorAll<HTMLElement>(`[class*="${MARK}"]`))) {
    const placed = charts[Number(new RegExp(`${MARK}(\\d+)`).exec(box.className)?.[1])]
    if (!placed) continue
    left -= placed.chart.weight
    box.replaceChildren(left > 0 ? drawChart(placed.chart, placed.width, placed.height) : 'Gráfico não desenhado: limite da prévia')
  }
}

type Parsed = { type: string; children?: Parsed[]; className?: string; src?: string }
// Tags the body's paragraphs and tables in the extractor's order (sdt contents are already flattened by the parser);
// a paragraph split by a page break keeps its tag in both halves (the parser copies it).
export function tagBlocks(children: Parsed[]): { paragraphs: number; tables: number } {
  let paragraphs = 0, tables = 0
  for (const block of children) {
    if (block.type === 'paragraph') block.className = [block.className, `stcore-p-${++paragraphs}`].filter(Boolean).join(' ')
    else if (block.type === 'table') {
      // The extractor numbers tables depth first: the tables nested in this one come right after it.
      block.className = [block.className, `stcore-t-${++tables}`].filter(Boolean).join(' ')
      tables += nestedTables(block)
    }
  }
  return { paragraphs, tables }
}
const nestedTables = (node: Parsed): number => (node.children ?? []).reduce((sum, child) => sum + (child.type === 'table' ? 1 : 0) + nestedTables(child), 0)

export async function openDocx(data: ArrayBuffer, root: HTMLElement, report: ViewReport, say: (text: string) => void): Promise<DocumentView> {
  const bytes = new Uint8Array(data)
  const zip = guard(bytes)
  let blocked = 0
  try { blocked = await externalImages(zip) } catch { throw 'invalid_document' as ViewError }
  let nodes: Node[], counts: { paragraphs: number; tables: number }, missing: string[]
  try {
    const doc: WordFile = await parseAsync(bytes, OPTIONS)
    const said = await complete(doc, zip)
    missing = said.missing
    counts = tagBlocks(doc.documentPart?.body?.children ?? [])
    nodes = await renderDocument(doc, OPTIONS)
    drawCharts(nodes, said.charts)
  } catch { throw 'invalid_document' as ViewError }
  const view = new DocxView(root, report, nodes, counts)
  // docx-preview hyphenates every document; Word only does when the settings ask for it.
  let hyphenated = false
  try { hyphenated = zip.has('word/settings.xml') && /<w:autoHyphenation(?![^>]*w:val="(0|false|off)")[^>]*>/.test(new TextDecoder().decode(await zip.xml('word/settings.xml'))) } catch { /* as Word without the part: no hyphenation */ }
  if (!hyphenated) view.sheet.classList.add('no-hyphens')
  const notes = missing.length ? [`Fora desta prévia: ${missing.join(', ')}.`] : []
  if (blocked) notes.unshift(`${blocked === 1 ? '1 imagem vinculada' : `${blocked} imagens vinculadas`} de fora do arquivo não ${blocked === 1 ? 'foi carregada' : 'foram carregadas'}.`)
  if (notes.length) say(notes.join(' '))
  return view
}

class DocxView extends FlowView {
  private natural = 0
  constructor(root: HTMLElement, report: ViewReport, nodes: Node[], counts: { paragraphs: number; tables: number }) {
    super(root, 'docx-sheet', report)
    for (const node of nodes) this.sheet.append(node)
    inertLinks(this.sheet)
    for (const image of Array.from(this.sheet.querySelectorAll('img'))) {
      const mark = () => { image.alt = 'Imagem não desenhada na prévia'; image.classList.add('undrawn') }
      if (image.complete && !image.naturalWidth) mark(); else image.addEventListener('error', mark)
    }
    const article = (number: number, kind: 'p' | 't') => Array.from(this.sheet.querySelectorAll<HTMLElement>(`section.docx > article .stcore-${kind}-${number}`))
    const units: Unit[] = []
    for (let number = 1; number <= counts.paragraphs; number++) {
      const elements = article(number, 'p')
      if (!elements.length) continue
      for (const element of elements) element.dataset.unit = String(number)
      units.push({ number, elements })
    }
    // Search walks the body in document order: paragraphs and tables as they come in the article.
    const search: SearchUnit[] = []
    let last = 0
    for (const element of Array.from(this.sheet.querySelectorAll<HTMLElement>('section.docx > article [class*="stcore-"]'))) {
      const name = Array.from(element.classList).find(token => /^stcore-[pt]-\d+$/.test(token))
      if (!name) continue
      const number = Number(name.slice(9))
      if (name[7] === 'p') {
        if (search.at(-1)?.page === number && !search.at(-1)?.label) { search.at(-1)!.elements.push(element); continue }
        last = number
        search.push({ page: number, elements: [element] })
      } else search.push({ page: Math.max(1, last), elements: [element], label: () => `Tabela ${number}` })
      // (A hit in a table is listed as "Tabela N", table:N in the CLI; goTo with its match index goes to the hit.)
    }
    this.units = units
    this.searchUnits = search
    this.natural = this.measure()
    this.started()
  }
  // The widest page plus the wrapper's padding, at zoom 1 (measured before any zoom is applied).
  private measure() {
    const pages = Array.from(this.sheet.querySelectorAll<HTMLElement>('section.docx'), page => page.offsetWidth)
    return Math.max(1, ...pages) + 24
  }
  protected fitScale() {
    if (!this.natural) this.natural = this.measure()
    return Math.floor(fitWidth([{ width: this.natural, height: 1 }], this.scroller.clientWidth, 0) * 1000) / 1000
  }
}

// Links in the preview never navigate: the destination shows on hover, the click does nothing (main also denies
// navigation). Internal bookmarks (#…) scroll to their target in the page.
export function inertLinks(root: HTMLElement) {
  for (const link of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const href = link.getAttribute('href') ?? ''
    link.removeAttribute('href')
    link.classList.add('inert-link')
    if (href.startsWith('#')) link.dataset.anchor = href.slice(1)
    else if (href) link.title = `Link (não abre na prévia): ${href.slice(0, 300)}`
  }
  root.addEventListener('click', event => {
    const link = (event.target as Element | null)?.closest?.('a')
    if (!link) return
    event.preventDefault()
    const anchor = link.dataset.anchor
    if (anchor) root.querySelector(`[id="${CSS.escape(anchor)}"], a[name="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'center' })
  }, true)
}
