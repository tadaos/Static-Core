import { describe, expect, it } from 'vitest'
import { DOMParser as XmlParser } from '@xmldom/xmldom'
import { read, utils, write, type WorkSheet } from 'xlsx'
import { readChart } from './chart'
import { mapOf, type Theme } from './theme'
import type { GridBook, GridCell, GridSheet } from './xlsx-cells'
import { buildBook, READ_OPTIONS } from './xlsx-model'
import { parseReference, resolver } from './xlsx-refs'

type Value = number | string | null | GridCell
const sheet = (name: string, rows: Value[][], more: Partial<GridSheet> = {}): GridSheet => ({
  name, path: '', hidden: 0, rows: rows.length + 20, columns: 10, cut: null, columnPx: {}, rowPx: {}, defaultColumnPx: 64, defaultRowPx: 20, merges: [], gridLines: true, leftOut: [],
  data: rows.map(row => Object.fromEntries(row.flatMap((value, c): [number, GridCell][] => value === null ? [] : [[c, typeof value === 'number' ? { text: `R$ ${value}`, kind: 'n', v: value } : typeof value === 'string' ? { text: value, kind: 's' } : value]]))), ...more
})
const book = (...sheets: GridSheet[]): GridBook => ({ sheets, cells: 0, capped: false, formats: ['R$ #,##0.00'] })
const missing: GridCell = { text: '', kind: 'n', formula: 'A1', missing: true }
const sales = book(sheet("Loja d'água", [['Produto', 'Total'], ['Mesa', 10], ['Cama', missing], ['Sofá', 30], [null, null], ['Rede', 50]]), sheet('Plan2', [[1, 2], [3, 4]]))
const values = (from: GridBook, formula: string, visible = false) => { const saved = resolver(from).resolve(formula, visible); return saved && Array.from({ length: saved.count }, (_, i) => saved.cells.find(cell => cell.at === i)?.value ?? null) }

describe('chart references (XLSX)', () => {
  it('parses quoted, unquoted, absolute, single, range and list forms', () => {
    expect(parseReference("'Página1'!$I$9:$I$16")).toEqual([{ sheet: 'Página1', range: [8, 8, 15, 8] }])
    expect(parseReference("'Loja d''água'!B2")).toEqual([{ sheet: "Loja d'água", range: [1, 1, 1, 1] }])
    expect(parseReference('Plan2!b3:A1')).toEqual([{ sheet: 'Plan2', range: [0, 0, 2, 1] }])
    expect(parseReference("(Plan2!$A$1:$A$3,'a,b'!C1:C3)")).toEqual([{ sheet: 'Plan2', range: [0, 0, 2, 0] }, { sheet: 'a,b', range: [0, 2, 2, 2] }])
  })
  it('refuses names, other workbooks, addresses with no sheet and broken text', () => {
    for (const formula of ['Vendas', 'Plan2!Vendas', '[1]Plan2!A1', 'A1:A3', 'Plan1:Plan3!A1', '#REF!', 'Plan2!#REF!', 'Plan2!A0', 'Plan2!XFE1', 'Plan2!A1048577', '(Plan2!A1,)', '', '()', "'Plan2!A1", 'OFFSET(Plan2!A1,1,1)', `(${'Plan2!A1,'.repeat(2000)}Plan2!A1)`]) expect(parseReference(formula), formula).toBeNull()
    // The name of another workbook in quotes parses, and is no sheet of this one.
    expect(resolver(sales).resolve("'[1]Plan2'!A1", false)).toBeNull()
    expect(resolver(sales).resolve('Outra!A1', false)).toBeNull()
  })
  it('reads values row by row, with a gap for an empty cell, a text and a formula with no saved value', () => {
    expect(values(sales, "'loja d''ÁGUA'!$B$1:$B$7")).toEqual([null, 10, null, 30, null, 50, null])
    expect(values(sales, 'Plan2!A1:B2')).toEqual([1, 2, 3, 4])
    expect(values(sales, '(Plan2!A1:A2,Plan2!B1:B2)')).toEqual([1, 3, 2, 4])
    expect(resolver(sales).resolve("'Loja d''água'!A2", false)).toEqual({ cells: [{ at: 0, text: 'Mesa', value: null }], count: 1 })
    expect(resolver(sales).resolve('Plan2!A1', false)).toEqual({ cells: [{ at: 0, text: 'R$ 1', value: 1 }], count: 1, format: 'R$ #,##0.00' })
  })
  it('leaves hidden rows and columns out when the chart shows only what is visible', () => {
    const hidden = book(sheet('S', [[1, 2], [3, 4], [5, 6]], { rowPx: { 1: 0 }, columnPx: { 1: 0 } }))
    expect(values(hidden, 'S!A1:B3', true)).toEqual([1, 5])
    expect(values(hidden, 'S!A1:B3')).toEqual([1, 2, 3, 4, 5, 6])
  })
  it('ends a huge range where the sheet does and refuses one with too many cells, alone or together', () => {
    expect(resolver(sales).resolve('Plan2!A1:XFD1048576', false)).toMatchObject({ count: 12, cells: { length: 4 } })
    expect(resolver(sales).resolve('Plan2!B1:B1048576', false)).toMatchObject({ count: 2 })
    expect(resolver(sales).resolve('Plan2!C900000:C1048576', false)).toMatchObject({ count: 0 })
    const long = book(sheet('L', Array.from({ length: 150_000 }, () => [1, 2])))
    expect(resolver(long).resolve('L!A1:XFD1048576', false)).toBeNull()
    const { resolve } = resolver(long)
    let read = 0
    for (let i = 0; i < 100; i++) if (resolve('L!A1:A150000', false)) read++
    expect(read).toBe(20)
  })
  it('waits for the rows of a sheet that was cut', () => {
    const cells = resolver(book(sheet('S', [[1], [2]], { rows: 2, cut: { rows: 9, columns: 1 } })))
    expect(cells.resolve('S!A1:A2', false)).toMatchObject({ count: 2 })
    expect(cells.waits).toBe(false)
    expect(cells.resolve('S!A1:A9', false)).toBeNull()
    expect(cells.waits).toBe(true)
  })
})

describe('charts with no saved values (XLSX)', () => {
  const theme: Theme = { colors: new Map(), map: mapOf(undefined), fonts: {} }
  const ref = (tag: string, kind: string, formula: string, cache = '') => `<c:${tag}><c:${kind}Ref><c:f>${formula}</c:f>${cache}</c:${kind}Ref></c:${tag}>`
  const chart = (inner: string, from = sales) => readChart(new XmlParser().parseFromString(`<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:barChart><c:ser>${inner}</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:numFmt formatCode="General" sourceLinked="1"/></c:catAx><c:valAx><c:axId val="2"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`, 'application/xml').documentElement as unknown as Element, theme, resolver(from).resolve)
  const name = ref('tx', 'str', "'Loja d''água'!$B$1"), cat = ref('cat', 'str', "'Loja d''água'!$A$2:$A$6"), val = ref('val', 'num', "'Loja d''água'!$B$2:$B$6", '<c:numCache/>')
  it('takes the name, the categories, the values and the format from the cells', () => {
    expect(chart(name + cat + val)).toMatchObject({ title: { text: 'Total' }, plots: [{ categories: ['Mesa', 'Cama', 'Sofá', '', 'Rede'], series: [{ name: 'Total', values: [10, null, 30, null, 50], format: 'R$ #,##0.00' }] }] })
  })
  it('keeps what the file saved and its format', () => {
    const saved = '<c:numCache><c:formatCode>0.0</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>7</c:v></c:pt></c:numCache>'
    expect(chart(ref('val', 'num', 'Plan2!A1:A2', saved))!.plots[0].series[0]).toMatchObject({ values: [7], format: '0.0' })
    expect(chart(ref('val', 'num', 'Plan2!A1:A2', '<c:numCache><c:formatCode>0.0</c:formatCode></c:numCache>'))!.plots[0].series[0]).toMatchObject({ values: [1, 3], format: '0.0' })
  })
  it('says numbers and texts of a numeric category reference as the cells show them', () => {
    expect(chart(ref('cat', 'num', 'Plan2!A1:A2') + ref('val', 'num', 'Plan2!B1:B2'))!.plots[0].categories).toEqual(['R$ 1', 'R$ 3'])
    expect(chart(ref('cat', 'num', "'Loja d''água'!A2:A3") + ref('val', 'num', 'Plan2!B1:B2'))!.plots[0].categories).toEqual(['Mesa', 'Cama'])
  })
  it('stays as text when the values of a series are not in the workbook', () => {
    expect(chart(cat + ref('val', 'num', 'Vendas'))).toBeNull()
    expect(chart(`${val}</c:ser><c:ser>${ref('val', 'num', '[1]Plan2!A1:A2')}`)).toBeNull()
  })
  it('gets numbers, dates and formats from a workbook that has charts, and only then', () => {
    const cells: WorkSheet = { '!ref': 'A1:B1', A1: { t: 'n', v: 46037, z: 'yyyy-mm-dd' }, B1: { t: 'n', v: 0.5, z: '0.0%' } }
    const parsed = read(new Uint8Array(write({ SheetNames: ['S'], Sheets: { S: cells } }, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer), READ_OPTIONS) as ReturnType<typeof utils.book_new> & { files: Record<string, unknown> }
    expect(buildBook(parsed)).not.toHaveProperty('formats')
    parsed.files['xl/charts/chart1.xml'] = { content: '<chartSpace/>' }
    const { resolve } = resolver(buildBook(parsed))
    expect(resolve('S!A1', true)).toEqual({ cells: [{ at: 0, text: '2026-01-15', value: 46037 }], count: 1, format: 'yyyy-mm-dd' })
    expect(resolve('S!B1', true)).toMatchObject({ cells: [{ text: '50,0%', value: 0.5 }], format: '0.0%' })
  })
})
