import { type FileFormat } from '../../packages/protocol/file'
import { OfficeObjects } from './objects'
import type { Fragment, SliceClock } from './slice'
import { textFragments } from './text'
import { OfficeZip } from './zip'

const contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types'
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const namespace = (part: string) => [
  'http://schemas.openxmlformats.org/' + part + '/2006/main',
  'http://purl.oclc.org/ooxml/' + part + '/main'
]
const word = namespace('wordprocessingml')
const presentation = namespace('presentationml')
const drawing = namespace('drawingml')
export const officeRelationships = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/'
]
const documentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
const presentationType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
const slideType = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
const notesType = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml'
export const invalid = () => new Error('file_invalid_document')
export const activeContent = () => new Error('file_active_content')
export const protectedDocument = () => new Error('file_protected_document')
const macro = /vba(?:project|data)|macroenabled/i
const protectionType = /(?:encryptedpackage|encryptioninfo|rightsmanagement|drm)/i
const macroPart = /^vba(?:project|data)[^/]*\.(?:bin|xml)$/i
const protectionPart = /^(?:encryptedpackage|encryptioninfo|rightsmanagement|drm)(?:\.[^.]+)?$/i
export const is = (el: Element, ns: string[], name: string) => ns.includes(el.namespaceURI ?? '') && el.localName === name
export const children = (el: Element) => Array.from(el.childNodes).filter((node): node is Element => node.nodeType === 1)
const parent = (el: Element) => el.parentNode?.nodeType === 1 ? el.parentNode as Element : null
export const first = (el: Element, ns: string[], name: string) => children(el).find(child => is(child, ns, name))
export const elements = (el: Element, ns: string[], name: string) => Array.from(el.getElementsByTagNameNS('*', name))
  .filter(child => is(child, ns, name))
export const attribute = (el: Element, ns: string[], name: string) => {
  for (const uri of ns) if (el.hasAttributeNS(uri, name)) return el.getAttributeNS(uri, name)
  return null
}

export function xmlEncoding(bytes: Uint8Array): string {
  return bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0 ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c ? 'utf-16be' : 'utf-8'
}

export function parseXml(bytes: Uint8Array): Element {
  const text = new TextDecoder(xmlEncoding(bytes), { fatal: true }).decode(bytes)
  if (/<!DOCTYPE/i.test(text)) throw invalid()
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement
  if (!root || root.localName === 'parsererror' || root.getElementsByTagNameNS('*', 'parsererror').length) throw invalid()
  return root
}

export async function xml(zip: OfficeZip, path: string, ns: string[], name: string, maxBytes?: number): Promise<Element> {
  const root = parseXml(await zip.xml(path, maxBytes))
  if (!is(root, ns, name)) throw invalid()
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

export type Relation = { id: string; kind: string; target: string; external: boolean }
export function relationsPath(part: string): string {
  const segments = part.split('/')
  return [...segments.slice(0, -1), '_rels', segments.at(-1) + '.rels'].join('/')
}
export async function relations(zip: OfficeZip, part = ''): Promise<Relation[]> {
  const path = relationsPath(part)
  if (!zip.has(path) && part) return []
  const root = await xml(zip, path, [relationships], 'Relationships')
  const ids = new Set<string>()
  return children(root).map(node => {
    const id = node.getAttribute('Id'), kind = node.getAttribute('Type'), target = node.getAttribute('Target')
    if (!is(node, [relationships], 'Relationship') || !id || !kind || !target || ids.has(id)) throw invalid()
    ids.add(id)
    if (macro.test(kind)) throw new Error('file_active_content')
    if (protectionType.test(kind)) throw protectedDocument()
    return { id, kind, target, external: node.getAttribute('TargetMode') === 'External' }
  })
}

export function related(list: Relation[], part: string, kind: string, id?: string): string | undefined {
  const matching = list.filter(rel => (id === undefined || rel.id === id) && officeRelationships.some(prefix => rel.kind === prefix + kind))
  if (!matching.length) return
  if (matching.length !== 1 || matching[0].external) throw invalid()
  return partPath(matching[0].target, part)
}

export async function packageTypes(zip: OfficeZip): Promise<(path: string) => string | undefined> {
  for (const name of zip.names()) {
    const leaf = name.split('/').at(-1) ?? ''
    if (macroPart.test(leaf)) throw new Error('file_active_content')
    if (protectionPart.test(leaf)) throw protectedDocument()
  }
  const root = await xml(zip, '[Content_Types].xml', [contentTypes], 'Types')
  const overrides = new Map<string, string>(), defaults = new Map<string, string>()
  for (const node of children(root)) {
    const type = node.getAttribute('ContentType')
    if (!type) throw invalid()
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
  const typeOf = (path: string) => overrides.get(path) ?? defaults.get(path.split('.').at(-1)?.toLowerCase() ?? '')
  // Exporters can declare defaults for part types they did not write. Check the effective type of each actual part.
  for (const name of zip.names()) {
    if (name.endsWith('/')) continue
    const type = typeOf(name) ?? ''
    if (macro.test(type)) throw activeContent()
    if (protectionType.test(type)) throw protectedDocument()
  }
  return typeOf
}

function* wordBlocks(root: Element, names: string[]): Generator<Element> {
  for (const child of children(root)) {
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

// roots: the elements of `part` whose drawings belong to the block (objects.ts). They never change its text.
type Block = { anchor: string; text: string; roots: Element[]; part: string; rels: Relation[] }
function* docx(body: Element, part: string, rels: Relation[]): Generator<Block> {
  let paragraph = 0, table = 0
  function* cells(tbl: Element): Generator<Block> {
    const number = ++table
    let row = 0
    for (const tr of wordBlocks(tbl, ['tr'])) {
      row++
      let cell = 0
      for (const tc of wordBlocks(tr, ['tc'])) {
        const blocks = Array.from(wordBlocks(tc, ['p', 'tbl'])), roots = blocks.filter(block => is(block, word, 'p'))
        yield { anchor: `table:${number}/row:${row}/cell:${++cell}`, text: roots.map(wordParagraph).join('\n'), roots, part, rels }
        for (const block of blocks) if (is(block, word, 'tbl')) yield* cells(block)
      }
    }
  }
  for (const block of wordBlocks(body, ['p', 'tbl'])) {
    if (is(block, word, 'p')) yield { anchor: 'p:' + ++paragraph, text: wordParagraph(block), roots: [block], part, rels }
    else yield* cells(block)
  }
}

function presentationText(root: Element, notes: boolean): string {
  const tree = first(first(root, presentation, 'cSld') ?? root, presentation, 'spTree')
  if (!tree) throw invalid()
  const paragraphs = elements(tree, drawing, 'p')
  return paragraphs.flatMap(paragraph => {
    if (notes) {
      let shape = parent(paragraph)
      while (shape && !is(shape, presentation, 'sp')) shape = parent(shape)
      const placeholder = shape && elements(shape, presentation, 'ph')[0]
      if (placeholder && (placeholder.getAttribute('type') ?? 'body') !== 'body') return []
    }
    const text = children(paragraph).map(el => is(el, drawing, 'br') ? '\n'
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
  for (const slide of children(list)) {
    const id = attribute(slide, officeRelationships.map(uri => uri.slice(0, -1)), 'id')
    if (!is(slide, presentation, 'sldId') || !id) throw invalid()
    const rel = slideRels.get(id)
    const target = rel && related([rel], part, 'slide', id)
    if (!target || typeOf(target) !== slideType || seen.has(target)) throw invalid()
    seen.add(target)
    const root = await xml(zip, target, presentation, 'sld'), links = await relations(zip, target)
    const text = presentationText(root, false)
    const notes = related(links, target, 'notesSlide')
    if (notes && typeOf(notes) !== notesType) throw invalid()
    const noteText = notes ? presentationText(await xml(zip, notes, presentation, 'notes'), true) : ''
    yield { anchor: 'slide:' + ++number, text: noteText ? [text, 'Notas:\n' + noteText].filter(Boolean).join('\n\n') : text,
      roots: [first(first(root, presentation, 'cSld')!, presentation, 'spTree')!], part: target, rels: links }
  }
}

async function* officeBlocks(zip: OfficeZip, format: Extract<FileFormat, 'docx' | 'pptx'>, typeOf: (path: string) => string | undefined): AsyncGenerator<Block> {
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
    const body = first(root, word, 'body')
    if (!body) throw invalid()
    yield* docx(body, part, rels)
  } else {
    const props = related(rels, part, 'presProps') ?? (zip.has('ppt/presProps.xml') ? 'ppt/presProps.xml' : undefined)
    const root = await xml(zip, part, presentation, 'presentation')
    if (elements(root, presentation, 'modifyVerifier').length ||
        (props && elements(await xml(zip, props, presentation, 'presentationPr'), presentation, 'modifyVerifier').length)) throw protectedDocument()
    yield* pptx(zip, root, part, typeOf, rels)
  }
}

// validationOnly: the check a file passes to be shown reads no objects, so they can never keep it from opening.
export async function* office(bytes: Uint8Array<ArrayBuffer>, format: 'docx' | 'pptx', validationOnly = false, clock?: SliceClock): AsyncGenerator<Fragment> {
  try {
    const zip = new OfficeZip(bytes)
    const typeOf = await packageTypes(zip)
    const reader = validationOnly ? undefined : new OfficeObjects(zip, clock)
    for await (const { anchor, text, roots, part, rels } of officeBlocks(zip, format, typeOf)) {
      yield* textFragments(text)
      const objects = await reader?.of(roots.map(element => ({ element })), part, rels)
      if (objects) for (const fragment of textFragments(JSON.stringify(objects))) yield { ...fragment, objects: true }
      yield { text: '', end: true, anchor }
    }
    await zip.verifyRemaining()
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('file_')) throw error
    throw invalid()
  }
}
