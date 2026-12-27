import { describe, expect, it } from 'vitest'
import { DOMParser as XmlParser } from '@xmldom/xmldom'
import { autoNumber, readDeck, type Shape } from './pptx'
import { colorOf } from './theme'
import { chartLines, child, graphicLines, resolvePart, type Parts } from './ooxml'
import { rewriteWord } from './docx-xml'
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
const slideXml = (tree: string, show = '') => `<p:sld ${NS}${show}><p:cSld><p:spTree>${tree}</p:spTree></p:cSld></p:sld>`
const parts = (files: Record<string, string>): Parts => ({ has: name => name in files, text: async name => files[name] })

// Slide order is the presentation's list, not the file names: slide2.xml is shown first.
const deck = parts({
  '_rels/.rels': rels(['r1', 'officeDocument', 'ppt/presentation.xml']),
  'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rB"/><p:sldId id="257" r:id="rA"/></p:sldIdLst></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': rels(['rA', 'slide', 'slides/slide1.xml'], ['rB', 'slide', '/ppt/slides/slide2.xml']),
  'ppt/slides/slide2.xml': slideXml(shape(para('Abertura'), 'type="ctrTitle"') + `<p:grpSp>${shape(para('Dentro do grupo') + para('Nível dois', 1))}</p:grpSp>` + shape(para('7'), 'type="sldNum"') +
    '<p:pic/><p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>' +
    '<p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr><a:tc><a:txBody>' + para('A1') + '</a:txBody></a:tc><a:tc><a:txBody>' + para('B1') + '</a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'),
  'ppt/slides/_rels/slide2.xml.rels': rels(['n', 'notesSlide', '../notesSlides/notesSlide9.xml']),
  'ppt/notesSlides/notesSlide9.xml': `<p:notes ${NS}><p:cSld><p:spTree>${shape(para('imagem do slide'), 'type="sldImg"')}${shape(para('Falar devagar') + `<a:p><a:r><a:t>linha</a:t></a:r><a:br/><a:r><a:t>quebrada</a:t></a:r></a:p>`, 'type="body" idx="1"')}${shape(para('3'), 'type="sldNum"')}</p:spTree></p:cSld></p:notes>`,
  'ppt/slides/slide1.xml': slideXml(shape(para('Resumo'), undefined, 'Título 1') + shape(para('Sem placeholder')), ' show="0"')
})

describe('PPTX slides (F3, E2)', () => {
  it('follows the presentation order, with titles, groups, tables, notes and what is left out', async () => {
    const { slides: [first, second] } = await readDeck(deck, parse)
    expect(first).toMatchObject({ number: 1, hidden: false, title: 'Abertura', pictures: 1, graphics: 1, notes: ['Falar devagar', 'linha\nquebrada'] })
    const words = (shape: Shape): string[] => [...(shape.text?.paragraphs.map(p => p.runs.map(run => run.text).join('')) ?? []), ...(shape.children ?? []).flatMap(words), ...(shape.table?.rows.flatMap(row => row.cells.map(cell => cell.text.paragraphs[0].runs[0].text)) ?? [])]
    expect(first.shapes.flatMap(words)).toEqual(['Abertura', 'Dentro do grupo', 'Nível dois', '7', 'A1', 'B1'])
    expect(second).toMatchObject({ number: 2, hidden: true, title: 'Resumo', notes: [] })
    expect(second.shapes.flatMap(words)).toEqual(['Resumo', 'Sem placeholder'])
  })
  it('refuses a package without a presentation and resolves part paths', async () => {
    await expect(readDeck(parts({ '_rels/.rels': rels() }), parse)).rejects.toThrow('invalid_document')
    expect(resolvePart('../media/a.png', 'ppt/slides/slide1.xml')).toBe('ppt/media/a.png')
    expect(resolvePart('/ppt/x.xml', 'ppt/slides/slide1.xml')).toBe('ppt/x.xml')
    expect(resolvePart('../../../x', 'ppt/a.xml')).toBeNull()
  })
  it('says what the text view does not show', () => {
    expect(leftOut({ pictures: 2, graphics: 1 })).toBe('Neste slide: 2 imagens não desenhadas, 1 gráfico ou objeto mostrado como texto.')
    expect(leftOut({ pictures: 0, graphics: 0 })).toBe('')
  })
  it('takes position, style, colors, background and decoration from the layout and the master', async () => {
    const xfrm = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/></a:xfrm>`
    const placed = (ph: string, props: string, text = '') => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x"/><p:cNvSpPr/><p:nvPr>${ph && `<p:ph ${ph}/>`}</p:nvPr></p:nvSpPr><p:spPr>${props}</p:spPr><p:txBody><a:bodyPr/>${text}</p:txBody></p:sp>`
    const { slides: [slide], width } = await readDeck(parts({
      '_rels/.rels': rels(['r1', 'officeDocument', 'ppt/presentation.xml']),
      'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rA"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': rels(['rA', 'slide', 'slides/s.xml']),
      'ppt/slides/s.xml': slideXml(placed('type="title"', '', para('Oi')) + `<p:grpSp><p:nvGrpSpPr/><p:grpSpPr><a:xfrm><a:off x="952500" y="0"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="952500" cy="952500"/></a:xfrm></p:grpSpPr>${placed('', xfrm(10, 10, 20, 20), para('Dentro'))}</p:grpSp>`),
      'ppt/slides/_rels/s.xml.rels': rels(['l', 'slideLayout', '../l.xml']),
      'ppt/l.xml': `<p:sldLayout ${NS}><p:cSld><p:spTree>${placed('type="title"', xfrm(5, 6, 700, 80))}</p:spTree></p:cSld></p:sldLayout>`,
      'ppt/_rels/l.xml.rels': rels(['m', 'slideMaster', 'm.xml']),
      'ppt/m.xml': `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg><p:spTree>${placed('', xfrm(0, 0, 9, 9), para('Marca'))}${placed('type="title"', '', para('Modelo'))}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`,
      'ppt/_rels/m.xml.rels': rels(['t', 'theme', 't.xml']),
      'ppt/t.xml': `<a:theme ${NS}><a:themeElements><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:srgbClr val="FAFAFA"/></a:lt1><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`
    }), parse)
    expect(width).toBe(960)
    expect(slide.background).toEqual({ css: 'rgb(250 250 250)' })
    expect(slide.decoration.map(shape => shape.text?.paragraphs[0].runs[0].text)).toEqual(['Marca'])
    expect(slide.shapes[0].box).toMatchObject({ x: 5, y: 6, width: 700, height: 80 })
    expect(slide.shapes[0].text!.paragraphs[0]).toMatchObject({ align: 'center', runs: [{ text: 'Oi', bold: true, color: 'rgb(255 0 0)' }] })
    expect(slide.shapes[0].text!.paragraphs[0].runs[0].size).toBeCloseTo(58.67)
    expect(slide.shapes[1].children![0].box).toMatchObject({ x: 20, y: 10, width: 40, height: 20 })
  })
  it('numbers lists and changes colors', () => {
    expect([autoNumber('arabicPeriod', 3), autoNumber('alphaLcParenR', 27), autoNumber('romanUcPeriod', 14)]).toEqual(['3.', 'aa)', 'XIV.'])
    const theme = { colors: new Map([['accent1', '4472C4']]), map: new Map<string, string>(), fonts: {} }
    const fill = (inner: string) => parse(`<a:solidFill ${NS}>${inner}</a:solidFill>`).documentElement
    expect(colorOf(fill('<a:schemeClr val="accent1"/>'), theme)).toBe('rgb(68 114 196)')
    expect(colorOf(fill('<a:srgbClr val="000000"><a:lumMod val="50000"/><a:lumOff val="50000"/><a:alpha val="40000"/></a:srgbClr>'), theme)).toBe('rgb(128 128 128 / 0.4)')
  })
  it('draws preset and custom geometry at its drawn size, with the text place, line ends and shaded fills', async () => {
    const sized = (props: string, w = 200, h = 100, flip = '') => `<p:spPr><a:xfrm${flip}><a:off x="0" y="0"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/></a:xfrm>${props}</p:spPr>`
    const preset = (name: string, guides = '') => `<a:prstGeom prst="${name}"><a:avLst>${guides}</a:avLst></a:prstGeom>`, red = '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>'
    const sp = (props: string, text = '') => `<p:sp>${props}<p:txBody><a:bodyPr/>${text}</p:txBody></p:sp>`
    const line = '<a:ln w="38100"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>'
    const custom = `<a:custGeom><a:avLst/><a:gdLst><a:gd name="half" fmla="*/ w 1 2"/></a:gdLst><a:rect l="0" t="0" r="half" b="b"/><a:pathLst><a:path><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="half" y="b"/></a:lnTo><a:close/></a:path><a:path w="10" h="10" fill="none"><a:moveTo><a:pt x="0" y="5"/></a:moveTo><a:lnTo><a:pt x="10" y="5"/></a:lnTo></a:path></a:pathLst></a:custGeom>`
    const { slides: [slide] } = await readDeck(bare('<p:sldId r:id="a"/>', { 'ppt/s.xml': slideXml(
      sp(sized(preset('rightArrow') + red, 200, 100, ' flipH="1"'), para('Seta')) + sp(sized(preset('can') + red)) + sp(sized(custom + red), para('x')) + sp(sized(preset('naoExiste') + red)) + sp(sized(preset('constructor') + red)) +
      `<p:cxnSp>${sized(preset('bentConnector3', '<a:gd name="adj1" fmla="val 25000"/>') + line)}</p:cxnSp>` +
      `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="952500"/></a:xfrm></p:grpSpPr>${sp(sized(preset('roundRect', '<a:gd name="adj" fmla="val 10000"/>') + red))}</p:grpSp>`
    ) }, rels(['a', 'slide', 's.xml'])), parse)
    const [arrow, can, free, unknown, hostile, connector, group] = slide.shapes, pathsOf = (shape: Shape) => shape.outline === 'rect' ? [] : shape.outline.paths
    expect(pathsOf(arrow)).toEqual([{ d: 'M0,25L150,25L150,0L200,50L150,100L150,75L0,75Z', fill: 'norm', stroke: true }])
    expect(arrow.textBox).toEqual({ left: 25, top: 25, right: 200, bottom: 75 })
    expect(pathsOf(can).map(path => [path.fill, path.stroke])).toEqual([['norm', false], ['lighten', false], ['none', true]])
    expect(pathsOf(free).map(path => path.d)).toEqual(['M0,0L100,100Z', 'M0,50L200,50'])
    expect(free.textBox).toEqual({ left: 0, top: 0, right: 100, bottom: 100 })
    expect([unknown.outline, hostile.outline]).toEqual(['rect', 'rect'])
    // 4 px wide: the head is 12 by 12 and ends at the corner, the line stops inside it.
    expect(pathsOf(connector)).toEqual([{ d: 'M0,0L50,0L50,100L200,100', line: 'M0,0L50,0L50,100L190.4,100', heads: 'M200,100L188,106L188,94Z', fill: 'none', stroke: true }])
    // A group twice as wide: corners stay round.
    expect(group.children![0].box.width).toBe(400)
    expect(pathsOf(group.children![0])[0].d).toMatch(/^M0,10C0,4\.48 4\.48,0 10,0L390,0/)
  })
  it('ends for any list number and keeps its text short', () => {
    for (const type of ['alphaLcPeriod', 'romanUcPeriod', 'arabicPeriod']) for (const at of [2e9, 1e300, Infinity, NaN, -5, 0]) expect(autoNumber(type, at).length).toBeLessThan(60)
  })
  const bare = (slides: string, files: Record<string, string>, slideRels: string) => parts({
    '_rels/.rels': rels(['r1', 'officeDocument', 'ppt/p.xml']), 'ppt/p.xml': `<p:presentation ${NS}><p:sldIdLst>${slides}</p:sldIdLst></p:presentation>`, 'ppt/_rels/p.xml.rels': slideRels, ...files
  })
  it('refuses a deck that lists the same slide twice, also through another relationship', async () => {
    const file = bare('<p:sldId r:id="a"/><p:sldId r:id="b"/>', { 'ppt/s.xml': slideXml('') }, rels(['a', 'slide', 's.xml'], ['b', 'slide', './s.xml']))
    await expect(readDeck(file, parse)).rejects.toThrow('invalid_document')
  })
  it('stops a deck whose master repeats a heavy drawing on every slide, and says so', async () => {
    const count = 100, files: Record<string, string> = {
      'ppt/l.xml': `<p:sldLayout ${NS}><p:cSld><p:spTree>${shape(para('x'.repeat(1_000_000)))}</p:spTree></p:cSld></p:sldLayout>`
    }
    for (let i = 0; i < count; i++) { files[`ppt/s${i}.xml`] = slideXml(shape(para('Oi'))); files[`ppt/_rels/s${i}.xml.rels`] = rels(['l', 'slideLayout', 'l.xml']) }
    const ids = Array.from({ length: count }, (_, i) => i)
    const deck = await readDeck(bare(ids.map(i => `<p:sldId r:id="r${i}"/>`).join(''), files, rels(...ids.map((i): [string, string, string] => [`r${i}`, 'slide', `s${i}.xml`]))), parse)
    expect(deck).toMatchObject({ total: count, cut: true })
    expect(deck.slides.length).toBeLessThan(10)
  })
  it('reads a repeated chart once and stops repeating its text', async () => {
    let reads = 0
    const files: Record<string, string> = { 'c.xml': `<c:chartSpace xmlns:c="c"><c:chart><c:ser><c:tx><c:v>${'n'.repeat(50_000)}</c:v></c:tx></c:ser></c:chart></c:chartSpace>` }
    const source: Parts = { has: name => name in files, text: async name => { reads++; return files[name] } }
    const frame = parse(`<a:graphic ${NS}><a:graphicData><c:chart xmlns:c="c" r:id="c"/></a:graphicData></a:graphic>`).documentElement
    let chars = 0
    for (let i = 0; i < 500; i++) chars += (await graphicLines(source, parse, [{ id: 'c', type: 'x/chart', target: 'c.xml', external: false }], 'd.xml', frame))!.join('').length
    expect(reads).toBe(1)
    expect(chars).toBeLessThan(1_100_000)
  })
  it('says a chart as the values saved for it', () => {
    const cache = (name: string, ...values: string[]) => `<c:${name}><c:strRef><c:strCache>${values.map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:${name}>`
    const root = parse(`<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Vendas</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser>${cache('tx', '2026')}${cache('cat', 'Jan', 'Fev')}${cache('val', '10.5', '1200')}</c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`).documentElement
    expect(chartLines(root)).toEqual(['Gráfico: Vendas', '2026: Jan = 10,5; Fev = 1.200'])
  })
})

describe('DOCX units (F3)', () => {
  it('numbers body paragraphs as p:N and tables depth first as the extractor does', () => {
    const nested = { type: 'table', children: [{ type: 'row', children: [{ type: 'cell', children: [{ type: 'paragraph' }, { type: 'table', children: [] }] }] }] }
    const body = [{ type: 'paragraph' }, nested, { type: 'paragraph', className: 'x' }, { type: 'table', children: [] }, { type: 'altChunk' }]
    expect(tagBlocks(body)).toEqual({ paragraphs: 2, tables: 3 })
    expect(body.map(block => (block as { className?: string }).className)).toEqual(['stcore-p-1', 'stcore-t-1', 'x stcore-p-2', 'stcore-t-3', undefined])
  })
  it('drops the marks Google Docs puts around its objects, and no other private character', () => {
    const run = (text: string, id = '00000000') => `<w:r w:rsidDel="${id}"><w:t>${text}</w:t></w:r>`
    const root = parse(`<w:document xmlns:w="w"><w:body><w:p>${run('\uec03')}${run('def')}</w:p><w:p>${run('\uec02')}</w:p><w:p>${run('\uec03', '00A1')}${run('\uf0b7')}${run('a\uec03')}<w:r><w:t>\uec03</w:t></w:r></w:p></w:body></w:document>`).documentElement
    rewriteWord(root, new Map())
    expect(Array.from(root.getElementsByTagNameNS('*', 'p')).map(p => p.textContent)).toEqual(['def', '', '\uec03\uf0b7a\uec03\uec03'])
  })
  it('keeps what docx-preview drops: controls in tables, fields, moved text, text boxes and charts', () => {
    const root = parse(`<w:document xmlns:w="w" xmlns:v="v" xmlns:mc="mc"><w:body>
      <w:tbl><w:sdt><w:sdtContent><w:tr><w:tc><w:sdt><w:sdtContent><w:p>controle</w:p></w:sdtContent></w:sdt></w:tc></w:tr></w:sdtContent></w:sdt></w:tbl>
      <w:p><w:fldSimple><w:r>campo</w:r></w:fldSimple><w:moveTo><w:r>movido</w:r></w:moveTo></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing>descartado</w:drawing></mc:Choice><mc:Fallback><w:pict><v:group style="width:100pt;height:50pt;margin-left:10pt;position:absolute" coordsize="200,100" coordorigin="0,0"><v:roundrect style="left:20;top:10;width:100;height:40" fillcolor="#ff0000 [3204]"><v:textbox><w:txbxContent><w:p>caixa</w:p></w:txbxContent></v:textbox></v:roundrect></v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
      <w:p><w:r><w:drawing id="g"/></w:r></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing id="d"><inline><extent cx="9525" cy="9525"/><graphic><graphicData><chart/></graphicData></graphic></inline></w:drawing></mc:Choice><mc:Fallback>sem gráfico</mc:Fallback></mc:AlternateContent></w:r></w:p></w:body></w:document>`).documentElement
    const drawing = (id: string) => Array.from(root.getElementsByTagNameNS('*', 'drawing')).find(el => el.getAttribute('id') === id)!
    const drawn = drawing('d')
    rewriteWord(root, new Map<Element, string[] | string>([[drawing('g'), ['Gráfico: X', 'A: 1 = 2']], [drawn, 'stcore-chart-0']]))
    // A chart to draw keeps its place and size, with its mark as the picture docx-preview parses.
    expect((drawn.parentNode as Element).localName).toBe('r')
    expect(child(drawn, 'inline', 'extent')?.getAttribute('cx')).toBe('9525')
    expect(child(drawn, 'inline', 'graphic', 'graphicData', 'pic', 'blipFill', 'blip')?.getAttribute('embed')).toBe('stcore-chart-0')
    expect(root.textContent).not.toContain('sem gráfico')
    const body = child(root, 'body')!
    expect(child(body, 'tbl', 'tr', 'tc', 'p')?.textContent).toBe('controle')
    expect(child(body, 'p', 'r')?.textContent).toBe('campo')
    expect(child(body, 'p', 'ins')?.textContent).toBe('movido')
    const shape = root.getElementsByTagNameNS('*', 'shape')[0]
    expect(shape.getAttribute('style')).toBe('position:absolute;margin-left:20pt;margin-top:5pt;width:50pt;height:20pt')
    expect(child(shape, 'rect')?.getAttribute('fillcolor')).toBe('#ff0000')
    expect(child(shape, 'textbox', 'txbxContent', 'p')?.textContent).toBe('caixa')
    expect(root.textContent).not.toContain('descartado')
    expect(Array.from(root.getElementsByTagNameNS('*', 't')).map(t => t.textContent)).toEqual(['Gráfico: X', 'A: 1 = 2'])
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
