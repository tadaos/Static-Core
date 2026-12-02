import { type FileFormat } from '../../packages/protocol/file'
import { textFragments } from './text'
import { OfficeZip } from './zip'

const contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types'
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
const namespace = (part: string) => [
  'http://schemas.openxmlformats.org/' + part + '/2006/main',
  'http://purl.oclc.org/ooxml/' + part + '/main'
]
const word = namespace('wordprocessingml')
const presentation = namespace('presentationml')
const drawing = namespace('drawingml')
const officeRelationships = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/'
]
const documentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
const presentationType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
const slideType = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
const notesType = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml'
const invalid = () => new Error('file_invalid_document')
const protectedDocument = () => new Error('file_protected_document')
const macro = /vba(?:project|data)|macroenabled/i
const protectionType = /(?:encryptedpackage|encryptioninfo|rightsmanagement|drm)/i
const macroPart = /^vba(?:project|data)[^/]*\.(?:bin|xml)$/i
const protectionPart = /^(?:encryptedpackage|encryptioninfo|rightsmanagement|drm)(?:\.[^.]+)?$/i
const is = (el: Element, ns: string[], name: string) => ns.includes(el.namespaceURI ?? '') && el.localName === name
const first = (el: Element, ns: string[], name: string) => Array.from(el.children).find(child => is(child, ns, name))
const elements = (el: Element, ns: string[], name: string) => Array.from(el.getElementsByTagNameNS('*', name))
  .filter(child => is(child, ns, name))
const attribute = (el: Element, ns: string[], name: string) => {
  for (const uri of ns) if (el.hasAttributeNS(uri, name)) return el.getAttributeNS(uri, name)
  return null
}

async function xml(zip: OfficeZip, path: string, ns: string[], name: string): Promise<Element> {
  const bytes = await zip.xml(path)
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0 ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(utf16, { fatal: true }).decode(bytes)
  if (/<!DOCTYPE/i.test(text)) throw invalid()
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement
  if (!is(root, ns, name) || root.getElementsByTagNameNS('*', 'parsererror').length) throw invalid()
  return root
}

function partPath(target: string, origin = ''): string {
  if (!target || /[\\?#:\p{Cc}]/u.test(target)) throw invalid()
  const base = target.startsWith('/') ? [] : origin.split('/').slice(0, -1)
  for (const part of target.replace(/^\//, '').split('/')) {
    if (part === '..') {
      if (!base.length) throw invalid()
      base.pop()
    } else if (!part || part === '.') throw invalid()
    else base.push(part)
  }
  return base.join('/')
}

type Relation = { id: string; kind: string; target: string; external: boolean }
async function relations(zip: OfficeZip, part = ''): Promise<Relation[]> {
  const segments = part.split('/')
  const path = [...segments.slice(0, -1), '_rels', segments.at(-1) + '.rels'].join('/')
  if (!zip.has(path) && part) return []
  const root = await xml(zip, path, [relationships], 'Relationships')
  const ids = new Set<string>()
  return Array.from(root.children, node => {
    const id = node.getAttribute('Id'), kind = node.getAttribute('Type'), target = node.getAttribute('Target')
    if (!is(node, [relationships], 'Relationship') || !id || !kind || !target || ids.has(id)) throw invalid()
    ids.add(id)
    if (macro.test(kind)) throw new Error('file_active_content')
    if (protectionType.test(kind)) throw protectedDocument()
    return { id, kind, target, external: node.getAttribute('TargetMode') === 'External' }
  })
}

function related(list: Relation[], part: string, kind: string, id?: string): string | undefined {
  const matching = list.filter(rel => (id === undefined || rel.id === id) && officeRelationships.some(prefix => rel.kind === prefix + kind))
  if (!matching.length) return
  if (matching.length !== 1 || matching[0].external) throw invalid()
  return partPath(matching[0].target, part)
}

async function packageTypes(zip: OfficeZip, proposal = false): Promise<(path: string) => string | undefined> {
  for (const name of zip.names()) {
    const leaf = name.split('/').at(-1) ?? ''
    if (macroPart.test(leaf)) throw new Error('file_active_content')
    if (proposal && /(?:^|\/)(?:activeX|embeddings)(?:\/|$)/i.test(name)) throw new Error('file_active_content')
    if (protectionPart.test(leaf)) throw protectedDocument()
  }
  const root = await xml(zip, '[Content_Types].xml', [contentTypes], 'Types')
  const overrides = new Map<string, string>(), defaults = new Map<string, string>()
  for (const node of Array.from(root.children)) {
    const type = node.getAttribute('ContentType')
    if (!type) throw invalid()
    if (macro.test(type)) throw new Error('file_active_content')
    if (proposal && /activex|oleobject|macro|attachedtemplate/i.test(type)) throw new Error('file_active_content')
    if (protectionType.test(type)) throw protectedDocument()
    if (is(node, [contentTypes], 'Override')) {
      const part = node.getAttribute('PartName')
      if (!part?.startsWith('/')) throw invalid()
      const path = partPath(part)
      if (overrides.has(path)) throw invalid()
      overrides.set(path, type)
    } else if (is(node, [contentTypes], 'Default')) {
      const extension = node.getAttribute('Extension')?.toLowerCase()
      if (!extension || defaults.has(extension)) throw invalid()
      defaults.set(extension, type)
    } else throw invalid()
  }
  return path => overrides.get(path) ?? defaults.get(path.split('.').at(-1)?.toLowerCase() ?? '')
}

function* wordBlocks(root: Element, names: string[]): Generator<Element> {
  for (const child of Array.from(root.children)) {
    if (!word.includes(child.namespaceURI ?? '')) continue
    if (names.includes(child.localName)) yield child
    else if (['sdt', 'sdtContent', 'customXml', 'ins', 'moveTo'].includes(child.localName)) yield* wordBlocks(child, names)
  }
}

function wordParagraph(paragraph: Element): string {
  const values: string[] = []
  const walk = paragraph.ownerDocument.createTreeWalker(paragraph, 1, {
    acceptNode: node => {
      const el = node as Element
      if (!word.includes(el.namespaceURI ?? '')) return 3 // skip element, visit children
      if (['del', 'moveFrom', 'p', 'tbl'].includes(el.localName)) return 2 // skip subtree
      return ['t', 'tab', 'br', 'cr', 'noBreakHyphen', 'softHyphen'].includes(el.localName) ? 1 : 3
    }
  })
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const name = (node as Element).localName
    values.push(name === 't' ? node.textContent ?? '' : name === 'tab' ? '\t' : name === 'noBreakHyphen' ? '\u2011' : name === 'softHyphen' ? '\u00ad' : '\n')
  }
  return values.join('')
}

type Block = { anchor: string; text: string }
function* docx(body: Element): Generator<Block> {
  let paragraph = 0, table = 0
  function* cells(tbl: Element): Generator<Block> {
    const number = ++table
    let row = 0
    for (const tr of wordBlocks(tbl, ['tr'])) {
      row++
      let cell = 0
      for (const tc of wordBlocks(tr, ['tc'])) {
        const blocks = Array.from(wordBlocks(tc, ['p', 'tbl']))
        yield { anchor: `table:${number}/row:${row}/cell:${++cell}`, text: blocks.filter(block => is(block, word, 'p')).map(wordParagraph).join('\n') }
        for (const block of blocks) if (is(block, word, 'tbl')) yield* cells(block)
      }
    }
  }
  for (const block of wordBlocks(body, ['p', 'tbl'])) {
    if (is(block, word, 'p')) yield { anchor: 'p:' + ++paragraph, text: wordParagraph(block) }
    else yield* cells(block)
  }
}

function presentationText(root: Element, notes: boolean): string {
  const tree = first(first(root, presentation, 'cSld') ?? root, presentation, 'spTree')
  if (!tree) throw invalid()
  const paragraphs = elements(tree, drawing, 'p')
  return paragraphs.flatMap(paragraph => {
    if (notes) {
      let shape = paragraph.parentElement
      while (shape && !is(shape, presentation, 'sp')) shape = shape.parentElement
      const placeholder = shape && elements(shape, presentation, 'ph')[0]
      if (placeholder && (placeholder.getAttribute('type') ?? 'body') !== 'body') return []
    }
    const text = Array.from(paragraph.children, el => is(el, drawing, 'br') ? '\n'
      : first(el, drawing, 't')?.textContent ?? '').join('')
    return text.trim() ? [text] : []
  }).join('\n')
}

async function* pptx(zip: OfficeZip, root: Element, part: string, typeOf: (path: string) => string | undefined, rels: Relation[]): AsyncGenerator<Block> {
  const list = first(root, presentation, 'sldIdLst')
  if (!list) return
  let number = 0
  const seen = new Set<string>()
  const slideRels = new Map(rels.map(rel => [rel.id, rel]))
  for (const slide of Array.from(list.children)) {
    const id = attribute(slide, officeRelationships.map(uri => uri.slice(0, -1)), 'id')
    if (!is(slide, presentation, 'sldId') || !id) throw invalid()
    const rel = slideRels.get(id)
    const target = rel && related([rel], part, 'slide', id)
    if (!target || typeOf(target) !== slideType || seen.has(target)) throw invalid()
    seen.add(target)
    const text = presentationText(await xml(zip, target, presentation, 'sld'), false)
    const notes = related(await relations(zip, target), target, 'notesSlide')
    if (notes && typeOf(notes) !== notesType) throw invalid()
    const noteText = notes ? presentationText(await xml(zip, notes, presentation, 'notes'), true) : ''
    yield { anchor: 'slide:' + ++number, text: noteText ? [text, 'Notas:\n' + noteText].filter(Boolean).join('\n\n') : text }
  }
}

async function* officeBlocks(zip: OfficeZip, format: Extract<FileFormat, 'docx' | 'pptx'>, proposal: boolean): AsyncGenerator<Block> {
  // PPTX keeps every existing non-slide byte, including embedded chart data.
  const typeOf = await packageTypes(zip, proposal && format === 'docx')
  const part = related(await relations(zip), '', 'officeDocument')
  if (!part || typeOf(part) !== (format === 'docx' ? documentType : presentationType)) throw invalid()
  const rels = await relations(zip, part)
  if (format === 'docx') {
    const settings = related(rels, part, 'settings') ?? (zip.has('word/settings.xml') ? 'word/settings.xml' : undefined)
    if (settings) {
      const root = await xml(zip, settings, word, 'settings')
      if (elements(root, word, 'writeProtection').length || elements(root, word, 'documentProtection').some(el => {
        const enforcement = attribute(el, word, 'enforcement')
        return enforcement === null || !['0', 'false', 'off'].includes(enforcement)
      })) throw protectedDocument()
    }
    const root = await xml(zip, part, word, 'document')
    if (proposal && (['altChunk', 'object', 'control'].some(name => elements(root, word, name).length) ||
      rels.some(rel => /\/(?:aFChunk|attachedTemplate|oleObject|control)$/i.test(rel.kind)) ||
      /\bDDE(?:AUTO)?\b/i.test(elements(root, word, 'instrText').map(el => el.textContent).join(''))))
      throw new Error('file_active_content')
    const body = first(root, word, 'body')
    if (!body) throw invalid()
    yield* docx(body)
  } else {
    const props = related(rels, part, 'presProps') ?? (zip.has('ppt/presProps.xml') ? 'ppt/presProps.xml' : undefined)
    const root = await xml(zip, part, presentation, 'presentation')
    if (elements(root, presentation, 'modifyVerifier').length ||
        (props && elements(await xml(zip, props, presentation, 'presentationPr'), presentation, 'modifyVerifier').length)) throw protectedDocument()
    yield* pptx(zip, root, part, typeOf, rels)
  }
}

async function textOnlySlides(zip: OfficeZip, base: OfficeZip): Promise<void> {
  const mismatch = () => new Error('file_pptx_text_only')
  const names = [...base.names()]
  if ([...zip.names()].length !== names.length || names.some(name => !zip.has(name))) throw mismatch()
  const main = related(await relations(base), '', 'officeDocument')
  if (!main) throw invalid()
  const root = await xml(base, main, presentation, 'presentation')
  const rels = await relations(base, main)
  const slides = new Set(Array.from(first(root, presentation, 'sldIdLst')?.children ?? [], el => {
    const id = attribute(el, officeRelationships.map(uri => uri.slice(0, -1)), 'id')
    return id && related(rels, main, 'slide', id)
  }))
  async function normalize(archive: OfficeZip, name: string): Promise<Uint8Array<ArrayBuffer>> {
    const slide = await xml(archive, name, presentation, 'sld')
    for (const el of elements(slide, drawing, 't')) {
      if (el.parentElement && is(el.parentElement, drawing, 'r') &&
          el.childNodes.length === 1 && el.firstChild?.nodeType === 3) el.textContent = ' '
    }
    return new TextEncoder().encode(new XMLSerializer().serializeToString(slide))
  }
  for (const name of names) {
    const bytes = (archive: OfficeZip) => slides.has(name) ? normalize(archive, name) : archive.xml(name)
    const a = new Uint8Array(await crypto.subtle.digest('SHA-256', await bytes(base)))
    const b = new Uint8Array(await crypto.subtle.digest('SHA-256', await bytes(zip)))
    if (a.some((byte, i) => byte !== b[i])) throw mismatch()
  }
}

export async function* office(bytes: Uint8Array<ArrayBuffer>, format: 'docx' | 'pptx', proposal = false, baseline?: Uint8Array<ArrayBuffer>) {
  try {
    const zip = new OfficeZip(bytes)
    for await (const { anchor, text } of officeBlocks(zip, format, proposal)) {
      yield* textFragments(text)
      yield { text: '', end: true, anchor }
    }
    await zip.verifyRemaining()
    if (baseline) await textOnlySlides(zip, new OfficeZip(baseline))
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('file_')) throw error
    throw invalid()
  }
}
