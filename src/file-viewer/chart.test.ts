import { describe, expect, it } from 'vitest'
import { DOMParser as XmlParser, DOMImplementation, XMLSerializer } from '@xmldom/xmldom'
import { accent, chartOf, entriesOf, MAX_POINTS, MAX_SERIES, MAX_SLICES, readChart, type Chart } from './chart'
import { fit, formatValue, textWidth, wrap } from './chart-text'
import { drawChart, niceTicks } from './chart-view'
import type { Parts } from './ooxml'
import { readDeck } from './pptx'
import { mapOf, type Theme } from './theme'
import { readObjects } from './xlsx-drawings'
import { chartsAsText } from './xlsx-view'

const parse = (text: string) => new XmlParser().parseFromString(text, 'application/xml') as unknown as Document
const page = new DOMImplementation().createDocument(null, null) as unknown as Document
const svg = (chart: Chart, width = 480, height = 300) => new XMLSerializer().serializeToString(drawChart(chart, width, height, page) as never)
const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const theme: Theme = { colors: new Map([['dk1', '000000'], ['lt1', 'FFFFFF'], ['accent1', '112233'], ['accent2', 'FF0000'], ['accent3', '00FF00']]), map: mapOf(undefined), fonts: { minor: 'Aptos' } }

type Value = number | string | null
const pts = (values: Value[]) => `<c:ptCount val="${values.length}"/>${values.map((value, i) => value === null ? '' : `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('')}`
const nums = (tag: string, values: Value[], format = 'General') => `<c:${tag}><c:numRef><c:f>x</c:f><c:numCache><c:formatCode>${format}</c:formatCode>${pts(values)}</c:numCache></c:numRef></c:${tag}>`
const words = (tag: string, values: Value[]) => `<c:${tag}><c:strRef><c:f>x</c:f><c:strCache>${pts(values)}</c:strCache></c:strRef></c:${tag}>`
const ser = (idx: number, name: string, inner: string) => `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/>${words('tx', [name])}${inner}</c:ser>`
const axes = (value = '', category = '') => `<c:catAx><c:axId val="1"/><c:scaling/><c:axPos val="b"/>${category}<c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:majorGridlines/>${value || '<c:scaling/>'}<c:crossAx val="1"/></c:valAx>`
const ids = '<c:axId val="1"/><c:axId val="2"/>'
const space = (plots: string, more = '', before = '') => `<c:chartSpace ${NS}><c:chart>${before}<c:plotArea>${plots}</c:plotArea>${more}</c:chart></c:chartSpace>`
const read = (plots: string, more = '', before = '') => readChart(parse(space(plots, more, before)).documentElement, theme)
const cats = words('cat', ['Jan', 'Fev', 'Mar'])
const bars = (grouping: string, inner = '', dir = 'col') => `<c:barChart><c:barDir val="${dir}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${inner || ser(0, 'A', cats + nums('val', [1, 2, 3])) + ser(1, 'B', cats + nums('val', [4, null, 6]))}<c:gapWidth val="50"/><c:overlap val="${grouping === 'clustered' ? 0 : 100}"/>${ids}</c:barChart>`

describe('chart model', () => {
  it('reads clustered and stacked bars with their axes, holes, title and legend', () => {
    const chart = read(bars('clustered') + axes('<c:scaling><c:max val="10"/><c:min val="0"/></c:scaling><c:numFmt formatCode="0.0" sourceLinked="0"/><c:majorUnit val="5"/>'), '<c:legend><c:legendPos val="b"/></c:legend>', `<c:title><c:tx><c:rich><a:p><a:r><a:rPr sz="1500" b="0"/><a:t>Ven</a:t></a:r><a:r><a:t>das</a:t></a:r></a:p></c:rich></c:tx></c:title>`)!
    expect(chart.title).toMatchObject({ text: 'Vendas', style: { size: 20, bold: false } })
    expect(chart.plots[0]).toMatchObject({ kind: 'bar', horizontal: false, grouping: 'clustered', gap: 0.5, overlap: 0, categories: ['Jan', 'Fev', 'Mar'], x: '1', y: '2' })
    expect(chart.plots[0].series.map(series => [series.name, series.values, series.color])).toEqual([['A', [1, 2, 3], 'rgb(17 34 51)'], ['B', [4, null, 6], 'rgb(255 0 0)']])
    expect(chart.axes.get('2')).toMatchObject({ kind: 'value', min: 0, max: 10, major: 5, format: '0.0', grid: { width: 1 } })
    expect(chart.legend).toMatchObject({ side: 'bottom' })
    expect(chart.font).toBe('Aptos')
    expect(read(bars('percentStacked', '', 'bar') + axes())!.plots[0]).toMatchObject({ grouping: 'percent', horizontal: true })
    // The stack's top is 9, over both series; the drawing has one path for each series.
    const drawn = svg(read(bars('stacked') + axes())!)
    expect(drawn.match(/fill="rgb\((17 34 51|255 0 0)\)"/g)).toHaveLength(2)
    expect(drawn).toContain('>10<')
  })
  it('takes the title from a single series, unless the file deletes it', () => {
    const one = bars('clustered', ser(0, 'Receita', cats + nums('val', [1, 2, 3]))) + axes()
    expect(read(one)!.title?.text).toBe('Receita')
    expect(read(one, '<c:autoTitleDeleted val="1"/>')!.title).toBeUndefined()
    expect(read(bars('clustered') + axes(), '', '<c:title/>')!.title).toBeUndefined()
  })
  it('reads lines with markers and their own colors, and dates as categories', () => {
    const line = '<c:spPr><a:ln w="19050"><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="50000"/></a:schemeClr></a:solidFill><a:prstDash val="dash"/></a:ln></c:spPr>'
    const chart = read(`<c:lineChart><c:grouping val="standard"/>${ser(0, 'A', line + '<c:marker><c:symbol val="square"/><c:size val="6"/></c:marker>' + nums('cat', [46037, 46068], 'd/m/yyyy') + nums('val', [1, 2]) + '<c:smooth val="1"/>')}${ser(1, 'B', '<c:marker><c:symbol val="none"/></c:marker>' + nums('val', [3, 4]))}<c:marker val="1"/>${ids}</c:lineChart>` + axes())!
    expect(chart.plots[0].categories).toEqual(['15/1/2026', '15/2/2026'])
    expect(chart.plots[0].series[0]).toMatchObject({ line: { color: 'rgb(128 0 0)', width: 2, dash: true }, marker: { shape: 'square', size: 8 }, smooth: true })
    expect(chart.plots[0].series[1]).toMatchObject({ marker: null, line: { width: 3 }, smooth: false })
  })
  it('gives the slices of a pie the accents in order, with labels and the legend by point', () => {
    const chart = read(`<c:pieChart><c:varyColors val="1"/>${ser(0, 'P', '<c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></c:spPr></c:dPt><c:dLbls><c:showPercent val="1"/></c:dLbls>' + cats + nums('val', [1, 1, 2]))}</c:pieChart>`, '<c:legend/>')!
    expect([...chart.plots[0].series[0].colors].sort()).toEqual([[0, 'rgb(17 34 51)'], [1, 'rgb(171 205 239)'], [2, 'rgb(0 255 0)']])
    expect(entriesOf(chart).map(entry => entry.text)).toEqual(['Jan', 'Fev', 'Mar'])
    expect(svg(chart)).toMatch(/>50%<.*|>25%</)
  })
  it('reads scatter points and bubbles, with x as words numbered', () => {
    const chart = read(`<c:scatterChart><c:scatterStyle val="lineMarker"/>${ser(0, 'S', '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>' + nums('xVal', [10, 20]) + nums('yVal', [1, 2]))}<c:axId val="2"/><c:axId val="3"/></c:scatterChart><c:valAx><c:axId val="2"/></c:valAx><c:valAx><c:axId val="3"/></c:valAx>`)!
    expect(chart.plots[0]).toMatchObject({ kind: 'scatter', x: '2', y: '3', series: [{ xs: [10, 20], values: [1, 2], line: null, marker: { shape: 'diamond' } }] })
    const bubbles = read(`<c:bubbleChart>${ser(0, 'S', words('xVal', ['a', 'b']) + nums('yVal', [1, 2]) + nums('bubbleSize', [5, -1]))}${ids}</c:bubbleChart>`)!
    expect(bubbles.plots[0].series[0]).toMatchObject({ xs: [1, 2], sizes: [5, -1] })
    expect(svg(bubbles)).not.toMatch(/NaN|Infinity/)
  })
  it('reads bars and a line on a secondary axis together', () => {
    const chart = read(bars('clustered') + `<c:lineChart>${ser(2, 'Margem', cats + nums('val', [0.1, 0.2, 0.3], '0%'))}<c:axId val="3"/><c:axId val="4"/></c:lineChart>` + axes() + '<c:catAx><c:axId val="3"/><c:delete val="1"/></c:catAx><c:valAx><c:axId val="4"/><c:crosses val="max"/></c:valAx>')!
    expect(chart.plots.map(plot => [plot.kind, plot.y])).toEqual([['bar', '2'], ['line', '4']])
    expect(chart.plots[1].series[0].line?.color).toBe('rgb(0 255 0)')
    const drawn = svg(chart)
    expect(drawn).toContain('>30%<')
    expect(drawn).toContain('>6<')
  })
  it('uses the six accents in order, then their variations, and Office\'s own without a theme', () => {
    expect(accent(theme, 1)).toBe('rgb(255 0 0)')
    expect(accent(theme, 7)).toBe('rgb(153 0 0)')
    expect(accent({ ...theme, colors: new Map() }, 0)).toBe('rgb(68 114 196)')
  })
  it('leaves as text what has no saved value or is not drawn', () => {
    expect(read(`<c:barChart>${ser(0, 'A', '<c:val><c:numRef><c:f>Plan1!A1:A3</c:f></c:numRef></c:val>')}${ids}</c:barChart>` + axes())).toBeNull()
    expect(read(`<c:surfaceChart>${ser(0, 'A', nums('val', [1]))}</c:surfaceChart>`)).toBeNull()
    expect(read(bars('clustered') + `<c:surfaceChart/>`)).toBeNull()
    expect(read('')).toBeNull()
    expect(readChart(parse('<cx:chartSpace xmlns:cx="cx"><cx:chart><cx:plotArea><cx:plotAreaRegion><cx:series layoutId="waterfall"/></cx:plotAreaRegion></cx:plotArea></cx:chart></cx:chartSpace>').documentElement, theme)).toBeNull()
  })
  it('bounds series, points, slices and far indexes', () => {
    const long = Array.from({ length: 50_000 }, (_, i) => i), line = read(`<c:lineChart>${ser(0, 'A', nums('val', long))}${ids}</c:lineChart>` + axes())!
    expect(line.plots[0].series[0].values.length).toBeLessThanOrEqual(2000)
    expect(line.note).toBe('1 de cada 25 pontos desenhado')
    const many = read(bars('clustered', Array.from({ length: 300 }, (_, i) => ser(i, `S${i}`, nums('val', long.slice(0, 500)))).join('')) + axes(), '<c:legend/>')!
    expect(many.plots[0].series).toHaveLength(MAX_SERIES)
    expect(many.plots[0].series.reduce((sum, series) => sum + series.values.length, 0)).toBeLessThanOrEqual(MAX_POINTS)
    expect(svg(many).match(/<(path|text|tspan|rect|g)\b/g)!.length).toBeLessThan(1500)
    expect(read(`<c:pieChart>${ser(0, 'P', nums('val', long.slice(0, MAX_SLICES + 1)))}</c:pieChart>`)).toBeNull()
    const far = read(`<c:lineChart>${ser(0, 'A', '<c:val><c:numLit><c:ptCount val="4000000000"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="999999999"><c:v>2</c:v></c:pt></c:numLit></c:val>')}${ids}</c:lineChart>` + axes())!
    expect(far.plots[0].series[0].values.length).toBeLessThanOrEqual(2000)
  })
})

describe('chart drawing', () => {
  it('has no NaN or Infinity with empty, zero, negative, single or extreme values, at any size', () => {
    const odd: Value[][] = [[0, 0, 0], [-1, -5, 2], [7], [null, 3, null], ['#N/A', 1, 'x'], [1e99, -1e99, 1e-99], [1e16, 1e16 + 2], [5, 5, 5]]
    const kinds = [
      (inner: string) => bars('clustered', inner) + axes(), (inner: string) => bars('percentStacked', inner, 'bar') + axes(), (inner: string) => `<c:lineChart>${inner}${ids}</c:lineChart>` + axes('<c:scaling><c:logBase val="10"/></c:scaling>'),
      (inner: string) => `<c:areaChart><c:grouping val="stacked"/>${inner}${ids}</c:areaChart>` + axes('<c:crossBetween val="midCat"/><c:scaling><c:min val="5"/><c:max val="5"/></c:scaling>'), (inner: string) => `<c:pieChart>${inner}</c:pieChart>`, (inner: string) => `<c:doughnutChart>${inner}<c:holeSize val="75"/></c:doughnutChart>`,
      (inner: string) => `<c:radarChart><c:radarStyle val="filled"/>${inner}${ids}</c:radarChart>` + axes(), (inner: string) => `<c:scatterChart>${inner.replaceAll('c:val>', 'c:yVal>')}</c:scatterChart>`, (inner: string) => `<c:stockChart>${inner}<c:hiLowLines/><c:upDownBars/>${ids}</c:stockChart>` + axes(),
      (inner: string) => `<c:lineChart>${inner}${ids}</c:lineChart>` + axes().replaceAll('catAx', 'dateAx')
    ]
    for (const kind of kinds) for (const values of odd) {
      const labels = '<c:dLbls><c:showVal val="1"/><c:showCatName val="1"/><c:showPercent val="1"/></c:dLbls>'
      const chart = read(kind(ser(0, 'A', labels + nums('cat', values) + nums('val', values)) + ser(1, 'B', nums('val', [...values].reverse()))), '<c:legend/>')
      if (!chart) throw new Error('not read')
      for (const [width, height] of [[480, 300], [30, 30], [0, 0], [1e9, 5], [Number.NaN, 100]]) expect(svg(chart, width, height)).not.toMatch(/NaN|Infinity|undefined/)
    }
    expect(svg(read(`<c:pieChart>${ser(0, 'A', nums('val', [0, 0]))}</c:pieChart>`)!)).toContain('Sem valores para desenhar')
  })
  it('picks round steps, from zero unless the values are close, and respects the ends of the file', () => {
    expect(niceTicks(1, 9)).toEqual({ min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10] })
    expect(niceTicks(-3, 12, { most: 5 })).toEqual({ min: -5, max: 15, ticks: [-5, 0, 5, 10, 15] })
    expect(niceTicks(95, 99).min).toBeGreaterThan(80)
    expect(niceTicks(95, 99, { zero: true }).min).toBe(0)
    expect(niceTicks(0, 0).ticks.length).toBeGreaterThan(1)
    expect(niceTicks(0, 1, { min: 0, max: 1, major: 0.25 }).ticks).toEqual([0, 0.25, 0.5, 0.75, 1])
    for (const [low, high, bounds] of [[Infinity, -Infinity, {}], [0, 1e99, { major: 1e-9 }], [3, 3, { min: 3, max: 3 }], [1, 2, { min: 9 }], [1, 2, { max: -9 }]] as const) {
      const { min, max, ticks } = niceTicks(low, high, bounds)
      expect(max).toBeGreaterThan(min)
      expect(ticks.length).toBeGreaterThan(0)
      expect(ticks.length).toBeLessThanOrEqual(201)
    }
  })
  it('writes text as text, never as markup', () => {
    expect(svg(read(bars('clustered', ser(0, '&lt;script&gt;x&lt;/script&gt;', nums('val', [1]))) + axes())!)).toContain('&lt;script&gt;x&lt;/script&gt;')
  })
  it('formats values in pt-BR and fits texts', () => {
    const cases: [number, string, string][] = [
      [1234.5, 'General', '1234,5'], [0.1 + 0.2, 'General', '0,3'], [1234.5, '#,##0.00', '1.234,50'], [0.256, '0%', '26%'], [0.256, '0.0%', '25,6%'], [1234, '"R$"\\ #,##0', 'R$ 1.234'], [-5, '[$R$-416] #,##0.00;[Red]-[$R$-416] #,##0.00', '-R$ 5,00'],
      [-5, '#,##0_);(#,##0)', '(5)'], [1_500_000, '0.0,,"M"', '1,5M'], [12345, '0.00E+00', '1,23E+4'], [46037, 'mmm/yy', 'jan/26'], [46037.5, 'dd/mm/yyyy hh:mm', '15/01/2026 12:00'], [46037, 'm/d/yyyy', '15/01/2026'], [0, '0;-0;"zero"', 'zero'], [-0.001, '0', '0'], [5, '€#,##0', '€5']
    ]
    for (const [value, format, text] of cases) expect([format, formatValue(value, format)]).toEqual([format, text])
    expect(fit('Uma categoria comprida', 12, 60)).toMatch(/^Uma.*…$/)
    expect(textWidth(fit('Uma categoria comprida', 12, 60), 12)).toBeLessThanOrEqual(60)
    expect(wrap('Região Sul', 12, 45, 2)).toEqual(['Região', 'Sul'])
    expect(wrap('Extraordinariamente', 12, 40, 2)).toBeNull()
  })
})

describe('charts in the three formats', () => {
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
  const rels = (...items: [string, string, string][]) => `<Relationships>${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`).join('')}</Relationships>`
  const parts = (files: Record<string, string>): Parts => ({ has: name => name in files, text: async name => files[name] })
  const good = space(bars('clustered') + axes()), empty = space(`<c:barChart>${ser(0, 'A', '')}${ids}</c:barChart>`)
  const graphic = (id: string) => `<a:graphic ${NS}><a:graphicData><c:chart r:id="${id}"/></a:graphicData></a:graphic>`
  it('draws a slide\'s chart in its frame and says only the ones left as text', async () => {
    const P = `xmlns:p="p" ${NS}`, frame = (id: string) => `<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></p:xfrm>${graphic(id)}</p:graphicFrame>`
    const { slides: [slide] } = await readDeck(parts({
      '_rels/.rels': rels(['r', 'officeDocument', 'p.xml']), 'p.xml': `<p:presentation ${P}><p:sldIdLst><p:sldId r:id="s"/></p:sldIdLst></p:presentation>`, '_rels/p.xml.rels': rels(['s', 'slide', 's.xml']),
      's.xml': `<p:sld ${P}><p:cSld><p:spTree>${frame('a')}${frame('b')}</p:spTree></p:cSld></p:sld>`, '_rels/s.xml.rels': rels(['a', 'chart', 'a.xml'], ['b', 'chart', 'b.xml']), 'a.xml': good, 'b.xml': empty
    }), parse)
    expect(slide.graphics).toBe(1)
    expect(slide.shapes[0]).toMatchObject({ box: { width: 100, height: 50 }, chart: { plots: [{ kind: 'bar' }] } })
    expect(slide.shapes[0].label).toBeUndefined()
    expect(slide.shapes[1].label).toEqual(['Gráfico', 'A: '])
  })
  it('draws a sheet\'s chart over its cells with the workbook\'s theme, and counts only the ones as text', async () => {
    const anchor = (inner: string) => `<oneCellAnchor><from><col>1</col><row>2</row></from><ext cx="952500" cy="476250"/>${inner}</oneCellAnchor>`, frame = (id: string) => `<graphicFrame>${graphic(id)}</graphicFrame>`
    const objects = await readObjects(parts({
      'xl/worksheets/_rels/s.xml.rels': rels(['d', 'drawing', '../d.xml']), 'xl/_rels/d.xml.rels': rels(['a', 'chart', 'a.xml'], ['b', 'chart', 'b.xml']), 'xl/a.xml': good, 'xl/b.xml': empty,
      'xl/_rels/workbook.xml.rels': rels(['t', 'theme', 't.xml']), 'xl/t.xml': `<a:theme ${NS}><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="010203"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
      'xl/d.xml': `<wsDr>${anchor(frame('a'))}${anchor(frame('b'))}${anchor(`<grpSp>${frame('a')}${frame('b')}</grpSp>`)}</wsDr>`
    }), parse, 'xl/worksheets/s.xml')
    expect(objects[0]).toMatchObject({ width: 100, height: 50, chart: { plots: [{ series: [{ color: 'rgb(1 2 3)' }, {}] }] } })
    expect(objects[0].lines).toBeUndefined()
    expect(objects.map(object => object.asText)).toEqual([undefined, 1, 2])
    expect(chartsAsText(objects)).toBe('desenho de 3 gráficos (os dados aparecem como texto)')
    expect(chartsAsText(objects.slice(0, 1))).toBeNull()
  })
  it('reads a repeated chart once and stops drawing it at the package\'s limit', async () => {
    let reads = 0
    const source: Parts = { has: name => name === 'c.xml', text: async () => { reads++; return good } }, frame = parse(graphic('c')).documentElement
    let drawn = 0
    for (let i = 0; i < 10_000; i++) if (await chartOf(source, parse, [{ id: 'c', type: 'x/chart', target: 'c.xml', external: false }], 'd.xml', frame, theme)) drawn++
    expect(reads).toBe(1)
    expect(drawn).toBeGreaterThan(1000)
    expect(drawn).toBeLessThan(10_000)
  })
})
