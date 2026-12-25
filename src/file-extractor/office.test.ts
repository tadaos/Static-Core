import { DOMParser } from '@xmldom/xmldom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { office } from './office'
import { zipParts as zip } from './test-zip'

const OO = 'http://schemas.openxmlformats.org'
const W = OO + '/wordprocessingml/2006/main'
const P = OO + '/presentationml/2006/main'
const A = OO + '/drawingml/2006/main'
const R = OO + '/officeDocument/2006/relationships'
const rels = (...items: string[]) => `<Relationships xmlns="${OO}/package/2006/relationships">${items.join('')}</Relationships>`
const rel = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"/>`
const types = (parts: Record<string, string>) => `<Types xmlns="${OO}/package/2006/content-types">` + Object.entries(parts).map(([path, value]) =>
  `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${value}+xml"/>`).join('') + '</Types>'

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
beforeEach(() => { vi.stubGlobal('DOMParser', TestDOMParser) })
afterEach(() => vi.unstubAllGlobals())

const wordPart = (tag: string, body: string) => `<w:${tag} xmlns:w="${W}">${body}</w:${tag}>`
const docx = (body: string, settings = '') => ({
  '[Content_Types].xml': types({ 'word/document.xml': 'wordprocessingml.document.main', 'word/settings.xml': 'wordprocessingml.settings' }),
  '_rels/.rels': rels(rel('word', 'officeDocument', 'word/document.xml')),
  'word/_rels/document.xml.rels': rels(rel('settings', 'settings', 'settings.xml')),
  'word/document.xml': wordPart('document', `<w:body>${body}</w:body>`),
  'word/settings.xml': wordPart('settings', settings)
})
async function read(parts: Record<string, string>, format: 'docx' | 'pptx') {
  const units: Array<{ anchor?: string; text: string }> = []
  let text = ''
  for await (const fragment of office(zip(parts), format)) {
    text += fragment.text
    if (fragment.end) {
      units.push({ anchor: 'anchor' in fragment ? fragment.anchor : undefined, text })
      text = ''
    }
  }
  return units
}

it('reads DOCX paragraphs and table cells in order, with the inserted text and without the deleted one', async () => {
  const paragraph = (inner: string) => `<w:p>${inner}</w:p>`
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
  await expect(read(docx(paragraph(run('meta ') + `<w:del w:id="1"><w:r><w:delText>10%</w:delText></w:r></w:del><w:ins w:id="2">${run('15%')}</w:ins>`) +
    `<w:tbl><w:tr><w:tc>${paragraph(run('a'))}${paragraph(run('b'))}</w:tc><w:tc>${paragraph(run('c'))}</w:tc></w:tr></w:tbl>` + paragraph(run('fim'))), 'docx'))
    .resolves.toEqual([
      { anchor: 'p:1', text: 'meta 15%' }, { anchor: 'table:1/row:1/cell:1', text: 'a\nb' },
      { anchor: 'table:1/row:1/cell:2', text: 'c' }, { anchor: 'p:2', text: 'fim' }
    ])
})

it('refuses protected, macro and mismatched DOCX packages', async () => {
  await expect(read(docx('', '<w:documentProtection w:edit="readOnly"/>'), 'docx')).rejects.toThrow('file_protected_document')
  await expect(read({ ...docx(''), 'word/vbaProject.bin': 'macro' }, 'docx')).rejects.toThrow('file_active_content')
  await expect(read(docx(''), 'pptx')).rejects.toThrow('file_invalid_document')
})

it('reads PPTX slides with their linked speaker notes', async () => {
  const part = (root: string, text: string) => `<p:${root} xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:${root}>`
  await expect(read({
    '[Content_Types].xml': types({ 'ppt/presentation.xml': 'presentationml.presentation.main', 'ppt/slides/s.xml': 'presentationml.slide', 'ppt/notesSlides/n.xml': 'presentationml.notesSlide' }),
    '_rels/.rels': rels(rel('ppt', 'officeDocument', 'ppt/presentation.xml')),
    'ppt/presentation.xml': `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId r:id="slide"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(rel('slide', 'slide', 'slides/s.xml')),
    'ppt/slides/s.xml': part('sld', 'abertura'),
    'ppt/slides/_rels/s.xml.rels': rels(rel('notes', 'notesSlide', '../notesSlides/n.xml')),
    'ppt/notesSlides/n.xml': part('notes', 'fala')
  }, 'pptx')).resolves.toEqual([{ anchor: 'slide:1', text: 'abertura\n\nNotas:\nfala' }])
})
