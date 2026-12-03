import { readFile } from 'node:fs/promises'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { office } from './office'
import { zipParts as zip } from './test-zip'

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

class TestDOMParser extends DOMParser {
  override parseFromString(source: string, mime: string): Document {
    const doc = super.parseFromString(source, mime)
    // xmldom does not supply the browser TreeWalker used by the paragraph reader.
    doc.createTreeWalker = (root, _what, filter) => {
      const accept = typeof filter === 'function' ? filter : filter?.acceptNode
      function* walk(node: Node): Generator<Node> {
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType !== 1) continue
          const result = accept?.(child) ?? 1
          if (result === 1) yield child
          if (result !== 2) yield* walk(child)
        }
      }
      const nodes = walk(root)
      return { nextNode: () => nodes.next().value ?? null } as TreeWalker
    }
    return doc
  }
}
beforeEach(() => { vi.stubGlobal('DOMParser', TestDOMParser); vi.stubGlobal('XMLSerializer', XMLSerializer) })
afterEach(() => vi.unstubAllGlobals())

const wordPart = (tag: string, body: string) => `<w:${tag} xmlns:w="${W}" xmlns:r="${R}">${body}</w:${tag}>`
const docx = (parts: Record<string, string> = {}): Record<string, string> => ({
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

it.runIf(process.env.STCORE_TEST_DOCX_S4_COPY === '1')('accepts the tracked document and native comment produced by the S4 PowerShell recipe', async () => {
  const folder = '.cache/arquivo-f56-s4/'
  const base = Uint8Array.from(await readFile(folder + 'samples/relatorio.docx'))
  const proposal = Uint8Array.from(await readFile(folder + 'out/relatorio-proposta.docx'))
  let text = ''
  for await (const fragment of office(proposal, 'docx', true, base)) text += fragment.text
  expect(text).toContain('15%')
  expect(text).toContain('rever a meta')
})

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

it('preserves existing active fields and accepts tracked text changes, native comments and safe hyperlink fields', async () => {
  const header = wordPart('hdr', '<w:p><w:fldSimple w:instr="INCLUDETEXT example"><w:r><w:t>cached</w:t></w:r></w:fldSimple></w:p>')
  const before = rel('template', 'attachedTemplate', 'https://example.invalid/existing.dotx', 'External')
  const base = docx({
    'word/settings.xml': wordPart('settings', '<w:attachedTemplate r:id="template"/>'),
    'word/_rels/settings.xml.rels': rels(before),
    'word/header1.xml': header,
    'word/embeddings/old.bin': 'existing object'
  })
  base['word/_rels/document.xml.rels'] = rels(rel('settings', 'settings', 'settings.xml'), rel('hdr', 'header', 'header1.xml'))
  base['[Content_Types].xml'] = base['[Content_Types].xml'].replace('</Types>', type('word/header1.xml', 'wordprocessingml.header') + '</Types>')
  await expect(validate(base, 'docx')).resolves.toBe('')
  const candidate = {
    ...base,
    '[Content_Types].xml': base['[Content_Types].xml'].replace('</Types>', type('word/comments.xml', 'wordprocessingml.comments') + '</Types>'),
    'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml'), rel('hdr', 'header', 'header1.xml'), rel('comment', 'comments', 'comments.xml')),
    'word/header1.xml': header.replace('</w:hdr>',
      '<w:p><w:del w:id="1"><w:r><w:delText>before</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>after</w:t></w:r></w:ins></w:p></w:hdr>'),
    'word/comments.xml': wordPart('comments', '<w:comment w:id="1"><w:p><w:r><w:t>Review</w:t></w:r></w:p></w:comment>'),
    'word/document.xml': wordPart('document', '<w:body><w:p><w:commentRangeStart w:id="1"/><w:fldSimple w:instr="HYPERLINK &quot;https://example.invalid/page&quot;"/>' +
      '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r><w:fldSimple w:instr="HYPERLINK \\l Bookmark1"/></w:p></w:body>')
  }
  await expect(validate(candidate, 'docx', base)).resolves.toBe('')
  await expect(validate({ ...candidate, 'word/embeddings/old.bin': 'changed' }, 'docx', base)).rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/_rels/settings.xml.rels': rels(before.replace('existing', 'changed')) }, 'docx', base))
    .rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/_rels/settings.xml.rels': rels(before, rel('url', 'hyperlink', 'https://example.invalid/page', 'External')) }, 'docx', base))
    .rejects.toThrow('file_active_content')
  const anotherComment = '<w:comment w:id="2"><w:p><w:r><w:t>Review again</w:t></w:r></w:p></w:comment>'
  await expect(validate({ ...candidate, 'word/comments.xml': candidate['word/comments.xml'].replace('</w:comments>', anotherComment + '</w:comments>') },
    'docx', candidate)).resolves.toBe('')
  await expect(validate({ ...candidate, 'word/comments.xml': candidate['word/comments.xml'].replace('</w:comments>',
    anotherComment.replace('w:id="2"', 'w:id="01"') + '</w:comments>') }, 'docx', candidate)).rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/header1.xml': header.replace('example', 'changed') }, 'docx', base))
    .rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/settings.xml': wordPart('settings',
    '<w:attachedTemplate r:id="template"/><w:attachedTemplate r:id="template"/>') }, 'docx', base)).rejects.toThrow('file_active_content')
  await expect(validate({ ...candidate, 'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml'),
    rel('header', 'header', 'HEADER%31.xml')) }, 'docx', base)).rejects.toThrow('file_active_content')
})

const complex = (instruction: string) => '<w:fldChar w:fldCharType="begin"/><w:instrText>' + instruction +
  '</w:instrText><w:fldChar w:fldCharType="separate"/><w:t>cached</w:t><w:fldChar w:fldCharType="end"/>'
const body = (items: string) => wordPart('document', '<w:body><w:p><w:r>' + items + '</w:r></w:p></w:body>')

it.each(['LINK', 'DATABASE', 'INCLUDE', 'IMPORT'])('refuses new or changed %s fields in an existing Word story', async keyword => {
  const base = docx()
  const instruction = keyword + ' example'
  await expect(validate(docx({ 'word/document.xml': body('<w:fldSimple w:instr="' + instruction + '"/>') }), 'docx', base))
    .rejects.toThrow('file_active_content')
  const headerBase = docx({
    'word/_rels/document.xml.rels': rels(rel('hdr', 'header', 'header1.xml')),
    'word/header1.xml': wordPart('hdr', '<w:p><w:r>' + complex(instruction) + '</w:r></w:p>')
  })
  headerBase['[Content_Types].xml'] = headerBase['[Content_Types].xml'].replace('</Types>', type('word/header1.xml', 'wordprocessingml.header') + '</Types>')
  const insert = { ...headerBase, 'word/header1.xml': headerBase['word/header1.xml'].replace('example', 'modified') }
  await expect(validate(insert, 'docx', headerBase)).rejects.toThrow('file_active_content')
})

it('refuses an instruction starting with a nested QUOTE or an otherwise supported nested field', async () => {
  for (const inner of ['QUOTE 1', 'PAGE']) {
    const field = '<w:fldChar w:fldCharType="begin"/><w:instrText> </w:instrText>' +
      complex(inner) + '<w:instrText> example</w:instrText><w:fldChar w:fldCharType="end"/>'
    await expect(validate(docx({ 'word/document.xml': body(field) }), 'docx', docx())).rejects.toThrow('file_active_content')
  }
})

it('accepts the field allowlist and refuses local-file or unsupported hyperlinks', async () => {
  const allowed = ['PAGE', 'NUMPAGES', 'DATE', 'TIME', 'REF Bookmark1', 'PAGEREF Bookmark1', 'TOC', 'SEQ Figure', 'STYLEREF Heading',
    'SECTION', 'SECTIONPAGES', 'HYPERLINK #Bookmark1', 'HYPERLINK https://example.invalid']
  for (const instruction of allowed)
    await expect(validate(docx({ 'word/document.xml': body(complex(instruction)) }), 'docx', docx())).resolves.toBe('cached')
  for (const address of ['file:///example', 'mailto:user@example.invalid', 'bookmark-without-anchor'])
    await expect(validate(docx({ 'word/document.xml': body(complex('HYPERLINK ' + address)) }), 'docx', docx())).rejects.toThrow('file_active_content')
})

it('freezes settings, document resources and webextensions, and refuses new video markup', async () => {
  const base = docx({ 'word/styles.xml': wordPart('styles', '') })
  const changed: Array<Record<string, string>> = [
    { 'word/settings.xml': wordPart('settings', '<w:mailMerge><w:connectString w:val="example"/><w:query w:val="example"/></w:mailMerge>') },
    { 'word/settings.xml': wordPart('settings', '<w:trackRevisions/>') },
    { 'word/styles.xml': wordPart('styles', '<w:style w:styleId="New"/>') },
    { 'word/document.xml': '<?fixture example?>' + body('<w:t>text</w:t>') },
    { 'word/document.xml': body('<wp15:webVideoPr xmlns:wp15="http://schemas.microsoft.com/office/word/2012/wordprocessingDrawing" embeddedHtml="example"/>') },
    { '_rels/.rels': rels(rel('word', 'officeDocument', 'word/document.xml'),
      '<Relationship Id="add-in" Type="http://schemas.microsoft.com/office/2011/relationships/webextensiontaskpanes" Target="word/webextensions/taskpanes.xml"/>'),
    'word/webextensions/taskpanes.xml': '<taskpanes/>', 'word/webextensions/webextension1.xml': '<webextension/>' }
  ]
  for (const parts of changed) await expect(validate({ ...base, ...parts }, 'docx', base)).rejects.toThrow('file_active_content')
})

it('admits linked people and extended comment parts and refuses unrelated extra relationships', async () => {
  const base = docx()
  const metadata = 'http://schemas.microsoft.com/office/word/2012/wordml'
  const relation = (kind: string) =>
    '<Relationship Id="' + kind + '" Type="http://schemas.microsoft.com/office/2011/relationships/' + kind + '" Target="' + kind + '.xml"/>'
  const candidate = {
    ...base,
    '[Content_Types].xml': base['[Content_Types].xml'].replace('</Types>', type('word/people.xml', 'wordprocessingml.people') +
      type('word/commentsExtended.xml', 'wordprocessingml.commentsExtended') + '</Types>'),
    'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml'), relation('people'), relation('commentsExtended')),
    'word/people.xml': '<w15:people xmlns:w15="' + metadata + '"><w15:person w15:author="Ana"/></w15:people>',
    'word/commentsExtended.xml': '<w15:commentsEx xmlns:w15="' + metadata + '"><w15:commentEx w15:paraId="11223344"/></w15:commentsEx>'
  }
  await expect(validate(candidate, 'docx', base)).resolves.toBe('')
  const stray = candidate['word/_rels/document.xml.rels'].replace('</Relationships>', rel('new', 'image', 'picture.png') + '</Relationships>')
  await expect(validate({ ...candidate, 'word/_rels/document.xml.rels': stray }, 'docx', base)).rejects.toThrow('file_active_content')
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
