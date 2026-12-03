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

const officeRelationNs = officeRelationships.map(uri => uri.slice(0, -1))
const dangerousPart = /(?:^|\/)(?:activex|embeddings)(?:\/|$)/i
const dangerousType = /activex|oleobject|attachedtemplate/i
const dangerousElement = new Set(['object', 'altChunk', 'control', 'attachedTemplate', 'subDoc', 'subDocument', 'frame'])
const dangerousField = /^\s*(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE)\b/i
const revisionElements = new Set(['ins', 'del', 'moveFrom', 'moveTo'])
const compatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006'

function withoutAdditions(candidate: string[], base: string[]): void {
  const counts = new Map<string, number>()
  for (const value of base) counts.set(value, (counts.get(value) ?? 0) + 1)
  for (const value of candidate) {
    const remaining = counts.get(value) ?? 0
    if (!remaining) throw activeContent()
    counts.set(value, remaining - 1)
  }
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

type WordItems = { active: string[]; refs: Map<string, string[]> }
function wordItems(root: Element): WordItems {
  const active: string[] = [], refs = new Map<string, string[]>()
  type Field = { current: string; previous: string; all: string; reading: boolean }
  const fields: Field[] = []
  const start = (): Field => ({ current: '', previous: '', all: '', reading: true })
  const other = start()
  const inspect = (field: Field) => {
    if (!field.reading) return
    for (const [state, value] of Object.entries({ current: field.current, previous: field.previous, all: field.all })) {
      if (dangerousField.test(value)) active.push('field:' + state + ':' + value)
    }
    field.reading = false
  }
  for (const node of [root, ...Array.from(root.getElementsByTagNameNS('*', '*'))]) {
    for (const attr of Array.from(node.attributes)) {
      if (!officeRelationNs.includes(attr.namespaceURI ?? '') && attr.namespaceURI !== 'urn:schemas-microsoft-com:office:office') continue
      const ids = refs.get(attr.value) ?? []
      ids.push(JSON.stringify([node.namespaceURI, node.localName, attr.namespaceURI, attr.localName, activationContext(node)]))
      refs.set(attr.value, ids)
    }
    if (!word.includes(node.namespaceURI ?? '')) continue
    if (dangerousElement.has(node.localName) ||
        (node.localName === 'fldSimple' && dangerousField.test(attribute(node, word, 'instr') ?? '')))
      active.push(JSON.stringify([serialize(node), activationContext(node)]))
    if (node.localName === 'fldChar') {
      const kind = attribute(node, word, 'fldCharType')
      if (kind === 'begin') fields.push(start())
      if (kind === 'separate' || kind === 'end') {
        const field = kind === 'end' ? fields.pop() : fields.at(-1)
        if (field) inspect(field)
      }
    }
    if (node.localName !== 'instrText' && node.localName !== 'delInstrText') continue
    const field = fields.at(-1) ?? other, text = node.textContent ?? ''
    if (!field.reading) continue
    field.all += text
    const context = activationContext(node)
    const inserted = context.some(kind => kind === 'ins' || kind === 'moveTo')
    const deleted = node.localName === 'delInstrText' || context.some(kind => kind === 'del' || kind === 'moveFrom')
    if (!deleted) field.current += text
    if (!inserted) field.previous += text
    if (field === other && dangerousField.test(text)) active.push('orphan:' + text)
  }
  for (const field of [...fields, other]) inspect(field)
  return { active, refs }
}

type ProposalRelation = { owner?: string; id: string; local?: string; story: boolean; active: boolean; signature: string }
const relationOwner = (path: string) => path === '_rels/.rels' ? '' : /^(.*?)_rels\/([^/]+)\.rels$/i.exec(path)?.slice(1).join('')
async function proposalRelations(zip: OfficeZip, path: string): Promise<ProposalRelation[]> {
  if (!zip.has(path)) return []
  const root = await xml(zip, path, [relationships], 'Relationships')
  const owner = relationOwner(path)
  const context = Array.from(root.attributes, attr => [attr.namespaceURI, attr.localName, attr.value])
    .filter(([ns]) => ns !== 'http://www.w3.org/2000/xmlns/').sort()
  const ids = new Set<string>()
  return children(root).map(node => {
    const id = node.getAttribute('Id'), kind = node.getAttribute('Type'), target = node.getAttribute('Target')
    if (!is(node, [relationships], 'Relationship') || !id || !kind || !target || ids.has(id)) throw invalid()
    ids.add(id)
    const mode = node.getAttribute('TargetMode')?.trim().toLowerCase()
    const external = !!mode && mode !== 'internal'
    const webLink = mode === 'external' && officeRelationships.some(ns => kind === ns + 'hyperlink') &&
      /^https?:\/\/[^/\\]/i.test(target) && !/[\\\s\p{Cc}]/u.test(target) && URL.canParse(target)
    let decoded = target
    try { decoded = decodeURIComponent(target) } catch { /* Compare the original spelling. */ }
    const active = external ? !webLink : /^(?:[a-z][a-z\d+.-]*:|\/\/)|\\/i.test(decoded)
    let local: string | undefined
    if (!external && !active && owner !== undefined) {
      try { local = partPath(decoded.split('#', 1)[0], owner) } catch { /* Some Office parts include fragment-only references. */ }
    }
    const story = /\/(?:officeDocument|header|footer|footnotes|endnotes|comments|settings|webSettings|glossaryDocument)$/i.test(kind)
    return { owner, id, local, story, active: active || macro.test(kind) || /\/(?:attachedTemplate|subDocument|frame|aFChunk|oleObject|control)$/i.test(kind),
      signature: JSON.stringify([context, serialize(node)]) }
  })
}

async function wordProposal(zip: OfficeZip, base: OfficeZip, typeOf: (path: string) => string | undefined): Promise<void> {
  const baseType = await packageTypes(base)
  const activeParts = new Set<string>()
  const references = new Map<string, { current: WordItems; previous: WordItems }>()
  const links: { relation: ProposalRelation; unchanged: boolean }[] = []
  const names = [...zip.names()]
  const actualNames = new Map(names.map(name => [name.toLowerCase(), name]))
  const stories = new Set<string>()
  const opaqueOwners = new Set<string>()
  const activeDeclarations = async (archive: OfficeZip) => children(await xml(archive, '[Content_Types].xml', [contentTypes], 'Types'))
    .filter(node => dangerousType.test(node.getAttribute('ContentType') ?? '')).map(serialize)
  withoutAdditions(await activeDeclarations(zip), await activeDeclarations(base))
  const unchanged = async (name: string) => zip.has(name) === base.has(name) &&
    (!zip.has(name) || await digest(await zip.xml(name)) === await digest(await base.xml(name)))

  for (const path of names.filter(path => /\.rels$/i.test(path))) {
    const current = await proposalRelations(zip, path).catch(async error => {
      if (!await unchanged(path)) throw error
      const owner = relationOwner(path)
      if (owner !== undefined) {
        const name = actualNames.get(owner.toLowerCase()) ?? owner
        activeParts.add(name)
        opaqueOwners.add(name)
      }
      return []
    })
    if (!current.length) continue
    const previous = new Set((await proposalRelations(base, path).catch(() => [])).map(relation => relation.signature))
    for (const relation of current) {
      if (relation.owner) relation.owner = actualNames.get(relation.owner.toLowerCase()) ?? relation.owner
      if (relation.local) {
        relation.local = actualNames.get(relation.local.toLowerCase()) ?? relation.local
        if (relation.story && zip.has(relation.local)) stories.add(relation.local)
      }
      const same = previous.has(relation.signature)
      if (relation.active) {
        if (!same || (relation.local && !await unchanged(relation.local))) throw activeContent()
        if (relation.owner !== undefined) activeParts.add(relation.owner)
      }
      links.push({ relation, unchanged: same })
    }
  }
  for (const path of names) {
    const type = typeOf(path) ?? ''
    if (dangerousPart.test(path) || dangerousType.test(type)) {
      if (typeOf(path) !== baseType(path) || !await unchanged(path)) throw activeContent()
      activeParts.add(path)
    }
    if (!/\.rels$/i.test(path) && (stories.has(path) || /\.(?:xml|vml)$/i.test(path) || /(?:\+|\/)xml$/i.test(type))) {
      const bytes = await zip.xml(path)
      let current: WordItems
      try { current = wordItems(parseXml(bytes)) }
      catch (error) {
        if (!await unchanged(path)) throw error
        activeParts.add(path)
        continue
      }
      if (!current.active.length && !current.refs.size) continue
      const previousBytes = base.has(path) ? await base.xml(path) : undefined
      const previous = previousBytes && await digest(bytes) === await digest(previousBytes) ? current
        : previousBytes ? wordItems(parseXml(previousBytes)) : { active: [], refs: new Map<string, string[]>() }
      withoutAdditions(current.active, previous.active)
      if (opaqueOwners.has(path)) {
        for (const [id, refs] of current.refs) withoutAdditions(refs, previous.refs.get(id) ?? [])
      }
      if (current.active.length) activeParts.add(path)
      references.set(path, { current, previous })
    }
  }

  // A new route or r:id use can reactivate an otherwise unchanged part of the base.
  const incoming = new Map<string, ProposalRelation[]>()
  for (const { relation } of links) if (relation.local) {
    const edges = incoming.get(relation.local) ?? []
    edges.push(relation)
    incoming.set(relation.local, edges)
  }
  for (const path of activeParts) for (const rel of incoming.get(path) ?? []) {
    if (rel.owner !== undefined) activeParts.add(rel.owner)
  }
  for (const { relation, unchanged: same } of links) {
    if (!relation.active && (!relation.local || !activeParts.has(relation.local))) continue
    if (!same) throw activeContent()
    const part = relation.owner && references.get(relation.owner)
    if (part) withoutAdditions(part.current.refs.get(relation.id) ?? [], part.previous.refs.get(relation.id) ?? [])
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
