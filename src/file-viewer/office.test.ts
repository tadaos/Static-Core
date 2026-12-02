import { describe, expect, it } from 'vitest'
import { DOMParser as XmlParser } from '@xmldom/xmldom'
import { readSlides, resolvePart, type Parts } from './pptx'
import { leftOut } from './pptx-view'
import { tagBlocks, zipError } from './docx-view'
import { blockLines, blockOf, estimateRows, BLOCK } from './txt-wrap'
import { parseCommand, searchResults } from './host'
import { findMatches } from './search'

const parse = (text: string) => new XmlParser().parseFromString(text, 'application/xml') as unknown as Document
const NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const rels = (...items: [string, string, string][]) => `<Relationships xmlns="${RELS}">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${TYPE}${type}" Target="${target}"/>`).join('')}</Relationships>`
const para = (text: string, level = 0) => `<a:p>${level ? `<a:pPr lvl="${level}"/>` : ''}<a:r><a:t>${text}</a:t></a:r></a:p>`
const shape = (body: string, ph?: string, name = 'Forma') => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph ${ph}/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp>`
const slide = (tree: string, show = '') => `<p:sld ${NS}${show}><p:cSld><p:spTree>${tree}</p:spTree></p:cSld></p:sld>`
const parts = (files: Record<string, string>): Parts => ({ has: name => name in files, text: async name => files[name] })

// Slide order is the presentation's list, not the file names: slide2.xml is shown first.
const deck = parts({
  '_rels/.rels': rels(['r1', 'officeDocument', 'ppt/presentation.xml']),
  'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rB"/><p:sldId id="257" r:id="rA"/></p:sldIdLst></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': rels(['rA', 'slide', 'slides/slide1.xml'], ['rB', 'slide', '/ppt/slides/slide2.xml']),
  'ppt/slides/slide2.xml': slide(shape(para('Abertura'), 'type="ctrTitle"') + `<p:grpSp>${shape(para('Dentro do grupo') + para('Nível dois', 1))}</p:grpSp>` + shape(para('7'), 'type="sldNum"') +
    '<p:pic/><p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>' +
    '<p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr><a:tc><a:txBody>' + para('A1') + '</a:txBody></a:tc><a:tc><a:txBody>' + para('B1') + '</a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'),
  'ppt/slides/_rels/slide2.xml.rels': rels(['n', 'notesSlide', '../notesSlides/notesSlide9.xml']),
  'ppt/notesSlides/notesSlide9.xml': `<p:notes ${NS}><p:cSld><p:spTree>${shape(para('imagem do slide'), 'type="sldImg"')}${shape(para('Falar devagar') + `<a:p><a:r><a:t>linha</a:t></a:r><a:br/><a:r><a:t>quebrada</a:t></a:r></a:p>`, 'type="body" idx="1"')}${shape(para('3'), 'type="sldNum"')}</p:spTree></p:cSld></p:notes>`,
  'ppt/slides/slide1.xml': slide(shape(para('Resumo'), undefined, 'Título 1') + shape(para('Sem placeholder')), ' show="0"')
})

describe('PPTX as text (F3)', () => {
  it('follows the presentation order, with titles, groups, tables, notes and what is left out', async () => {
    const [first, second] = await readSlides(deck, parse)
    expect(first).toMatchObject({ number: 1, hidden: false, title: 'Abertura', pictures: 1, charts: 1, diagrams: 0, notes: ['Falar devagar', 'linha\nquebrada'] })
    expect(first.blocks).toEqual([{ level: 0, text: 'Dentro do grupo' }, { level: 1, text: 'Nível dois' }, { level: 0, text: 'A1 | B1' }])
    expect(second).toMatchObject({ number: 2, hidden: true, title: 'Resumo', blocks: [{ level: 0, text: 'Sem placeholder' }], notes: [] })
  })
  it('refuses a package without a presentation and resolves part paths', async () => {
    await expect(readSlides(parts({ '_rels/.rels': rels() }), parse)).rejects.toThrow('invalid_document')
    expect(resolvePart('../media/a.png', 'ppt/slides/slide1.xml')).toBe('ppt/media/a.png')
    expect(resolvePart('/ppt/x.xml', 'ppt/slides/slide1.xml')).toBe('ppt/x.xml')
    expect(resolvePart('../../../x', 'ppt/a.xml')).toBeNull()
  })
  it('says what the text view does not show', () => {
    expect(leftOut({ pictures: 2, charts: 1, diagrams: 0 })).toBe('Fora desta visualização: 2 imagens, 1 gráfico.')
    expect(leftOut({ pictures: 0, charts: 0, diagrams: 0 })).toBe('')
  })
})

describe('DOCX units (F3)', () => {
  it('numbers body paragraphs as p:N and tables depth first as the extractor does', () => {
    const nested = { type: 'table', children: [{ type: 'row', children: [{ type: 'cell', children: [{ type: 'paragraph' }, { type: 'table', children: [] }] }] }] }
    const body = [{ type: 'paragraph' }, nested, { type: 'paragraph', className: 'x' }, { type: 'table', children: [] }, { type: 'altChunk' }]
    expect(tagBlocks(body)).toEqual({ paragraphs: 2, tables: 3 })
    expect(body.map(block => (block as { className?: string }).className)).toEqual(['stcore-p-1', 'stcore-t-1', 'x stcore-p-2', 'stcore-t-3', undefined])
  })
  it('maps the ZIP reader refusals to viewer errors', () => {
    expect(zipError(new Error('file_password_required'))).toBe('password_required')
    expect(zipError(new Error('file_limit_exceeded'))).toBe('limit_exceeded')
    expect(zipError(new Error('qualquer'))).toBe('invalid_document')
  })
})

describe('TXT wrapping (F3)', () => {
  it('estimates rows of a line not drawn and finds its block', () => {
    expect(estimateRows(0, 80)).toBe(1)
    expect(estimateRows(160, 80)).toBe(2)
    expect(estimateRows(161, 80)).toBe(3)
    expect(blockOf(BLOCK)).toBe(1)
    expect(blockLines(1, BLOCK + 5)).toEqual([BLOCK, BLOCK + 4])
  })
  it('takes the wrap command and nothing malformed', () => {
    expect(parseCommand({ type: 'wrap', on: false })).toEqual({ type: 'wrap', on: false })
    expect(parseCommand({ type: 'wrap', on: 'sim' })).toBeNull()
  })
})

describe('labeled search results (F3)', () => {
  it('lets a format say the unit and label of each hit', () => {
    const matches = findMatches(['alvo', 'outro alvo'], 'alvo')
    const event = searchResults(matches, 100, match => match.unit === 1 ? { page: 4, label: 'Tabela 2' } : { page: 1 })
    expect(event.matches).toEqual([{ page: 1, text: 'alvo' }, { page: 4, text: 'outro alvo', label: 'Tabela 2' }])
  })
})
