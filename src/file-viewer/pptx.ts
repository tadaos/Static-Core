// A PPTX read as text (plano-arquivos, decisão 3: v1 shows the text and notes of each slide, no slide drawing). The
// order is the presentation's (p:sldIdLst through its relationships, hidden slides included and flagged), as the
// extractor numbers slide:N. Each slide gives its title (title placeholder; else a shape named Título/Title), its
// paragraphs and table rows in the slide's shape order, its notes (body placeholder and free shapes of the notes
// page) and how many pictures, charts and diagrams it has that the text view does not show.
// Pure over a DOM parser and a part reader, so it is tested in node with xmldom.

export type SlideBlock = { level: number; text: string }
export type Slide = { number: number; hidden: boolean; title: string | null; blocks: SlideBlock[]; notes: string[]; pictures: number; charts: number; diagrams: number }
export type Parts = { has(name: string): boolean; text(name: string): Promise<string> }
export type ParseXml = (text: string) => Document

const P = ['http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main']
const A = ['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main']
const R = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships']
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const kind = (type: string, name: string) => type.endsWith('/' + name)

const elementsOf = (node: Node): Element[] => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1)
const is = (el: Element, ns: string[], name: string) => el.localName === name && ns.includes(el.namespaceURI ?? '')
const child = (el: Element | undefined, ns: string[], name: string) => el && elementsOf(el).find(item => is(item, ns, name))
const attr = (el: Element, ns: string[], name: string) => { for (const uri of ns) { const value = el.getAttributeNS(uri, name); if (value) return value } return null }

// A part path from a relationship target, relative to the part that holds the relationship (or absolute).
export function resolvePart(target: string, from: string): string | null {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const piece of target.replace(/^\//, '').split('/')) {
    if (piece === '..') { if (!parts.length) return null; parts.pop() }
    else if (piece && piece !== '.') parts.push(piece)
  }
  return parts.join('/') || null
}
const relsPath = (part: string) => { const pieces = part.split('/'); return [...pieces.slice(0, -1), '_rels', pieces.at(-1) + '.rels'].filter(Boolean).join('/') }

type Rel = { id: string; type: string; target: string; external: boolean }
async function rels(parts: Parts, parse: ParseXml, part: string): Promise<Rel[]> {
  const path = relsPath(part)
  if (!parts.has(path)) return []
  const root = parse(await parts.text(path)).documentElement
  return elementsOf(root).filter(el => el.localName === 'Relationship' && (el.namespaceURI ?? REL) === REL).map(el => ({
    id: el.getAttribute('Id') ?? '', type: el.getAttribute('Type') ?? '', target: el.getAttribute('Target') ?? '', external: el.getAttribute('TargetMode') === 'External'
  }))
}
const target = (list: Rel[], from: string, test: (rel: Rel) => boolean) => {
  const rel = list.find(item => !item.external && test(item))
  return rel ? resolvePart(rel.target, from) : null
}

// A paragraph's text: runs and fields, line breaks as \n (as the extractor reads it).
export function paragraphText(paragraph: Element): string {
  return elementsOf(paragraph).map(el => is(el, A, 'br') ? '\n' : (is(el, A, 'r') || is(el, A, 'fld')) ? child(el, A, 't')?.textContent ?? '' : '').join('')
}
function bodyParagraphs(body: Element | undefined): SlideBlock[] {
  if (!body) return []
  return elementsOf(body).filter(el => is(el, A, 'p')).map(p => ({ level: Number(child(p, A, 'pPr')?.getAttribute('lvl') ?? 0) || 0, text: paragraphText(p) })).filter(block => block.text.trim())
}
const placeholder = (shape: Element) => child(child(child(shape, P, 'nvSpPr'), P, 'nvPr'), P, 'ph')
const shapeName = (shape: Element) => child(child(shape, P, 'nvSpPr'), P, 'cNvPr')?.getAttribute('name') ?? ''

type Found = { title: string | null; blocks: SlideBlock[]; pictures: number; charts: number; diagrams: number }
// The shapes of a tree in order, groups opened.
function walk(tree: Element, found: Found, notes: boolean) {
  for (const el of elementsOf(tree)) {
    if (is(el, P, 'grpSp')) walk(el, found, notes)
    else if (is(el, P, 'sp')) {
      const ph = placeholder(el), type = ph?.getAttribute('type') ?? (ph ? 'body' : null)
      if (notes ? type !== null && type !== 'body' : type === 'sldNum') continue
      const blocks = bodyParagraphs(child(el, P, 'txBody'))
      if (!notes && found.title === null && blocks.length && (type === 'title' || type === 'ctrTitle' || /^(t[ií]tulo|title)\b/i.test(shapeName(el)))) {
        found.title = blocks.map(block => block.text).join(' ').replace(/\s+/g, ' ').trim()
        continue
      }
      found.blocks.push(...blocks)
    } else if (is(el, P, 'pic')) found.pictures++
    else if (is(el, P, 'graphicFrame')) {
      const data = child(child(el, A, 'graphic'), A, 'graphicData')
      const uri = data?.getAttribute('uri') ?? ''
      const table = data && child(data, A, 'tbl')
      if (table) for (const row of elementsOf(table).filter(item => is(item, A, 'tr'))) {
        const cells = elementsOf(row).filter(item => is(item, A, 'tc')).map(cell => bodyParagraphs(child(cell, A, 'txBody')).map(block => block.text).join(' '))
        if (cells.some(cell => cell.trim())) found.blocks.push({ level: 0, text: cells.join(' | ') })
      }
      else if (/\/chart$/.test(uri)) found.charts++
      else if (/\/diagram$/.test(uri)) found.diagrams++
      else found.pictures++
    }
  }
}
const spTree = (root: Element) => child(child(root, P, 'cSld'), P, 'spTree')

export async function readSlides(parts: Parts, parse: ParseXml, limit = 2000): Promise<Slide[]> {
  const presentation = target(await rels(parts, parse, ''), '', rel => kind(rel.type, 'officeDocument'))
  if (!presentation || !parts.has(presentation)) throw new Error('invalid_document')
  const root = parse(await parts.text(presentation)).documentElement
  if (!is(root, P, 'presentation')) throw new Error('invalid_document')
  const list = await rels(parts, parse, presentation)
  const ids = elementsOf(child(root, P, 'sldIdLst') ?? root).filter(el => is(el, P, 'sldId')).slice(0, limit)
  const slides: Slide[] = []
  for (const [index, entry] of ids.entries()) {
    const id = attr(entry, R, 'id')
    const path = id ? target(list, presentation, rel => rel.id === id) : null
    if (!path || !parts.has(path)) throw new Error('invalid_document')
    const slide = parse(await parts.text(path)).documentElement
    const found: Found = { title: null, blocks: [], pictures: 0, charts: 0, diagrams: 0 }
    const tree = spTree(slide)
    if (tree) walk(tree, found, false)
    const notesPath = target(await rels(parts, parse, path), path, rel => kind(rel.type, 'notesSlide'))
    const notes: Found = { title: null, blocks: [], pictures: 0, charts: 0, diagrams: 0 }
    if (notesPath && parts.has(notesPath)) { const notesTree = spTree(parse(await parts.text(notesPath)).documentElement); if (notesTree) walk(notesTree, notes, true) }
    slides.push({ number: index + 1, hidden: slide.getAttribute('show') === '0', ...found, notes: notes.blocks.map(block => block.text) })
  }
  return slides
}
