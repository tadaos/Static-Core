import { DOMParser } from '@xmldom/xmldom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FILE_EXTRACT_OBJECT_BYTES, FILE_OBJECTS, FILE_OBJECTS_BYTES, FileObjects, XlsxSheet, fileObjectBytes } from '../../packages/protocol/file'
import { office } from './office'
import { newClock, slicer, type Fragment, type SliceClock } from './slice'
import { zipParts as zip } from './test-zip'
import { xlsx } from './xlsx'
import { OfficeZip } from './zip'

const OO = 'http://schemas.openxmlformats.org'
const W = OO + '/wordprocessingml/2006/main', P = OO + '/presentationml/2006/main', S = OO + '/spreadsheetml/2006/main'
const D = OO + '/drawingml/2006/', R = OO + '/officeDocument/2006/relationships'
const NS = `xmlns:w="${W}" xmlns:p="${P}" xmlns:a="${D}main" xmlns:c="${D}chart" xmlns:dgm="${D}diagram" xmlns:pic="${D}picture" xmlns:wp="${D}wordprocessingDrawing" xmlns:xdr="${D}spreadsheetDrawing" ` +
  `xmlns:r="${R}" xmlns:mc="${OO}/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`
const rels = (...items: string[]) => `<Relationships xmlns="${OO}/package/2006/relationships">${items.join('')}</Relationships>`
const rel = (id: string, kind: string, target: string, external = false) => `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`
const types = (parts: Record<string, string>) => `<Types xmlns="${OO}/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/>` +
  Object.entries(parts).map(([path, value]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${value}+xml"/>`).join('') + '</Types>'

class TestDOMParser extends DOMParser {
  override parseFromString(source: string, mime: string): Document {
    const doc = super.parseFromString(source, mime)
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

type Parts = Record<string, string>
const docx = (body: string, links: string[] = [], parts: Parts = {}): Parts => ({
  '[Content_Types].xml': types({ 'word/document.xml': 'wordprocessingml.document.main' }),
  '_rels/.rels': rels(rel('word', 'officeDocument', 'word/document.xml')),
  'word/_rels/document.xml.rels': rels(...links),
  'word/document.xml': `<w:document ${NS}><w:body>${body}</w:body></w:document>`, ...parts
})
const pptx = (tree: string, links: string[] = [], parts: Parts = {}): Parts => ({
  '[Content_Types].xml': types({ 'ppt/presentation.xml': 'presentationml.presentation.main', 'ppt/slides/s.xml': 'presentationml.slide' }),
  '_rels/.rels': rels(rel('ppt', 'officeDocument', 'ppt/presentation.xml')),
  'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId r:id="slide"/></p:sldIdLst></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': rels(rel('slide', 'slide', 'slides/s.xml')),
  'ppt/slides/s.xml': `<p:sld ${NS}><p:cSld><p:spTree>${tree}</p:spTree></p:cSld></p:sld>`,
  'ppt/slides/_rels/s.xml.rels': rels(...links), ...parts
})
type Unit = { anchor?: string; text: string; found?: FileObjects }
// A clock that never runs out of its slice: what the tests below do not measure.
const fresh = (): SliceClock => ({ get start() { return performance.now() }, objects: 0 })
async function read(parts: Parts, format: 'docx' | 'pptx' = 'docx', validationOnly = false, clock = fresh()): Promise<Unit[]> {
  const units: Unit[] = []
  let text = '', json = ''
  for await (const fragment of office(zip(parts), format, validationOnly, clock)) {
    if (fragment.objects) { json += fragment.text; continue }
    text += fragment.text
    if (!fragment.end) continue
    // Every item is held to what main accepts.
    units.push({ anchor: fragment.anchor, text, ...(json ? { found: FileObjects.parse(JSON.parse(json)) } : {}) })
    text = json = ''
  }
  return units
}
const objects = async (parts: Parts, format?: 'docx' | 'pptx') => (await read(parts, format))[0].found

const p = (inner: string) => `<w:p>${inner}</w:p>`
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
const graphic = (kind: string, inner: string) => `<a:graphic><a:graphicData uri="${D}${kind}">${inner}</a:graphicData></a:graphic>`
const inline = (inner: string, props = 'id="1" name="Objeto 1"') => `<w:r><w:drawing><wp:inline><wp:docPr ${props}/>${inner}</wp:inline></w:drawing></w:r>`
const chartRef = (id: string) => graphic('chart', `<c:chart r:id="${id}"/>`)
const picture = (attrs: string) => graphic('picture', `<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="foto.png"/></pic:nvPicPr><pic:blipFill><a:blip ${attrs}/></pic:blipFill></pic:pic>`)
const pts = (values: Array<string | number>) => values.map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('')
const str = (values: string[], ref = 'Plan1!$A$1') => `<c:strRef><c:f>${ref}</c:f><c:strCache>${pts(values)}</c:strCache></c:strRef>`
const num = (values: Array<string | number>, format = 'General', ref = 'Plan1!$B$2:$B$3') => `<c:numRef><c:f>${ref}</c:f><c:numCache><c:formatCode>${format}</c:formatCode>${pts(values)}</c:numCache></c:numRef>`
const ser = (name: string, cat: string, val: string) => `<c:ser><c:tx>${str([name])}</c:tx><c:cat>${cat}</c:cat><c:val>${val}</c:val></c:ser>`
const chart = (plots: string, title = '<c:title><c:tx><c:rich><a:p><a:r><a:t>Vendas por </a:t></a:r><a:r><a:t>mês</a:t></a:r></a:p></c:rich></c:tx></c:title>') =>
  `<c:chartSpace ${NS}><c:chart>${title}<c:plotArea>${plots}</c:plotArea></c:chart></c:chartSpace>`
const bars = (series: string, extra = '<c:grouping val="clustered"/>') => `<c:barChart><c:barDir val="col"/>${extra}${series}</c:barChart>`
const simple = chart(bars(ser('2025', str(['jan', 'fev']), num([10, 12.5])) + ser('2026', str(['jan', 'fev']), num(['#N/A', 7]))))
const data = { kind: 'chart', title: 'Vendas por mês', type: 'column', series: [
  { name: '2025', categories: ['jan', 'fev'], values: [10, 12.5] }, { name: '2026', values: [null, 7] }] }

it('describes the charts, pictures, diagrams and OLE objects of DOCX paragraphs and cells without changing their text', async () => {
  const links = [rel('c', 'chart', 'charts/chart1.xml'), rel('i', 'image', 'media/image1.jpg'), rel('l', 'image', 'https://exemplo.test/segredo.png', true), rel('d', 'diagramData', 'diagrams/data1.xml')]
  const parts = {
    'word/charts/chart1.xml': simple, 'word/media/image1.jpg': 'jpg',
    'word/diagrams/data1.xml': `<dgm:dataModel ${NS}><dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>Início</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt><dgm:t><a:p><a:r><a:t>Fim</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`
  }
  const body = (draw: (xml: string) => string) => p(run('antes ') + draw(inline(chartRef('c'), 'id="1" name="Gráfico 1" descr="Barras"')) + draw(inline(picture('r:embed="i"'), 'id="2" name="Foto" title="Equipe"')) + run('depois')) +
    `<w:tbl><w:tr><w:tc>${p(run('célula') + draw(inline(picture('r:link="l"'))))}</w:tc></w:tr></w:tbl>` +
    p(draw(inline(graphic('diagram', '<dgm:relIds r:dm="d"/>'))) + draw('<w:r><w:object><v:shape><v:imagedata r:id="i"/></v:shape><o:OLEObject ProgID="Excel.Sheet.12" r:id="x"/></w:object></w:r>')) +
    p(draw(`<w:del>${inline(chartRef('c'))}</w:del>`) + run('fim')) +
    p(draw(`<w:r><mc:AlternateContent><mc:Choice Requires="wpg">${inline(`<a:graphic><a:graphicData uri="g"><w:g><pic:pic><pic:nvPicPr><pic:cNvPr id="3" name="No grupo"/></pic:nvPicPr></pic:pic></w:g></a:graphicData></a:graphic>`)}</mc:Choice><mc:Fallback><w:pict><v:shape><v:imagedata r:id="i"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`)) +
    p(draw('<w:r><w:pict><v:shape alt="Selo"><v:imagedata r:id="i" o:title="selo"/></v:shape></w:pict></w:r>'))
  const units = await read(docx(body(xml => xml), links, parts))
  expect(units.map(unit => unit.found?.objects)).toEqual([
    [{ ...data, description: 'Barras' }, { kind: 'image', name: 'Foto', description: 'Equipe', format: 'jpeg' }],
    [{ kind: 'image', name: 'Objeto 1', linked: true }],
    [{ kind: 'diagram', name: 'Objeto 1', text: ['Início', 'Fim'] }, { kind: 'object', name: 'Excel.Sheet.12' }],
    undefined, [{ kind: 'image', name: 'No grupo' }], [{ kind: 'image', name: 'selo', description: 'Selo', format: 'jpeg' }]
  ])
  expect(JSON.stringify(units)).not.toContain('exemplo.test')
  const plain = await read(docx(body(() => ''), links, parts))
  expect(units.map(({ anchor, text }) => ({ anchor, text }))).toEqual(plain)
  expect(plain[0]).toEqual({ anchor: 'p:1', text: 'antes depois' })
  // What decides whether the file opens reads no objects.
  expect(await read(docx(body(xml => xml), links, parts), 'docx', true)).toEqual(plain)
})

const frame = (inner: string, name = 'Quadro') => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="${name}"/></p:nvGraphicFramePr>${inner}</p:graphicFrame>`
it('describes the objects of a PPTX slide, in groups too, and leaves tables as text', async () => {
  const cell = '<a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>na tabela</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>'
  const tree = frame(chartRef('c')) + `<p:grpSp><p:pic><p:nvPicPr><p:cNvPr id="4" name="Logo" descr="Marca"/></p:nvPicPr><p:blipFill><a:blip r:embed="i"/></p:blipFill></p:pic></p:grpSp>` +
    frame(graphic('table', cell)) + frame(graphic('ole', '<mc:AlternateContent><mc:Choice><p:oleObj progId="Word.Document.12"/></mc:Choice><mc:Fallback><p:oleObj><p:pic/></p:oleObj></mc:Fallback></mc:AlternateContent>'), 'Anexo')
  const combo = chart(bars(ser('Meta', num([45292, 45323], 'mmm/yy'), num([1, 2])), '<c:grouping val="percentStacked"/>') + `<c:lineChart>${ser('Real', num([45292, 45323], 'mmm/yy'), num([3, 4]))}</c:lineChart>`, '')
  const [slide] = await read(pptx(tree, [rel('c', 'chart', '../charts/c.xml'), rel('i', 'image', '../media/a.png')], { 'ppt/charts/c.xml': combo, 'ppt/media/a.png': 'png' }), 'pptx')
  expect(slide).toEqual({ anchor: 'slide:1', text: 'na tabela', found: { objects: [
    { kind: 'chart', type: 'combo', series: [{ name: 'Meta', type: 'column', grouping: 'percent', categories: ['2024-01-01', '2024-02-01'], values: [1, 2] }, { name: 'Real', type: 'line', values: [3, 4] }] },
    { kind: 'image', name: 'Logo', description: 'Marca', format: 'png' }, { kind: 'object', name: 'Anexo' }
  ] } })
})

it('says the x of a scatter chart and marks a chart without saved values', async () => {
  const scatter = chart(`<c:scatterChart><c:ser><c:xVal>${num([1.5, 2])}</c:xVal><c:yVal>${num([3, 4])}</c:yVal></c:ser></c:scatterChart>`, '')
  const empty = chart(bars('<c:ser><c:tx><c:v>Só nome</c:v></c:tx><c:val><c:numRef><c:f>A1:A2</c:f></c:numRef></c:val></c:ser>', '<c:grouping val="stacked"/>'), '<c:title/>')
  const links = [rel('a', 'chart', 'a.xml'), rel('b', 'chart', 'b.xml')]
  expect((await objects(docx(p(inline(chartRef('a')) + inline(chartRef('b'))), links, { 'word/a.xml': scatter, 'word/b.xml': empty })))?.objects).toEqual([
    { kind: 'chart', type: 'scatter', series: [{ values: [3, 4], x: [1.5, 2] }] },
    { kind: 'chart', title: 'Só nome', type: 'column', grouping: 'stacked', series: [{ name: 'Só nome' }], cached: false }
  ])
})

const unread = { kind: 'chart', type: 'other', series: [], cached: false }
it.each([
  ['external', rel('c', 'chart', 'https://exemplo.test/c.xml', true), simple],
  ['outside the package', rel('c', 'chart', '../../../c.xml'), simple],
  ['of another kind', rel('c', 'image', 'c.xml'), simple],
  ['missing', rel('c', 'chart', 'nada.xml'), simple],
  ['to a part that is not a chart', rel('c', 'chart', 'document.xml'), simple],
  ['to a chart with a DTD', rel('c', 'chart', 'c.xml'), '<!DOCTYPE c [<!ENTITY a "b">]>' + simple],
  ['to broken XML', rel('c', 'chart', 'c.xml'), '<c:chartSpace']
])('keeps the text and says only that there is a chart when its relationship is %s', async (_, link, part) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(read(docx(p(run('texto') + inline(chartRef('c'))), [link], { 'word/c.xml': part }))).resolves.toEqual([{ anchor: 'p:1', text: 'texto', found: { objects: [unread] } }])
})

it('reads at most 1 MiB of a part and 4 MiB of a document for objects, keeping all of the text', async () => {
  const heavy = (size: number) => simple.replace('<c:chart>', `<!--${'x'.repeat(size)}--><c:chart>`)
  const names = Array.from({ length: 7 }, (_, i) => `c${i}`), size = 900 * 1024
  const parts = Object.fromEntries([...names.map(name => [`word/${name}.xml`, heavy(size)]), ['word/big.xml', heavy(1024 * 1024)]])
  const units = await read(docx(['big', ...names].map(name => p(run(name) + inline(chartRef(name)))).join(''), ['big', ...names].map(name => rel(name, 'chart', name + '.xml')), parts))
  expect(units.map(unit => unit.text)).toEqual(['big', ...names])
  const over = { ...unread, truncated: true }
  expect(units.map(unit => unit.found!.objects[0])).toEqual([over, data, data, data, data, over, over, over])
}, 30000)

it('does not spend the time of the text on objects: late in a slice they are left out and said to be', async () => {
  const parts = docx(p(run('um') + inline(chartRef('c'))) + p(run('dois')), [rel('c', 'chart', 'c.xml')], { 'word/c.xml': simple })
  await expect(read(parts, 'docx', false, { start: performance.now() - 1001, objects: 0 })).resolves.toEqual([
    { anchor: 'p:1', text: 'um', found: { objects: [], truncated: true } }, { anchor: 'p:2', text: 'dois' }
  ])
  // Looking for objects stops by the clock too, inside one huge paragraph without any.
  const [long] = await read(docx(p(run('x').repeat(2000))), 'docx', false, { start: performance.now() - 1001, objects: 0 })
  expect(long).toEqual({ anchor: 'p:1', text: 'x'.repeat(2000), found: { objects: [], truncated: true } })
  const clock = fresh()
  await read(parts, 'docx', false, clock)
  expect(clock.objects).toBeGreaterThan(0)
})

it('ends a slice after objects or a long step, so that the next text has a whole deadline', async () => {
  const clock = newClock(), starts: number[] = []
  async function* source(): AsyncGenerator<Fragment> {
    for (let i = 0; i < 4; i++) {
      starts.push(clock.start)
      if (i === 1) clock.objects += 51
      if (i === 2) clock.start -= 501
      yield { text: String(i), end: true }
    }
  }
  const next = slicer(source, clock), taken: string[][] = []
  for (let i = 0; i < 5; i++) {
    const slice = await next()
    if ('error' in slice) throw new Error(slice.error)
    taken.push(slice.fragments.map(fragment => fragment.text))
    if (slice.done) break
  }
  expect(taken).toEqual([['0', '1'], ['2'], ['3']])
  expect(starts[2]).toBeGreaterThanOrEqual(starts[1])
  expect(clock.objects).toBe(0)
})

it('reads a number format of millions of brackets at once', async () => {
  const hostile = chart(bars(ser('S', num([1, 2], '['.repeat(900_000)), num([1, 2]))))
  const began = performance.now()
  expect((await objects(docx(p(inline(chartRef('c'))), [rel('c', 'chart', 'c.xml')], { 'word/c.xml': hostile })))?.objects[0]).toMatchObject({ series: [{ categories: ['1', '2'], values: [1, 2] }] })
  expect(performance.now() - began).toBeLessThan(3000)
}, 60000)

it('cuts thousands of charts, huge series and long texts to the room of an item, and says so', async () => {
  const long = 'é😀'.repeat(400), many = Array.from({ length: 1000 }, (_, i) => i * 1.123456)
  const huge = chart(bars(Array.from({ length: 4 }, (_, i) => ser(`S${i}`, str(many.map(value => `categoria ${value}`)), num(many))).join('') + Array.from({ length: 60 }, () => ser(long, str([long]), num([1]))).join('')))
  const links = [rel('h', 'chart', 'h.xml'), rel('c', 'chart', 'c.xml')], parts = { 'word/h.xml': huge, 'word/c.xml': simple }
  const [first, next, images] = await read(docx(p(run('a') + inline(chartRef('h')).repeat(3000)) + p(inline(chartRef('h')) + inline(chartRef('c'))) + p(inline(picture('')).repeat(3000)), links, parts))
  for (const { found } of [first, next, images]) expect(fileObjectBytes(found!.objects)).toBeLessThanOrEqual(FILE_OBJECTS_BYTES)
  expect(first.found!.truncated).toBe(true)
  const [cut, whole] = next.found!.objects
  if (cut.kind !== 'chart') throw new Error('missing chart')
  expect(cut.truncated).toBe(true)
  expect(cut.series.length).toBeGreaterThan(0)
  expect(whole).toEqual(data)
  expect(next.found!.truncated).toBeUndefined()
  expect(images.found!.objects).toHaveLength(FILE_OBJECTS)
  expect(images.found!.truncated).toBe(true)
}, 30000)

it('bounds the objects of the whole document and still reads all of its text', async () => {
  const count = 3000, values = Array.from({ length: 400 }, (_, i) => i / 3)
  const units = await read(docx(p(run('x') + inline(chartRef('c'))).repeat(count), [rel('c', 'chart', 'c.xml')], { 'word/c.xml': chart(bars(ser('S', str(['a']), num(values)))) }))
  expect(units).toHaveLength(count)
  expect(units.every(unit => unit.text === 'x' && unit.found)).toBe(true)
  expect(units.reduce((sum, unit) => sum + fileObjectBytes(unit.found!.objects), 0)).toBeLessThanOrEqual(FILE_EXTRACT_OBJECT_BYTES + 2 * count)
  expect(units.at(-1)!.found).toEqual({ objects: [], truncated: true })
}, 30000)

async function sheets(bytes: Uint8Array<ArrayBuffer>, validationOnly = false) {
  const values: XlsxSheet[] = []
  let text = ''
  for await (const fragment of xlsx(bytes, validationOnly, undefined, fresh())) {
    text += fragment.text
    if (fragment.end) { values.push(XlsxSheet.parse(JSON.parse(text))); text = '' }
  }
  return values
}
const corner = (name: string, column: number, row: number) => `<xdr:${name}><xdr:col>${column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${name}>`
const sheetFrame = (id: string) => `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="1" name="Gráfico"/></xdr:nvGraphicFramePr>${chartRef(id)}</xdr:graphicFrame>`
const book = (drawing: string, link = rel('d', 'drawing', '../drawings/d.xml')): Parts => ({
  '[Content_Types].xml': types({ 'xl/book.xml': 'spreadsheetml.sheet.main', 'xl/worksheets/s.xml': 'spreadsheetml.worksheet', 'xl/chartsheets/c.xml': 'spreadsheetml.chartsheet' }),
  '_rels/.rels': rels(rel('a', 'officeDocument', 'xl/book.xml')),
  'xl/_rels/book.xml.rels': rels(rel('s', 'worksheet', 'worksheets/s.xml'), rel('c', 'chartsheet', 'chartsheets/c.xml')),
  'xl/book.xml': `<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="Dados" sheetId="1" r:id="s"/><sheet name="Só gráfico" sheetId="2" r:id="c"/></sheets></workbook>`,
  'xl/worksheets/s.xml': `<worksheet xmlns="${S}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="d"/></worksheet>`,
  'xl/chartsheets/c.xml': `<chartsheet xmlns="${S}" xmlns:r="${R}"><drawing r:id="d"/></chartsheet>`,
  'xl/worksheets/_rels/s.xml.rels': rels(link),
  'xl/chartsheets/_rels/c.xml.rels': rels(rel('d', 'drawing', '../drawings/only.xml')),
  'xl/drawings/d.xml': `<xdr:wsDr ${NS}>${drawing}</xdr:wsDr>`,
  'xl/drawings/_rels/d.xml.rels': rels(rel('c', 'chart', '../charts/c.xml'), rel('i', 'image', '../media/a.png')),
  'xl/drawings/only.xml': `<xdr:wsDr ${NS}><xdr:absoluteAnchor>${sheetFrame('c')}</xdr:absoluteAnchor></xdr:wsDr>`,
  'xl/drawings/_rels/only.xml.rels': rels(rel('c', 'chart', '../charts/big.xml')),
  'xl/charts/c.xml': chart(bars(ser('2025', str(['jan', 'fev'], "'Dados'!$A$2:$A$3"), num([10, 12.5])))),
  'xl/charts/big.xml': chart(`<c:pieChart>${ser('Partes', str(['a']), num(Array.from({ length: 100 }, (_, i) => i)))}</c:pieChart>`, ''),
  'xl/media/a.png': 'png'
})

it('lists the charts and pictures of XLSX sheets and chart sheets with their cells and references', async () => {
  const bytes = zip(book(`<xdr:twoCellAnchor>${corner('from', 1, 17)}${corner('to', 7, 35)}${sheetFrame('c')}</xdr:twoCellAnchor>` +
    `<xdr:oneCellAnchor>${corner('from', 27, 0)}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo" descr="Marca"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="i"/></xdr:blipFill></xdr:pic></xdr:oneCellAnchor>`))
  const refs = { nameRef: 'Plan1!$A$1', categoriesRef: "'Dados'!$A$2:$A$3", valuesRef: 'Plan1!$B$2:$B$3' }
  await expect(sheets(bytes)).resolves.toEqual([
    { name: 'Dados', dimension: 'A1', rows: 1, columns: 1, objects: [
      { kind: 'chart', title: 'Vendas por mês', type: 'column', anchor: 'B18:H36', series: [{ name: '2025', categories: ['jan', 'fev'], values: [10, 12.5], ...refs }] },
      { kind: 'image', name: 'Logo', description: 'Marca', format: 'png', anchor: 'AB1' }
    ] },
    // Too many saved values to repeat: the references say where they are.
    { name: 'Só gráfico', dimension: null, rows: 0, columns: 0, objects: [{ kind: 'chart', type: 'pie', series: [{ name: 'Partes', ...refs, categoriesRef: 'Plan1!$A$1' }] }] }
  ])
  await expect(sheets(bytes, true)).resolves.toEqual([])
})

it('gives only references to the workbook itself, and says when a series points out of it', async () => {
  const own = ["'Dados (1), d''água'!$A$1:$B$2", 'Plan1!$A:$A', "(Plan1!$A$1,'Outra aba'!$B$2:$B$9)", 'Vendas_2026', 'Plan1!Total']
  const others = ["'C:\\Users\\x\\[b.xlsx]S'!A1", '[1]S!$A$1', "'https://exemplo.test/[b.xlsx]S'!$A$1", "'\\\\servidor\\pasta\\b.xlsx'!Nome", "(Plan1!$A$1,'[b.xlsx]S'!$A$1)", '['.repeat(100_000)]
  const written = [...own, ...others, '#REF!'].map(ref => `<c:ser><c:val>${num([1], 'General', ref)}</c:val></c:ser>`).join('')
  const [sheet] = await sheets(zip({ ...book(`<xdr:oneCellAnchor>${corner('from', 0, 0)}${sheetFrame('c')}</xdr:oneCellAnchor>`), 'xl/charts/c.xml': chart(bars(written)) }))
  const [found] = sheet.objects!
  if (found.kind !== 'chart') throw new Error('missing chart')
  expect(found.series).toEqual([...own.map(valuesRef => ({ values: [1], valuesRef })), ...others.map(() => ({ values: [1], external: true })), { values: [1] }])
})

it('reads the relationships of a drawing shared by many sheets once, within the budget', async () => {
  const count = 150, parts = book(`<xdr:oneCellAnchor>${corner('from', 0, 0)}${sheetFrame('c')}</xdr:oneCellAnchor>`)
  const list = Array.from({ length: count }, (_, i) => i)
  parts['[Content_Types].xml'] = types({ 'xl/book.xml': 'spreadsheetml.sheet.main', ...Object.fromEntries(list.map(i => [`xl/worksheets/s${i}.xml`, 'spreadsheetml.worksheet'])) })
  parts['xl/_rels/book.xml.rels'] = rels(...list.map(i => rel(`s${i}`, 'worksheet', `worksheets/s${i}.xml`)))
  parts['xl/book.xml'] = `<workbook xmlns="${S}" xmlns:r="${R}"><sheets>${list.map(i => `<sheet name="A${i}" sheetId="${i + 1}" r:id="s${i}"/>`).join('')}</sheets></workbook>`
  for (const i of list) {
    parts[`xl/worksheets/s${i}.xml`] = parts['xl/worksheets/s.xml']
    parts[`xl/worksheets/_rels/s${i}.xml.rels`] = parts['xl/worksheets/_rels/s.xml.rels']
  }
  const shared = 'xl/drawings/_rels/d.xml.rels', small = parts[shared]
  const spy = vi.spyOn(OfficeZip.prototype, 'xml')
  try {
    expect((await sheets(zip(parts))).every(sheet => sheet.objects?.length === 1)).toBe(true)
    expect(spy.mock.calls.filter(([path]) => path === shared)).toHaveLength(1)
    spy.mockClear()
    // Above one part's limit it is not read at all, and each sheet says that something was left out.
    parts[shared] = small.replace('<Relationship ', `<!--${'x'.repeat(2 * 1024 * 1024)}--><Relationship `)
    expect((await sheets(zip(parts))).every(sheet => sheet.objects?.length === 0 && sheet.objectsTruncated)).toBe(true)
    expect(spy.mock.calls.filter(([path]) => path === shared)).toHaveLength(0)
  } finally { spy.mockRestore() }
}, 30000)

it.each([
  ['external', rel('d', 'drawing', 'https://exemplo.test/d.xml', true)], ['outside the package', rel('d', 'drawing', '../../../d.xml')], ['missing', rel('d', 'drawing', 'nada.xml')], ['not a drawing', rel('d', 'drawing', 's.xml')]
])('reads the sheet without objects when its drawing is %s', async (_, link) => {
  expect((await sheets(zip(book('', link))))[0]).toEqual({ name: 'Dados', dimension: 'A1', rows: 1, columns: 1 })
})
