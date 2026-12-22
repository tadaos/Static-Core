// A DOCX in the File card's viewer (F3): docx-preview draws an approximate layout of the bytes main served, inside this
// page's isolated guest. The ZIP is checked first by the extractor's own reader (sizes, member count, encryption), so
// a bomb or an encrypted package never reaches the parser. Tracked changes are visible; alt chunks (embedded HTML)
// and comments are not drawn; links are inert, their destination in the tooltip; images linked from outside the file
// are not fetched (main and the CSP deny the network anyway). What docx-preview would drop silently is rewritten first
// (docx-xml.ts), and the page says what is still left out.
// Units are the body's paragraphs in the extractor's order (p:N of `stcore file read`); a table is searched as part of
// the flow and described as "Tabela N" (table:N in the CLI). Headers and footers are drawn but not units nor searched.
import { parseAsync, renderDocument, type Options } from 'docx-preview'
import { OfficeZip } from '../file-extractor/zip'
import { rewriteWord } from './docx-xml'
import { fitWidth } from './layout'
import { FlowView, type SearchUnit, type Unit } from './flow-view'
import { descendants, graphicLines, imageType, readRels, type Parts } from './ooxml'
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
// Rewrites the parts with text and returns what the preview still leaves out, in words.
async function complete(doc: WordFile, zip: OfficeZip): Promise<string[]> {
  const parts = partsOf(zip)
  let graphics = 0, html = 0
  for (const part of doc.parts.filter(part => /(^|\/)(document|header|footer|footnotes|endnotes)\d*\.xml$/.test(part.path))) {
    const root = parseXml(await parts.text(part.path)).documentElement, rels = await readRels(parts, parseXml, part.path)
    const drawn = new Map<Element, string[]>()
    for (const drawing of descendants(root, 'drawing')) { const lines = await graphicLines(parts, parseXml, rels, part.path, drawing); if (lines) drawn.set(drawing, lines) }
    graphics += drawn.size
    html += descendants(root, 'altChunk').length
    rewriteWord(root, drawn)
    part.parseXml(root)
  }
  const names = [...zip.names()], comments = names.find(name => /(^|\/)comments\.xml$/.test(name))
  const said = [
    [names.filter(name => /\/media\/[^/]+$/.test(name) && !imageType(name)).length, 'imagem em formato que a prévia não desenha (EMF, WMF, TIFF)', 'imagens em formato que a prévia não desenha (EMF, WMF, TIFF)'],
    [graphics, 'gráfico ou diagrama (mostrado como texto)', 'gráficos ou diagramas (mostrados como texto)'],
    [comments ? descendants(parseXml(await parts.text(comments)).documentElement, 'comment').length : 0, 'comentário do Word', 'comentários do Word'],
    [html, 'trecho HTML incorporado', 'trechos HTML incorporados']
  ] as const
  return said.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
}

type Parsed = { type: string; children?: Parsed[]; className?: string }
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
    missing = await complete(doc, zip)
    counts = tagBlocks(doc.documentPart?.body?.children ?? [])
    nodes = await renderDocument(doc, OPTIONS)
  } catch { throw 'invalid_document' as ViewError }
  const view = new DocxView(root, report, nodes, counts)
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
