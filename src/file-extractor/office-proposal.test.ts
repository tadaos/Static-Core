import { crc32 } from 'node:zlib'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { office } from './office'

const OO = 'http://schemas.openxmlformats.org'
const W = OO + '/wordprocessingml/2006/main'
const P = OO + '/presentationml/2006/main'
const A = OO + '/drawingml/2006/main'
const R = OO + '/officeDocument/2006/relationships'
const content = OO + '/package/2006/content-types'
const relations = OO + '/package/2006/relationships'
const rels = (...items: string[]) => `<Relationships xmlns="${relations}">${items.join('')}</Relationships>`
const rel = (id: string, kind: string, target: string, mode = '') =>
  `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`
const type = (path: string, value: string) =>
  `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${value}+xml"/>`

function zip(parts: Record<string, string>): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = [], entries: Buffer[] = []
  let offset = 0
  for (const [part, text] of Object.entries(parts)) {
    const name = Buffer.from(part), bytes = Buffer.from(text)
    const local = Buffer.alloc(30), entry = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt32LE(crc32(bytes), 14)
    local.writeUInt32LE(bytes.length, 18)
    local.writeUInt32LE(bytes.length, 22)
    local.writeUInt16LE(name.length, 26)
    entry.writeUInt32LE(0x02014b50)
    local.copy(entry, 16, 14, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, name, bytes)
    entries.push(entry, name)
    offset += local.length + name.length + bytes.length
  }
  const directory = Buffer.concat(entries), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length / 2, 8)
  end.writeUInt16LE(entries.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Uint8Array.from(Buffer.concat([...locals, directory, end]))
}

beforeEach(() => { vi.stubGlobal('DOMParser', DOMParser); vi.stubGlobal('XMLSerializer', XMLSerializer) })
afterEach(() => vi.unstubAllGlobals())

const wordPart = (tag: string, body: string) => `<w:${tag} xmlns:w="${W}" xmlns:r="${R}">${body}</w:${tag}>`
const docx = (parts: Record<string, string> = {}) => ({
  '[Content_Types].xml': `<Types xmlns="${content}"><Default Extension="xml" ContentType="application/xml"/>${type('word/document.xml', 'wordprocessingml.document.main')}</Types>`,
  '_rels/.rels': rels(rel('word', 'officeDocument', 'word/document.xml')),
  'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml')),
  'word/document.xml': wordPart('document', '<w:body/>'),
  'word/settings.xml': wordPart('settings', ''),
  ...parts
})
async function validate(parts: Record<string, string>, format: 'docx' | 'pptx', base?: Record<string, string>) {
  const texts: string[] = []
  for await (const fragment of office(zip(parts), format, !!base, base && zip(base))) texts.push(fragment.text)
  return texts.join('')
}

it.each([
  ['attachedTemplate', 'https://example.invalid/model.dotx', 'External'],
  ['subDocument', 'local.xml', ''],
  ['frame', 'local.xml', ''],
  ['image', 'https://example.invalid/image.png', 'External'],
  ['hyperlink', 'file:///remote/file.docx', 'External'],
  ['hyperlink', '\\\\server\\share\\file.docx', 'External'],
  ['hyperlink', 'https:\\\\server\\share', 'External']
])('refuses a new %s relationship in auxiliary .rels', async (kind, target, mode) => {
  const base = docx()
  const candidate = { ...base, 'word/_rels/webSettings.xml.rels': rels(rel('extra', kind, target, mode)) }
  await expect(validate(candidate, 'docx', base)).rejects.toThrow('file_active_content')
})

it('allows HTTP(S) hyperlinks and legitimate edits with pre-existing identical active material', async () => {
  const header = wordPart('hdr', '<w:p><w:fldSimple w:instr="INCLUDETEXT example"><w:r><w:t>cached</w:t></w:r></w:fldSimple></w:p>')
  const before = rel('template', 'attachedTemplate', 'https://example.invalid/existing.dotx', 'External')
  const base = docx({
    'word/settings.xml': wordPart('settings', '<w:attachedTemplate r:id="template"/>'),
    'word/_rels/settings.xml.rels': rels(before),
    'word/header1.xml': header,
    'word/embeddings/old.bin': 'existing object'
  })
  await expect(validate(base, 'docx')).resolves.toBe('')
  const candidate = {
    ...base,
    '[Content_Types].xml': base['[Content_Types].xml'].replace('</Types>', type('word/comments.xml', 'wordprocessingml.comments') + '</Types>'),
    'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml'), rel('comment', 'comments', 'comments.xml')),
    'word/header1.xml': header.replace('</w:hdr>',
      '<w:p><w:del w:id="1"><w:r><w:delText>before</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>after</w:t></w:r></w:ins></w:p></w:hdr>'),
    'word/comments.xml': wordPart('comments', '<w:comment w:id="1"><w:p><w:r><w:t>Review</w:t></w:r></w:p></w:comment>'),
    'word/_rels/settings.xml.rels': rels(before, rel('url', 'hyperlink', 'https://example.invalid/page', 'External'))
  }
  await expect(validate(candidate, 'docx', base)).resolves.toBe('')
  await expect(validate({ ...candidate, 'word/embeddings/old.bin': 'changed' }, 'docx', base)).rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/_rels/settings.xml.rels': rels(before.replace('existing', 'changed')) }, 'docx', base))
    .rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/header1.xml': header.replace('example', 'changed') }, 'docx', base))
    .rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/settings.xml': wordPart('settings',
    '<w:attachedTemplate r:id="template"/><w:attachedTemplate r:id="template"/>') }, 'docx', base)).rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml'),
    rel('header', 'header', 'HEADER%31.xml')) }, 'docx', base)).rejects.toThrow('file_active_content')
})

it.each([
  ['header1.xml', 'hdr', '<w:object/>'],
  ['footer1.xml', 'ftr', '<w:altChunk/>'],
  ['footnotes.xml', 'footnotes', '<w:control/>'],
  ['endnotes.xml', 'endnotes', '<w:fldSimple w:instr="DDE example"/>'],
  ['comments.xml', 'comments', '<w:fldSimple w:instr="INCLUDEPICTURE example"/>'],
  ['header2.xml', 'hdr', '<w:instrText> INCLUDETEXT example </w:instrText>'],
  ['comments.xml', 'comments', '<w:fldChar w:fldCharType="begin"/><w:instrText>DD</w:instrText><w:instrText>EAUTO example</w:instrText><w:fldChar w:fldCharType="end"/>']
])('checks active XML in %s', async (file, tag, active) => {
  const base = docx()
  const candidate = { ...base, ['word/' + file]: wordPart(tag, `<w:p><w:r>${active}</w:r></w:p>`) }
  await expect(validate(candidate, 'docx', base)).rejects.toThrow('file_active_content')
})

const drawingPart = (root: string, text: string) => `<p:${root} xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:${root}>`
const deck = {
  '[Content_Types].xml': `<Types xmlns="${content}">${type('ppt/presentation.xml', 'presentationml.presentation.main')}${type('ppt/slides/s.xml', 'presentationml.slide')}${type('ppt/notesSlides/n.xml', 'presentationml.notesSlide')}</Types>`,
  '_rels/.rels': rels(rel('ppt', 'officeDocument', 'ppt/presentation.xml')),
  'ppt/presentation.xml': `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId r:id="slide"/></p:sldIdLst></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': rels(rel('slide', 'slide', 'slides/s.xml')),
  'ppt/slides/s.xml': drawingPart('sld', 'slide text'),
  'ppt/slides/_rels/s.xml.rels': rels(rel('notes', 'notesSlide', '../notesSlides/n.xml')),
  'ppt/notesSlides/n.xml': drawingPart('notes', 'old notes'),
  'ppt/notesSlides/unused.xml': drawingPart('notes', 'unused')
}

it('accepts text in an existing speaker-notes run and refuses structural or unreferenced changes', async () => {
  const textEdit = { ...deck, 'ppt/notesSlides/n.xml': drawingPart('notes', 'new notes') }
  await expect(validate(textEdit, 'pptx', deck)).resolves.toContain('new notes')
  await expect(validate({ ...textEdit, 'ppt/notesSlides/n.xml': drawingPart('notes', 'new notes')
    .replace('</p:spTree>', '<p:sp/></p:spTree>') }, 'pptx', deck)).rejects.toThrow('file_pptx_text_only')
  await expect(validate({ ...textEdit, 'ppt/notesSlides/unused.xml': drawingPart('notes', 'modified') }, 'pptx', deck))
    .rejects.toThrow('file_pptx_text_only')
})
