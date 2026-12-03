import { type FileFormat } from '../../packages/protocol/file'
import { textFragments } from './text'
import { OfficeZip } from './zip'

export const contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types'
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

type Relation = { id: string; kind: string; target: string; external: boolean }
export async function relations(zip: OfficeZip, part = ''): Promise<Relation[]> {
  const segments = part.split('/')
  const path = [...segments.slice(0, -1), '_rels', segments.at(-1) + '.rels'].join('/')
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
    const text = presentationText(await xml(zip, target, presentation, 'sld'), false)
    const notes = related(await relations(zip, target), target, 'notesSlide')
    if (notes && typeOf(notes) !== notesType) throw invalid()
    const noteText = notes ? presentationText(await xml(zip, notes, presentation, 'notes'), true) : ''
    yield { anchor: 'slide:' + ++number, text: noteText ? [text, 'Notas:\n' + noteText].filter(Boolean).join('\n\n') : text }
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
    yield* docx(body)
  } else {
    const props = related(rels, part, 'presProps') ?? (zip.has('ppt/presProps.xml') ? 'ppt/presProps.xml' : undefined)
    const root = await xml(zip, part, presentation, 'presentation')
    if (elements(root, presentation, 'modifyVerifier').length ||
        (props && elements(await xml(zip, props, presentation, 'presentationPr'), presentation, 'modifyVerifier').length)) throw protectedDocument()
    yield* pptx(zip, root, part, typeOf, rels)
  }
}

export async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

const serialize = (node: Node) => new XMLSerializer().serializeToString(node)

const dangerousElement = new Set(['object', 'altChunk', 'control', 'attachedTemplate', 'subDoc', 'subDocument',
  'frame', 'mailMerge', 'dataSource', 'recipientData'])
const revisionElements = new Set(['ins', 'del', 'moveFrom', 'moveTo'])
const compatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
const xmlns = 'http://www.w3.org/2000/xmlns/'
const xmlSpace = 'http://www.w3.org/XML/1998/namespace'
const word2010 = 'http://schemas.microsoft.com/office/word/2010/wordml'
const safeFields = new Set(['PAGE', 'NUMPAGES', 'DATE', 'TIME', 'REF', 'PAGEREF', 'TOC', 'SEQ', 'STYLEREF', 'SECTION', 'SECTIONPAGES'])
const bookmark = /^[\p{L}_][\p{L}\p{N}_.-]*$/u

function withoutAdditions(candidate: string[], base: string[]): void {
  const counts = new Map<string, number>()
  for (const value of base) counts.set(value, (counts.get(value) ?? 0) + 1)
  for (const value of candidate) {
    const remaining = counts.get(value) ?? 0
    if (!remaining) throw activeContent()
    counts.set(value, remaining - 1)
  }
}

function safeWordField(instruction: string): boolean {
  const match = /^\s*([a-z]+)(?=\s|$)/i.exec(instruction)
  if (!match || instruction.includes('\0')) return false
  const keyword = match[1].toUpperCase()
  if (safeFields.has(keyword)) return true
  if (keyword !== 'HYPERLINK') return false
  const operand = instruction.slice(match[0].length).trim()
  const local = /^\\l\s+(?:"([^"\\]+)"|([^\s"\\]+))$/i.exec(operand)
  if (local) return bookmark.test(local[1] ?? local[2])
  const target = /^(?:"([^"\\]+)"|([^\s"\\]+))$/.exec(operand)
  if (!target) return false
  const address = target[1] ?? target[2]
  if (address.startsWith('#')) return bookmark.test(address.slice(1))
  return /^https?:\/\/[^/\\]/i.test(address) && !/[\\\s\p{Cc}]/u.test(address) && URL.canParse(address)
}

function activationContext(node: Element): string[] {
  const context: string[] = []
  for (let owner = parent(node); owner; owner = parent(owner)) {
    if (word.includes(owner.namespaceURI ?? '') && revisionElements.has(owner.localName)) context.push(owner.localName)
    if (owner.namespaceURI === compatibility && (owner.localName === 'Choice' || owner.localName === 'Fallback'))
      context.push(owner.localName + ':' + (owner.getAttribute('Requires') ?? ''))
  }
  return context
}

const commentMarkers = new Set(['commentRangeStart', 'commentRangeEnd', 'commentReference'])
const commentId = (node: Element) => {
  const id = attribute(node, word, 'id')
  return id && /^\d{1,10}$/.test(id) ? String(Number(id)) : undefined
}

function processingInstructions(node: Node): string[] {
  return Array.from(node.childNodes)
    .filter(child => child.nodeType === 7 && child.nodeName !== 'xml').map(serialize)
}

function wordRestrictions(root: Element, newComments: ReadonlySet<string> = new Set()): string[] {
  const restricted = root.ownerDocument.documentElement === root ? processingInstructions(root.ownerDocument) : []
  const events: string[] = []
  type Field = { current: string; previous: string; all: string; start: number; context: string[]; reading: boolean }
  const fields: Field[] = []
  const finish = (field: Field) => {
    if (!field.reading) return
    field.reading = false
    if (![field.current, field.previous, field.all].every(text => !text.trim() || safeWordField(text)) || !field.all.trim())
      restricted.push(JSON.stringify(['complex', field.context, events.slice(field.start)]))
  }
  const append = (field: Field, text: string, inserted: boolean, deleted: boolean) => {
    if (!field.reading) return
    field.all += text
    if (!deleted) field.current += text
    if (!inserted) field.previous += text
  }
  for (const node of [root, ...Array.from(root.getElementsByTagNameNS('*', '*'))]) {
    restricted.push(...processingInstructions(node))
    const name = node.localName
    const w = word.includes(node.namespaceURI ?? '')
    if (!w || dangerousElement.has(name)) {
      restricted.push(JSON.stringify(['element', activationContext(node), serialize(node)]))
      continue
    }
    for (const attr of Array.from(node.attributes)) {
      if (word.includes(attr.namespaceURI ?? '') ||
          (attr.namespaceURI === xmlns && (word.includes(attr.value) || attr.value === word2010)) ||
          (name === 'p' && attr.namespaceURI === word2010 && ['paraId', 'textId'].includes(attr.localName) && /^[\da-f]{8}$/i.test(attr.value)) ||
          (attr.namespaceURI === xmlSpace && attr.localName === 'space')) continue
      // This covers relationship IDs, compatibility directives and foreign attributes on Word elements.
      restricted.push(JSON.stringify(['attribute', name, activationContext(node), attr.namespaceURI, attr.localName, attr.value]))
    }
    if (name === 'hyperlink') {
      const target = attribute(node, word, 'anchor')
      if (attribute(node, word, 'docLocation') || (target && !bookmark.test(target)))
        restricted.push(JSON.stringify(['hyperlink', activationContext(node), serialize(node)]))
    }
    if (commentMarkers.has(name) && !newComments.has(commentId(node) ?? ''))
      restricted.push(JSON.stringify(['comment-marker', activationContext(node), serialize(node)]))
    if ((name === 't' || name === 'delText') && !fields.length) continue
    if (!['fldSimple', 'fldChar', 'instrText', 'delInstrText', 't', 'delText'].includes(name)) continue
    const context = activationContext(node)
    const inserted = context.some(kind => kind === 'ins' || kind === 'moveTo')
    const deleted = name === 'delInstrText' || context.some(kind => kind === 'del' || kind === 'moveFrom')
    const field = fields.at(-1)
    if (name === 'fldSimple') {
      const instruction = attribute(node, word, 'instr') ?? ''
      if (!safeWordField(instruction)) restricted.push(JSON.stringify(['simple', context, serialize(node)]))
      if (field?.reading) {
        events.push(serialize(node))
        append(field, '\0', inserted, deleted)
      }
      continue
    }
    if (name === 'fldChar') {
      const kind = attribute(node, word, 'fldCharType')
      if (kind === 'begin') {
        if (fields.length >= 64) throw new Error('file_limit_exceeded')
        if (field?.reading) append(field, '\0', inserted, deleted)
        fields.push({ current: '', previous: '', all: '', start: events.length, context, reading: true })
      }
      if (fields.length) events.push(JSON.stringify([kind, context]))
      if (kind === 'separate' && field) finish(field)
      if (kind === 'end' && field) { finish(field); fields.pop() }
      if ((kind !== 'begin' && !field) || (kind !== 'begin' && kind !== 'separate' && kind !== 'end'))
        restricted.push(JSON.stringify(['malformed', context, serialize(node)]))
      continue
    }
    if (fields.length) events.push(JSON.stringify([name, context, node.textContent]))
    if (name === 'instrText' || name === 'delInstrText') {
      if (field?.reading) append(field, node.textContent ?? '', inserted, deleted)
      else restricted.push(JSON.stringify(['orphan', context, serialize(node)]))
    }
  }
  for (const field of fields) {
    finish(field)
    restricted.push(JSON.stringify(['unclosed', field.context, events.slice(field.start)]))
  }
  return restricted
}

const microsoftOffice = 'http://schemas.microsoft.com/office/'
const commentTypes = [
  { file: /^comments\d*\.xml$/, name: 'comments', relations: officeRelationships, ns: word, root: 'comments', item: 'comment' },
  { file: /^commentsExtended\.xml$/, name: 'commentsExtended', relations: [microsoftOffice + '2011/relationships/'],
    ns: [microsoftOffice + 'word/2012/wordml'], root: 'commentsEx', item: 'commentEx' },
  { file: /^people\.xml$/, name: 'people', relations: [microsoftOffice + '2011/relationships/'],
    ns: [microsoftOffice + 'word/2012/wordml'], root: 'people', item: 'person' },
  { file: /^commentsIds\.xml$/, name: 'commentsIds', relations: [microsoftOffice + '2016/09/relationships/'],
    ns: [microsoftOffice + 'word/2016/wordml/cid'], root: 'commentsIds', item: 'commentId' },
  { file: /^commentsExtensible\.xml$/, name: 'commentsExtensible', relations: [microsoftOffice + '2018/08/relationships/'],
    ns: [microsoftOffice + 'word/2018/wordml/cex'], root: 'commentsExtensible', item: 'commentExtensible' }
]
const wordType = (kind: string) => 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml'
const wordStories = { header: 'hdr', footer: 'ftr', footnotes: 'footnotes', endnotes: 'endnotes' } as const

function relationPart(part: string): string {
  return part.replace(/(^|\/)([^/]+)$/, '$1_rels/$2.rels')
}

const namespaceDeclarationsOnly = (node: Element) => Array.from(node.attributes).every(attr => attr.namespaceURI === xmlns)

async function checkCommentPart(zip: OfficeZip, base: OfficeZip, path: string, rule: typeof commentTypes[number], newComments: Set<string>) {
  const root = await xml(zip, path, rule.ns, rule.root)
  const previous = base.has(path) ? await xml(base, path, rule.ns, rule.root) : undefined
  const old = previous ? children(previous) : []
  const items = children(root)
  withoutAdditions([...processingInstructions(root.ownerDocument), ...processingInstructions(root)],
    previous ? [...processingInstructions(previous.ownerDocument), ...processingInstructions(previous)] : [])
  if (previous ? serialize(root.cloneNode(false)) !== serialize(previous.cloneNode(false)) : !namespaceDeclarationsOnly(root))
    throw activeContent()
  if (items.length < old.length || old.some((item, index) => serialize(item) !== serialize(items[index]))) throw activeContent()
  const existingIds = new Set(old.map(commentId))
  for (const item of items.slice(old.length)) {
    if (!is(item, rule.ns, rule.item)) throw activeContent()
    if (rule.name === 'comments') {
      withoutAdditions(wordRestrictions(item), [])
      const id = commentId(item)
      if (!id || existingIds.has(id) || newComments.has(id)) throw activeContent()
      newComments.add(id)
      continue
    }
    const nodes = [item, ...Array.from(item.getElementsByTagNameNS('*', '*'))]
    if (nodes.some(node => !rule.ns.includes(node.namespaceURI ?? '') || processingInstructions(node).length > 0 ||
        (node !== item && !(rule.name === 'people' && node.localName === 'presenceInfo' &&
          node.parentNode === item && (node.getAttributeNS(rule.ns[0], 'providerId') || 'None') === 'None')) ||
        Array.from(node.attributes).some(attr => attr.namespaceURI !== xmlns && !rule.ns.includes(attr.namespaceURI ?? ''))))
      throw activeContent()
  }
}

async function wordProposal(zip: OfficeZip, base: OfficeZip, typeOf: (path: string) => string | undefined): Promise<void> {
  const baseType = await packageTypes(base)
  const equal = async (path: string) => zip.has(path) && base.has(path) &&
    await digest(await zip.xml(path)) === await digest(await base.xml(path))
  const main = related(await relations(base), '', 'officeDocument')
  if (!main || baseType(main) !== documentType) throw invalid()
  const original = await relations(base, main)
  const directory = main.slice(0, main.lastIndexOf('/') + 1)
  const commentRule = (path: string, type: (path: string) => string | undefined) => commentTypes.find(rule =>
    path.startsWith(directory) && rule.file.test(path.slice(directory.length)) && type(path) === wordType(rule.name))
  const stories = new Map<string, string>([[main, 'document']])
  const comments = new Map<string, typeof commentTypes[number]>()
  for (const rel of original) {
    const story = Object.entries(wordStories).find(([kind]) => officeRelationships.some(prefix => rel.kind === prefix + kind))
    if (story) {
      const path = related(original, main, story[0], rel.id)
      if (path && base.has(path) && baseType(path) === wordType(story[0])) stories.set(path, story[1])
    }
    const rule = commentTypes.find(entry => entry.relations.some(prefix => rel.kind === prefix + entry.name))
    if (rule && !rel.external) {
      const path = partPath(rel.target, main)
      if (base.has(path) && commentRule(path, baseType) === rule) comments.set(path, rule)
    }
  }

  const added = new Map<string, typeof commentTypes[number]>()
  const kinds = new Set(commentTypes.filter(rule => original.some(rel => rule.relations.some(prefix => rel.kind === prefix + rule.name))))
  for (const path of zip.names()) {
    if (base.has(path)) continue
    const rule = commentRule(path, typeOf)
    if (!rule || kinds.has(rule)) throw activeContent()
    kinds.add(rule)
    added.set(path, rule)
  }
  const typesPath = '[Content_Types].xml', relPath = relationPart(main)
  const allowed = new Set([...stories.keys(), ...comments.keys(), ...added.keys()])
  if (added.size) {
    const types = await xml(zip, typesPath, [contentTypes], 'Types')
    const declared = new Set<string>()
    for (const node of children(types)) {
      const part = node.getAttribute('PartName') ?? ''
      const rule = added.get(part.slice(1))
      if (!rule || !part.startsWith('/') || !is(node, [contentTypes], 'Override') ||
          node.getAttribute('ContentType') !== wordType(rule.name) || node.attributes.length !== 2 || children(node).length) continue
      declared.add(part.slice(1))
      types.removeChild(node)
    }
    if (declared.size !== added.size ||
        serialize(types.ownerDocument) !== serialize((await xml(base, typesPath, [contentTypes], 'Types')).ownerDocument)) throw activeContent()
    const current = await xml(zip, relPath, [relationships], 'Relationships')
    const candidate = await relations(zip, main)
    const linked = new Set<string>()
    for (const node of children(current)) {
      const rel = candidate.find(entry => entry.id === node.getAttribute('Id'))!
      if (rel.external || original.some(entry => entry.id === rel.id)) continue
      if (!commentTypes.some(rule => rule.relations.some(prefix => rel.kind === prefix + rule.name))) continue
      const path = partPath(rel.target, main)
      const rule = added.get(path)
      if (!rule || !rule.relations.some(prefix => rel.kind === prefix + rule.name) || linked.has(path) ||
          node.attributes.length !== 3 || children(node).length) throw activeContent()
      linked.add(path)
      current.removeChild(node)
    }
    if (linked.size !== added.size || (base.has(relPath)
      ? serialize(current.ownerDocument) !== serialize((await xml(base, relPath, [relationships], 'Relationships')).ownerDocument)
      : children(current).length > 0 || !namespaceDeclarationsOnly(current) ||
        processingInstructions(current.ownerDocument).length > 0 || processingInstructions(current).length > 0)) throw activeContent()
    allowed.add(typesPath)
    allowed.add(relPath)
  }

  for (const path of new Set([...base.names(), ...zip.names()])) {
    if (!zip.has(path)) throw activeContent()
    if (!allowed.has(path) && !await equal(path)) throw activeContent()
  }
  const newComments = new Set<string>()
  for (const [path, rule] of [...comments, ...added]) {
    if (await equal(path)) continue
    await checkCommentPart(zip, base, path, rule, newComments)
  }
  for (const [path, root] of stories) {
    if (await equal(path)) continue
    const old = await xml(base, path, word, root)
    const current = await xml(zip, path, word, root)
    withoutAdditions(wordRestrictions(current, newComments), wordRestrictions(old))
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
  const list = first(root, presentation, 'sldIdLst')
  const parts = new Map<string, 'sld' | 'notes'>()
  for (const el of list ? children(list) : []) {
    const id = attribute(el, officeRelationships.map(uri => uri.slice(0, -1)), 'id')
    const slide = id && related(rels, main, 'slide', id)
    if (!slide) throw invalid()
    parts.set(slide, 'sld')
    const notes = related(await relations(base, slide), slide, 'notesSlide')
    if (notes) parts.set(notes, 'notes')
  }
  async function normalize(archive: OfficeZip, name: string, kind: 'sld' | 'notes'): Promise<Uint8Array<ArrayBuffer>> {
    const root = await xml(archive, name, presentation, kind)
    for (const el of elements(root, drawing, 't')) {
      const run = parent(el)
      if (run && is(run, drawing, 'r') &&
          el.childNodes.length === 1 && el.firstChild?.nodeType === 3) el.textContent = ' '
    }
    return new TextEncoder().encode(serialize(root.ownerDocument))
  }
  for (const name of names) {
    const kind = parts.get(name)
    const bytes = (archive: OfficeZip) => kind ? normalize(archive, name, kind) : archive.xml(name)
    if (await digest(await bytes(base)) !== await digest(await bytes(zip))) throw mismatch()
  }
}

export async function* office(bytes: Uint8Array<ArrayBuffer>, format: 'docx' | 'pptx', proposal = false, baseline?: Uint8Array<ArrayBuffer>) {
  try {
    const zip = new OfficeZip(bytes)
    const typeOf = await packageTypes(zip)
    for await (const { anchor, text } of officeBlocks(zip, format, typeOf)) {
      yield* textFragments(text)
      yield { text: '', end: true, anchor }
    }
    await zip.verifyRemaining()
    if (proposal) {
      if (!baseline) throw invalid()
      const base = new OfficeZip(baseline)
      if (format === 'docx') await wordProposal(zip, base, typeOf)
      else await textOnlySlides(zip, base)
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('file_')) throw error
    throw invalid()
  }
}
