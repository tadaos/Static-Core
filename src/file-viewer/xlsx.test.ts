import { describe, expect, it } from 'vitest'
import { CFB, read, utils, write, type WorkSheet } from 'xlsx'
import { cellName, columnName, columnPx, escapeLiteral, parseCell, parseSheetCell, placeLabel, rowPx, styleAt } from './xlsx-cells'
import { buildBook, cleanMerges, MERGE_CAP, formatNumber, gridCell, READ_OPTIONS, readWorkbook, relationships, sheetHead, tallFormats } from './xlsx-model'
import { indexAt, mergesByRow, offsets } from './xlsx-view'
import { DOMParser as XmlParser } from '@xmldom/xmldom'
import type { GridSheet } from './xlsx-cells'
import { readObjects } from './xlsx-drawings'

const bookOf = (sheets: [string, WorkSheet][], hidden: (0 | 1 | 2)[] = [], options = {}) => {
  const book = utils.book_new()
  for (const [name, sheet] of sheets) utils.book_append_sheet(book, sheet, name)
  if (hidden.length) book.Workbook = { Sheets: hidden.map(Hidden => ({ Hidden })) }
  const bytes = write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return buildBook(read(new Uint8Array(bytes), { ...READ_OPTIONS, ...options }))
}

describe('XLSX addresses (F6)', () => {
  it('names columns and cells as Excel does and parses them back', () => {
    expect([0, 25, 26, 701, 702, 16383].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA', 'XFD'])
    expect(cellName(0, 0)).toBe('A1')
    expect(parseCell('XFD1048576')).toEqual({ row: 1048575, column: 16383 })
    expect(parseCell('XFE1')).toBeNull()
    expect(parseCell('A0')).toBeNull()
    expect(parseCell('$A$1')).toBeNull()
  })
  it('splits Aba!A1 at the last "!" and keeps a long sheet name inside the label limit', () => {
    expect(parseSheetCell('Vendas 2026!B3')).toEqual({ sheet: 'Vendas 2026', cell: 'B3' })
    expect(parseSheetCell('!B3')).toBeNull()
    const label = placeLabel('x'.repeat(31), 'XFD1048576')
    expect(label.length).toBeLessThanOrEqual(40)
    expect(label.endsWith('…!XFD1048576')).toBe(true)
    expect(placeLabel('Plan1', 'A1')).toBe('Plan1!A1')
  })
  it('converts Excel sizes to pixels', () => {
    // The file stores the width with its padding: Excel's 8.43 default is 9.140625 in the XML.
    expect(columnPx(9.140625)).toBe(64)
    expect(rowPx(15)).toBe(20)
  })
})

describe('XLSX values as saved, said in pt-BR (F6)', () => {
  it('applies the number format and swaps the separators, not in dates', () => {
    expect(formatNumber(4500, '"R$" #,##0.00', false)).toBe('R$ 4.500,00')
    expect(formatNumber(0.05, '0.0%', false)).toBe('5,0%')
    expect(formatNumber(1.5, 'General', false)).toBe('1,5')
    expect(formatNumber(46037, 'yyyy-mm-dd', false)).toBe('2026-01-15')
    expect(formatNumber(46037, 'dd.mm.yyyy', false)).toBe('15.01.2026')
    // The built-in short date (14) is the system's in Excel: dd/mm/aaaa in pt-BR.
    expect(formatNumber(46037, 'm/d/yy', false)).toBe('15/01/2026')
  })
  it('escapes a bare literal SheetJS refuses (Google Sheets writes R$ unquoted)', () => {
    expect(escapeLiteral('R$ #,##0.00', 'R')).toBe('\\R$ #,##0.00')
    expect(escapeLiteral('"R" R [Red]0', 'R')).toBe('"R" \\R [Red]0')
    expect(formatNumber(4500, 'R$ #,##0.00', false)).toBe('R$ 4.500,00')
  })
  it('falls back to General for a format it cannot use', () => {
    expect(formatNumber(2.5, '[Invalid', false)).toMatch(/^2,5$/)
  })
})

describe('XLSX workbook model (F6)', () => {
  it('keeps formulas and the saved value apart, says when there is none and never calculates', () => {
    const sheet: WorkSheet = {
      '!ref': 'A1:C3',
      A1: { t: 'n', v: 2 }, A2: { t: 'n', f: 'A1*2' }, A3: { t: 'n', v: 999, f: 'A1*2' },
      B1: { t: 'n', v: 1, f: 'A1:A2*2', F: 'B1:B2' }, B2: { t: 'n', v: 2, F: 'B1:B2' },
      C1: { t: 's', v: 'site', l: { Target: 'https://example.com/' } }, C2: { t: 'b', v: true }, C3: { t: 'n', v: 4500, z: '#,##0.00' }
    }
    const [model] = bookOf([['Dados', sheet]]).sheets
    expect(model.data[1]![0]).toEqual({ text: '', kind: 'e', formula: 'A1*2', missing: true })
    // The stale saved value stays as saved: the preview does not recalculate it.
    expect(model.data[2]![0]).toMatchObject({ text: '999', formula: 'A1*2', raw: '999' })
    expect(model.data[0]![1]).toMatchObject({ formula: 'A1:A2*2', array: 'B1:B2' })
    expect(model.data[1]![1]).toMatchObject({ formula: 'A1:A2*2', array: 'B1:B2', text: '2' })
    expect(model.data[0]![2]).toMatchObject({ text: 'site', link: 'https://example.com/' })
    expect(model.data[1]![2]).toMatchObject({ text: 'VERDADEIRO', kind: 'b' })
    expect(model.data[2]![2]).toMatchObject({ text: '4.500,00', raw: '4500' })
  })
  it('reads a formula with no <v> as "sem valor salvo" (SheetJS gives a stub with a made-up 0) and keeps nothing of an empty cell', () => {
    expect(gridCell({ t: 'z', f: 'A1*2', v: 0 } as never, () => undefined, false)).toEqual({ text: '', kind: 'n', formula: 'A1*2', missing: true })
    expect(gridCell({ t: 'z' } as never, () => undefined, false)).toBeNull()
    expect(READ_OPTIONS.sheetStubs).toBe(true)
    const book = { SheetNames: ['S'], Sheets: { S: { '!ref': 'A1:B1', '!data': [[{ t: 'z', s: { patternType: 'solid', fgColor: { rgb: '4A5C92' } } }, { t: 'z', f: 'A1*2', v: 0 }]] } }, Workbook: { Sheets: [{ Hidden: 0 }] } }
    const [sheet] = buildBook(book as never).sheets
    expect(sheet.data[0]).toEqual({ 1: { text: '', kind: 'n', formula: 'A1*2', missing: true } })
  })
  it('keeps sheet order and hidden state, merges, sizes and hidden rows', () => {
    const sheet = utils.aoa_to_sheet([['Título'], [1, 2], [3, 4]])
    sheet['!merges'] = [utils.decode_range('A1:B1')]
    sheet['!cols'] = [{ wch: 20 }, { hidden: true }]
    sheet['!rows'] = [{ hpt: 30 }, { hidden: true }]
    const book = bookOf([['Primeira', sheet], ['Oculta', utils.aoa_to_sheet([[1]])], ['Muito oculta', utils.aoa_to_sheet([[1]])]], [0, 1, 2])
    expect(book.sheets.map(item => [item.name, item.hidden])).toEqual([['Primeira', 0], ['Oculta', 1], ['Muito oculta', 2]])
    const [first] = book.sheets
    expect(first.merges).toEqual([[0, 0, 0, 1]])
    expect(first.columnPx[0]).toBeGreaterThan(100)
    expect(first.columnPx[1]).toBe(0)
    expect(first.rowPx[0]).toBe(40)
    expect(first.rowPx[1]).toBe(0)
    expect(first.cut).toBeNull()
    expect(first.rows).toBeGreaterThanOrEqual(3)
  })
  it('stops at the rows it read and says how far the sheet goes', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [i + 1])
    const book = bookOf([['Longa', utils.aoa_to_sheet(rows)]], [], { sheetRows: 10 })
    expect(book.sheets[0].cut).toEqual({ rows: 50, columns: 1 })
    expect(book.sheets[0].rows).toBe(10)
  })
})

describe('XLSX themes SheetJS refuses', () => {
  const colors = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map(name => `<a:${name}><a:srgbClr val="112233"/></a:${name}>`).join('')
  const withTheme = (elements: string) => {
    const sheet = utils.aoa_to_sheet([['Olá', 4500]])
    sheet['!cols'] = [{ wch: 30 }]
    const zip = CFB.read(new Uint8Array(write({ SheetNames: ['Página1'], Sheets: { Página1: sheet } }, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer), { type: 'buffer' }), theme = CFB.find(zip, '/xl/theme/theme1.xml')
    theme.content = new TextEncoder().encode(`<a:theme xmlns:a="a"><a:themeElements>${elements}</a:themeElements></a:theme>`); theme.size = theme.content.length
    return new Uint8Array(CFB.write(zip, { fileType: 'zip', type: 'buffer' }))
  }
  it('opens a workbook whose theme has no fonts or effects, sizes included', () => {
    const scheme = `<a:clrScheme name="x">${colors}</a:clrScheme>`
    for (const elements of [scheme, `${scheme}<a:fontScheme name="x"></a:fontScheme>`, '']) {
      const bytes = withTheme(elements)
      expect(() => read(bytes, { ...READ_OPTIONS })).toThrow(/not found in theme/)
      const [sheet] = buildBook(readWorkbook(bytes, READ_OPTIONS)).sheets
      expect(sheet).toMatchObject({ name: 'Página1', path: 'xl/worksheets/sheet1.xml', data: [{ 0: { text: 'Olá' }, 1: { text: '4500' } }] })
      expect(sheet.columnPx[0]).toBeGreaterThan(200)
    }
  })
  it('still refuses what is no workbook', () => {
    expect(() => readWorkbook(new Uint8Array(CFB.write(CFB.utils.cfb_new(), { fileType: 'zip', type: 'buffer' })), READ_OPTIONS)).toThrow()
  })
})

describe('XLSX sheet parts read as text (F6)', () => {
  it('reads default sizes, grid lines and frozen panes from the sheet head', () => {
    const head = '<worksheet><sheetPr><tabColor theme="4" tint="-0.25"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultColWidth="12.63" defaultRowHeight="15.75"/>'
    expect(sheetHead(head)).toEqual({ defaultColumnPx: columnPx(12.63), defaultRowPx: 21, gridLines: false, frozen: { rows: 1, columns: 0 }, tab: { theme: '4', tint: '-0.25' } })
    expect(sheetHead('<worksheet><sheetFormatPr defaultRowHeight="15"/>')).toEqual({ defaultColumnPx: 64, defaultRowPx: 20, gridLines: true })
    // Frozen while scrolled to C5: the frozen area goes from the sheet's start to the split.
    expect(sheetHead('<sheetView topLeftCell="C5"><pane xSplit="1" ySplit="2" state="frozen"/></sheetView>').frozen).toEqual({ rows: 6, columns: 3 })
    expect(sheetHead('<sheetView><pane xSplit="1200" state="split"/></sheetView>').frozen).toBeUndefined()
  })
  it('resolves relationship targets against the part folder and marks external ones', () => {
    const rels = relationships('<Relationships><Relationship Id="rId1" Type="x/drawing" Target="../drawings/drawing1.xml"/><Relationship Target="https://a.b/" TargetMode="External" Id="rId2" Type="x/hyperlink"/></Relationships>', 'xl/worksheets')
    expect(rels.get('rId1')).toEqual({ type: 'x/drawing', target: 'xl/drawings/drawing1.xml', external: false })
    expect(rels.get('rId2')).toEqual({ type: 'x/hyperlink', target: 'https://a.b/', external: true })
  })
})

describe('XLSX what the grid leaves out (F6)', () => {
  it('names the validation lists and hands the conditional formats and the frozen rows to the page', () => {
    const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://x/relationships/${type}" Target="${target}"/>`
    const files: Record<string, { content: string }> = {
      'xl/_rels/workbook.xml.rels': { content: `<Relationships>${rel('rId5', 'worksheet', 'worksheets/sheet1.xml')}</Relationships>` },
      'xl/worksheets/sheet1.xml': { content: '<worksheet><sheetViews><sheetView showGridLines="0"><pane ySplit="1" state="frozen"/></sheetView></sheetViews><sheetData/><conditionalFormatting sqref="A1"/><dataValidations count="1"><dataValidation type="list"/></dataValidations></worksheet>' },
      'xl/worksheets/_rels/sheet1.xml.rels': { content: `<Relationships>${rel('rId1', 'drawing', '../drawings/drawing1.xml')}${rel('rId2', 'table', '../tables/table1.xml')}</Relationships>` }
    }
    const book = { SheetNames: ['Página1'], Sheets: { Página1: { '!ref': 'A1', '!data': [[{ t: 's', v: 'x' }]] } }, Workbook: { Sheets: [{ name: 'Página1', id: 'rId5', Hidden: 0 }] }, files }
    const [sheet] = buildBook(book as never).sheets
    expect(sheet.leftOut).toEqual(['listas de validação'])
    expect(sheet.rules).toBe('<rules><conditionalFormatting sqref="A1"/></rules>')
    expect(sheet.frozen).toEqual({ rows: 1, columns: 0 })
    expect(sheet.gridLines).toBe(false)
  })
  it('says when the workbook asks for a full recalculation and which sheet Excel opens on', () => {
    const files = { 'xl/workbook.xml': { content: '<workbook><bookViews><workbookView activeTab="1"/></bookViews><sheets/><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>' } }
    const book = { SheetNames: ['A', 'B'], Sheets: { A: {}, B: {} }, Workbook: { Sheets: [{ Hidden: 0 }, { Hidden: 0 }] }, files }
    expect(buildBook(book as never)).toMatchObject({ recalculates: true, active: 1 })
    expect(buildBook({ ...book, files: {} } as never)).not.toHaveProperty('recalculates')
  })
})

describe('XLSX complete sheets (E2)', () => {
  it('stops at the cell cap it is given and reads whole without the row cap', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [i + 1])
    const bytes = write({ SheetNames: ['L'], Sheets: { L: utils.aoa_to_sheet(rows) } }, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
    const whole = () => read(new Uint8Array(bytes), { ...READ_OPTIONS, sheetRows: 0 })
    expect(buildBook(whole()).sheets[0].cut).toBeNull()
    expect(buildBook(whole(), 20).sheets[0]).toMatchObject({ rows: 20, cut: { rows: 50, columns: 1 } })
  })
  it('caps the merges, drops the overlapping ones and finds them by row', () => {
    const over: GridSheet['merges'] = Array.from({ length: 20_000 }, (_, i) => [0, i % 100, 1_000_000, 16_000])
    expect(cleanMerges(over)).toEqual([[0, 0, 1_000_000, 16_000]])
    expect(cleanMerges(Array.from({ length: MERGE_CAP + 10 }, (_, i) => [i, 0, i, 1]))).toHaveLength(MERGE_CAP)
    const tall: GridSheet['merges'] = [[0, 0, 1_000_000, 0], [5, 2, 6, 3]]
    const rows = mergesByRow(tall, 4, 6)
    expect([...rows.keys()].sort()).toEqual([4, 5, 6])
    expect(rows.get(5)).toEqual(tall)
  })
  it('bounds the text it copies when one long string fills the cells, and says it was cut', () => {
    const cell = { t: 's', v: 'x'.repeat(32_000) }, row = Array.from({ length: 100 }, () => cell)
    const book = { SheetNames: ['S'], Sheets: { S: { '!ref': 'A1:CV100', '!data': Array.from({ length: 100 }, () => row) } }, Workbook: { Sheets: [{ Hidden: 0 }] } }
    const { sheets: [sheet], cells } = buildBook(book as never)
    expect(cells).toBe(2000)
    expect(sheet.cut?.rows).toBe(100)
  })
  it('knows the read was cut at the row cap when the file gives no dimension', () => {
    const book = { SheetNames: ['S'], Sheets: { S: { '!ref': 'A1:A3', '!data': [[], [], [{ t: 'n', v: 1 }]] } }, Workbook: { Sheets: [{ Hidden: 0 }] } }
    expect(buildBook(book as never, 100, 3).sheets[0].cut).toEqual({ rows: 3, columns: 1 })
    expect(buildBook(book as never, 100, 0).sheets[0].cut).toBeNull()
  })
  it('wraps the cells whose format asks for it and makes room in rows with no saved height', () => {
    const styles = '<styleSheet><fonts><font><sz val="11"/></font><font><b/><sz val="22"/></font></fonts><cellStyleXfs><xf><alignment wrapText="1"/></xf></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="0"><alignment wrapText="1"/></xf><xf><alignment horizontal="center"/></xf><xf fontId="1"/></cellXfs></styleSheet>'
    expect([...tallFormats(styles)]).toEqual([[1, { wrap: true, size: 1 }], [3, { wrap: false, size: 2 }]])
    const files = {
      'xl/_rels/workbook.xml.rels': { content: '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
      'xl/styles.xml': { content: styles },
      'xl/worksheets/sheet1.xml': { content: '<worksheet><cols/><sheetData><row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="2" t="s"><v>0</v></c></row><row r="2"><c r="A2" s="3" t="s"><v>0</v></c></row></sheetData></worksheet>' }
    }
    const cell = { t: 's', v: 'uma\nduas\ntrês' }
    const [sheet] = buildBook({ SheetNames: ['S'], Sheets: { S: { '!ref': 'A1:B2', '!data': [[cell, cell], [cell]] } }, Workbook: { Sheets: [{ id: 'r1', Hidden: 0 }] }, files } as never).sheets
    expect(sheet.rowPx).toEqual({ 0: 60, 1: 40 })
    expect([styleAt(sheet, 0, 0), styleAt(sheet, 0, 1), styleAt(sheet, 0, 2), styleAt(sheet, 1, 0), styleAt(sheet, 9, 0)]).toEqual([1, 2, 0, 3, 0])
  })
  it('reads pictures and text boxes with their place', async () => {
    const rel = (id: string, type: string, target: string) => `<Relationships><Relationship Id="${id}" Type="http://x/relationships/${type}" Target="${target}"/></Relationships>`
    const from = '<from><col>1</col><colOff>9525</colOff><row>2</row><rowOff>0</rowOff></from>'
    const files: Record<string, string> = {
      'xl/worksheets/_rels/sheet1.xml.rels': rel('r1', 'drawing', '../drawings/d.xml'),
      'xl/drawings/_rels/d.xml.rels': rel('i1', 'image', '../media/logo.png'),
      'xl/drawings/d.xml': `<wsDr xmlns:r="http://x/relationships"><oneCellAnchor>${from}<ext cx="95250" cy="190500"/><pic><blipFill><blip r:embed="i1"/></blipFill></pic></oneCellAnchor><twoCellAnchor>${from}<to><col>3</col><row>9</row></to><sp><txBody><p><r><t>Aviso</t></r></p></txBody></sp></twoCellAnchor></wsDr>`
    }
    const objects = await readObjects({ has: name => name in files, text: async name => files[name] }, text => new XmlParser().parseFromString(text, 'application/xml') as unknown as Document, 'xl/worksheets/sheet1.xml')
    const place = { row: 2, column: 1, x: 1, y: 0 }
    expect(objects).toEqual([
      { from: place, to: null, width: 10, height: 20, image: 'xl/media/logo.png' },
      { from: place, to: { row: 9, column: 3, x: 0, y: 0 }, width: 0, height: 0, lines: ['Aviso'] }
    ])
  })
})

describe('XLSX grid geometry (F6)', () => {
  it('stacks sizes and finds the row or column at a position', () => {
    const starts = offsets(4, { 1: 0, 2: 50 }, 20)
    expect(Array.from(starts)).toEqual([0, 20, 20, 70, 90])
    expect(indexAt(starts, 0)).toBe(0)
    expect(indexAt(starts, 20)).toBe(2)
    expect(indexAt(starts, 69)).toBe(2)
    expect(indexAt(starts, 500)).toBe(3)
  })
})
