import { describe, expect, it } from 'vitest'
import { DOMParser as XmlParser } from '@xmldom/xmldom'
import { numberInk, styleAt, type GridCell, type GridSheet } from './xlsx-cells'
import { literal, parseRanges, readRules } from './xlsx-conditional'
import { lines, Looks, readExtras, stronger, tableLook, type Table } from './xlsx-look'
import { gridCell } from './xlsx-model'
import { columnFormats, conditionalXml, encode, scanCells } from './xlsx-scan'
import { builtInTable, colorsOf, edge, fontName, reader, readStyles, tinted, type Format } from './xlsx-styles'
import { mapOf, themeOf } from './theme'

const parse = (text: string) => new XmlParser().parseFromString(text, 'application/xml') as unknown as Document
const theme = themeOf(parse('<theme><themeElements><clrScheme><dk1><sysClr val="windowText" lastClr="000000"/></dk1><lt1><sysClr val="window" lastClr="FFFFFF"/></lt1><accent1><srgbClr val="4472C4"/></accent1></clrScheme></themeElements></theme>').documentElement, mapOf(undefined))
const stylesOf = (body: string) => reader(parse(`<styleSheet>${body}</styleSheet>`).documentElement, theme, parse)
const sheetOf = (rows: (number | string | null)[][], more: Partial<GridSheet> = {}): GridSheet => ({
  name: 'S', path: '', hidden: 0, rows: 100, columns: 26, cut: null, columnPx: {}, rowPx: {}, defaultColumnPx: 64, defaultRowPx: 20, merges: [], gridLines: true, leftOut: [],
  data: rows.map(row => Object.fromEntries(row.flatMap((value, c): [number, GridCell][] => value === null ? [] : [[c, typeof value === 'number' ? { text: String(value), kind: 'n', v: value } : { text: value, kind: 's' }]]))), ...more
})

describe('XLSX cell formats (styles.xml)', () => {
  it('resolves rgb, theme with tint, indexed and custom indexed colors', () => {
    const color = colorsOf(theme)
    expect(color({ rgb: 'FF1F3864' })).toBe('#1F3864')
    expect(color({ theme: '0' })).toBe('#FFFFFF')
    expect(color({ theme: '1' })).toBe('#000000')
    // Excel says D9E1F2 (Azul, Ênfase 1, Mais Claro 80%), a unit apart by rounding.
    expect(color({ theme: '4', tint: '0.79998168889431442' })).toBe('#DAE3F3')
    expect(color({ theme: '4', tint: '-0.249977111117893' })).toBe('#2F5597')
    expect(color({ indexed: '10' })).toBe('#FF0000')
    expect(color({ indexed: '64' })).toBe('#000000')
    expect(stylesOf('<colors><indexedColors><rgbColor rgb="00112233"/></indexedColors></colors>').color({ indexed: '0' })).toBe('#112233')
    expect(color({ indexed: '900' })).toBeUndefined()
    expect(color({ theme: '99' })).toBeUndefined()
    expect(color({ rgb: 'red;url(x)' })).toBeUndefined()
    expect(tinted('#000000', 0.5)).toBe('#808080')
  })
  it('reads fonts, fills, borders and alignment of a cell format', () => {
    const styles = stylesOf(`
      <fonts><font><sz val="11"/><name val="Calibri"/></font><font><b/><i val="0"/><u val="double"/><strike/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Times New Roman"/><vertAlign val="superscript"/></font></fonts>
      <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4"/><bgColor indexed="64"/></patternFill></fill>
        <fill><gradientFill degree="90"><stop position="0"><color rgb="FFFFFFFF"/></stop><stop position="1"><color theme="4"/></stop></gradientFill></fill></fills>
      <borders><border/><border><left/><top style="thin"><color auto="1"/></top><bottom style="double"><color rgb="FFFF0000"/></bottom></border></borders>
      <cellXfs><xf/><xf fontId="1" fillId="2" borderId="1"><alignment horizontal="center" vertical="top" wrapText="1" textRotation="135" indent="2"/></xf><xf fillId="1"/><xf fillId="3"/></cellXfs>`)
    expect(styles.normal).toEqual({ font: 'Calibri', size: 11, color: '#000000' })
    expect(styles.cell(1)).toEqual({
      font: 'Times New Roman', size: 16, bold: true, italic: false, strike: true, underline: 'double', color: '#FFFFFF', script: 'super', fill: '#4472C4',
      top: edge('thin', '#000000'), bottom: edge('double', '#FF0000'), horizontal: 'center', vertical: 'top', wrap: true, rotation: -45, indent: 2
    })
    expect(styles.cell(2).fill).toBe('#DFDFDF')
    expect(styles.cell(3).fill).toBe('linear-gradient(180deg, #FFFFFF 0%, #4472C4 100%)')
  })
  it('takes from the named style only what the cell format does not say', () => {
    const styles = stylesOf(`<fonts><font/><font><b/></font></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills>
      <cellStyleXfs><xf/><xf fontId="1" fillId="1"><alignment horizontal="right"/></xf></cellStyleXfs>
      <cellXfs><xf/><xf xfId="1"/><xf xfId="1" fontId="0" fillId="0" applyAlignment="1"/></cellXfs>`)
    expect(styles.cell(1)).toMatchObject({ bold: true, fill: '#00FF00', horizontal: 'right' })
    expect(styles.cell(2)).toEqual({})
  })
  it('falls back to the default for hostile or missing values', async () => {
    const styles = stylesOf(`<fonts><font><sz val="1e999"/><name val="x&quot;; } body{background:url(https://a.b)"/><color theme="constructor"/></font></fonts>
      <borders><border><left style="constructor"/><top style="__proto__"/></border></borders><fills><fill><patternFill patternType="toString"/></fill></fills>
      <cellXfs><xf fontId="-1" fillId="999999" borderId="NaN"><alignment textRotation="abc" indent="-5" horizontal="constructor"/></xf><xf fontId="0" borderId="0" fillId="0"/></cellXfs>`)
    expect(styles.cell(0)).toEqual({})
    const { font, ...rest } = styles.cell(1)
    expect(font).not.toMatch(/["';{}()]/)
    expect(rest).toEqual({})
    expect(styles.cell(70_000)).toEqual(styles.cell(0))
    expect(styles.dxf(3)).toBeUndefined()
    expect(fontName('"a", b')).toBe('a b')
    expect(JSON.stringify(styles.cell(1))).not.toMatch(/NaN|Infinity/)
    const none = await readStyles({ has: () => false, text: async () => '' }, parse)
    expect(none.normal).toEqual({ font: 'Calibri', size: 11, color: '#000000' })
    expect(none.color({ theme: '4' })).toBe('#4472C4')
  })
  it('reads the runs of a shared string', () => {
    const styles = stylesOf('')
    expect(styles.runs('<r><t xml:space="preserve">Um </t></r><r><rPr><b/><color rgb="FFFF0000"/><rFont val="Arial"/></rPr><t>dois</t></r>')).toEqual([{ text: 'Um ', font: {} }, { text: 'dois', font: { bold: true, color: '#FF0000', font: 'Arial' } }])
    expect(styles.runs('<t>só texto</t>')).toBeNull()
  })
})

describe('XLSX formats of the cells of a sheet', () => {
  it('keeps the format of each cell by row in runs, with row and column defaults', () => {
    const xml = '<worksheet><cols><col min="2" max="3" style="7"/><col min="5" max="99999999" style="8"/></cols><sheetData><row r="2" s="5" customFormat="1"><c r="A2" s="1"/><c r="B2" s="1"><v>1</v></c><c r="C2"/></row><row r="3" s="4"><c s="2"/><c s="2"/></row>' +
      '<x:row r="4"><x:c r="A4" s="70000"/></x:row><row r="50"><c r="A50" s="3"/></row></sheetData><c r="A1" s="9"/></worksheet>'
    const heard: string[] = [], bytes = encode(xml), { styles, start, formatted } = scanCells(bytes, 10, (row, column, format) => heard.push(`${row}:${column}=${format}`))
    expect(formatted).toBe(true)
    expect(heard).toEqual(['1:0=1', '1:1=1', '2:0=2', '2:1=2'])
    const sheet = { styles, columnStyles: columnFormats(new TextDecoder().decode(bytes.subarray(0, start))) }
    expect(sheet.columnStyles).toEqual([[1, 2, 7], [4, 16383, 8]])
    // Row 2: its cells, then the row's own format; row 3's needs customFormat; elsewhere the column's.
    expect([0, 1, 2, 3].map(c => styleAt(sheet, 1, c))).toEqual([1, 1, 0, 5])
    expect([0, 1, 2, 3].map(c => styleAt(sheet, 2, c))).toEqual([2, 2, 7, 0])
    expect([styleAt(sheet, 0, 1), styleAt(sheet, 3, 0), styleAt(sheet, 60, 4)]).toEqual([7, 0, 8])
  })
  it('shares the entries of equal rows and survives a cut or a hostile text', () => {
    const rows = Array.from({ length: 1000 }, (_, r) => `<row r="${r + 1}"><c r="A${r + 1}" s="${r % 2 + 1}"/><c r="ZZZ${r + 1}" s="1"/></row>`).join('')
    const { styles } = scanCells(encode(`<worksheet><sheetData>${rows}</sheetData></worksheet>`), 1000, () => {})
    expect(styles!.runs.length).toBeLessThan(20)
    for (const text of ['', '<', '<sheetData><row r="1', '<sheetData><row r="-1"><c r="1A" s="x"/><c r="A1" s="1"/><c r="A1" s="2"/>', '<sheetData><c s="1"/>']) expect(() => scanCells(encode(text), 5, () => {})).not.toThrow()
  })
  it('takes the conditional formats after the cells with the prefixes the sheet declares', () => {
    const xml = '<worksheet xmlns="m" xmlns:r="r"><sheetData><row/></sheetData><conditionalFormatting sqref="A1"><cfRule type="top10"/></conditionalFormatting><extLst><ext xmlns:x14="x"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="n"><xm:sqref>A1</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>'
    const found = conditionalXml(encode(xml))!
    expect(found.cut).toBe(false)
    expect(Array.from(parse(found.xml).documentElement.childNodes).map(node => (node as Element).localName)).toEqual(['conditionalFormatting', 'conditionalFormatting'])
    expect(conditionalXml(encode('<worksheet><sheetData/></worksheet>'))).toBeNull()
  })
  it('gives the number format its color and splits an accounting value', () => {
    expect(numberInk('0;[Red]-0', -1)).toBe('#FF0000')
    expect(numberInk('0;[Red]-0', 1)).toBeUndefined()
    expect(numberInk('[Blue][>=100]0;[Color10]0', 5)).toBe('#008000')
    expect(numberInk('[Blue][>=100]0;[Color10]0', 100)).toBe('#0000FF')
    expect(numberInk('"[Red]"0', 1)).toBeUndefined()
    const cell = gridCell({ t: 'n', v: 4500, z: '_-"R$"\\ * #,##0.00_-;\\-"R$"\\ * #,##0.00_-' }, () => undefined, false)!
    expect([cell.text.slice(0, cell.split).trim(), cell.text.slice(cell.split).trim()]).toEqual(['R$', '4.500,00'])
  })
})

describe('XLSX lines between cells', () => {
  const thin = edge('thin', '#000000')!, thick = edge('thick', '#FF0000')!
  it('draws one line between neighbours, the stronger of the two', () => {
    expect(stronger(thin, thick)).toBe(thick)
    expect(stronger(thick, thin)).toBe(thick)
    expect(stronger(undefined, thin)).toBe(thin)
    const formats: Record<string, Format> = { '0:0': { right: thin, bottom: thin }, '0:1': { left: thick, bottom: thin } }
    const { across, down } = lines([0, 1], [0, 1], (r, c) => formats[`${r}:${c}`] ?? {}, () => false)
    expect(down).toEqual([{ at: 1, from: 0, to: 0, edge: thick }])
    expect(across).toEqual([{ at: 1, from: 0, to: 1, edge: thin }])
  })
  it('gives a merge only its outer lines and skips hidden rows', () => {
    const all = { left: thin, right: thin, top: thin, bottom: thin }
    const { across, down } = lines([0, 5], [0, 1], () => all, () => true)
    expect(across.map(({ at, from, to }) => [at, from, to])).toEqual([[0, 0, 1], [6, 0, 1]])
    expect(down.map(({ at, from, to }) => [at, from, to])).toEqual([[0, 0, 5], [2, 0, 5]])
  })
})

describe('XLSX conditional formats', () => {
  const styles = stylesOf('<dxfs><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf><dxf><font><b/></font><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf></dxfs>')
  const rulesOf = (sheet: GridSheet, body: string) => readRules(parse(`<rules>${body}</rules>`).documentElement, sheet, styles)
  const block = (sqref: string, ...rules: string[]) => `<conditionalFormatting sqref="${sqref}">${rules.join('')}</conditionalFormatting>`
  // Which rows of column A a rule formats.
  const hit = (values: (number | string | null)[], attributes: string, inner = '') => {
    const rules = rulesOf(sheetOf(values.map(value => [value])), block(`A1:A${values.length}`, `<cfRule dxfId="0" priority="1" ${attributes}>${inner}</cfRule>`))
    expect(rules.skipped).toBeNull()
    return values.flatMap((_, r) => rules.at(r, 0) ? [r] : [])
  }
  it('compares with literals as Excel orders them', () => {
    expect(hit([1, 5, 'x', null], 'type="cellIs" operator="greaterThan"', '<formula>4</formula>')).toEqual([1, 2])
    expect(hit([1, 5, null], 'type="cellIs" operator="between"', '<formula>1</formula><formula>4.5</formula>')).toEqual([0])
    expect(hit(['Pago', 'aberto'], 'type="cellIs" operator="equal"', '<formula>"pago"</formula>')).toEqual([0])
    expect([literal('"a""b"'), literal('-1.5E2'), literal('50%'), literal('TRUE'), literal('$A$1'), literal('A1>2')]).toEqual(['a"b', -150, 0.5, true, undefined, undefined])
  })
  it('finds texts, blanks, repeated values, the top and the average', () => {
    expect(hit(['Atrasado', 'em dia', null], 'type="containsText" operator="containsText" text="ATRAS"')).toEqual([0])
    expect(hit(['Atrasado', 'em dia'], 'type="notContainsText" operator="notContains" text="atras"')).toEqual([1])
    expect(hit(['ab', 'ba'], 'type="beginsWith" text="a"')).toEqual([0])
    expect(hit(['ab', 'ba'], 'type="endsWith" text="a"')).toEqual([1])
    expect(hit(['a', null], 'type="containsBlanks"')).toEqual([1])
    expect(hit([1, 'x', 'X', 1, 2], 'type="duplicateValues"')).toEqual([0, 1, 2, 3])
    expect(hit([1, 'x', 'X', 1, 2, null], 'type="uniqueValues"')).toEqual([4])
    expect(hit([5, 1, 9, 7], 'type="top10" rank="2"')).toEqual([2, 3])
    expect(hit([5, 1, 9, 7], 'type="top10" rank="25" percent="1" bottom="1"')).toEqual([1])
    expect(hit([1, 2, 9], 'type="aboveAverage"')).toEqual([2])
    expect(hit([1, 2, 9], 'type="aboveAverage" aboveAverage="0"')).toEqual([0, 1])
  })
  it('follows the priority and stops where it is told to', () => {
    const sheet = sheetOf([[10]]), rule = (dxf: number, priority: number, stop = '') => `<cfRule type="cellIs" dxfId="${dxf}" priority="${priority}" operator="greaterThan" ${stop}><formula>1</formula></cfRule>`
    const both = rulesOf(sheet, block('A1', rule(1, 2), rule(0, 1)))
    expect(both.at(0, 0)).toEqual({ dxfs: [0, 1] })
    expect(new Looks(styles, sheet, [], both).at(0, 0).format).toMatchObject({ fill: '#FFC7CE', color: '#9C0006', bold: true })
    expect(rulesOf(sheet, block('A1', rule(1, 2), rule(0, 1, 'stopIfTrue="1"'))).at(0, 0)).toEqual({ dxfs: [0] })
  })
  it('colors a scale and measures data bars, negative ones from the axis', () => {
    const sheet = sheetOf([[0], [5], [10], ['x']])
    const scale = rulesOf(sheet, block('A1:A4', '<cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FFFFFF00"/><color rgb="FF00FF00"/></colorScale></cfRule>'))
    expect([0, 1, 2, 3].map(r => scale.at(r, 0)?.scale?.color)).toEqual(['#FF0000', '#FFFF00', '#00FF00', undefined])
    const bar = '<cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar>'
    expect(rulesOf(sheet, block('A1:A4', `${bar}</cfRule>`)).at(1, 0)?.bar).toMatchObject({ from: 0, to: 0.5, color: '#638EC6', solid: false })
    const signed = rulesOf(sheetOf([[-5], [5]]), block('A1:A2', `${bar}<extLst><ext><id>{1}</id></ext></extLst></cfRule>`) +
      '<conditionalFormatting><cfRule type="dataBar" id="{1}"><dataBar minLength="0" maxLength="100" gradient="0"><cfvo type="autoMin"/><cfvo type="autoMax"/><negativeFillColor rgb="FFFF0000"/></dataBar></cfRule><sqref>A1:A2</sqref></conditionalFormatting>')
    expect(signed.skipped).toBeNull()
    expect(signed.at(0, 0)?.bar).toEqual({ from: 0, to: 0.5, color: '#FF0000', solid: true, reversed: false, axis: 0.5 })
    expect(signed.at(1, 0)?.bar).toMatchObject({ from: 0.5, to: 1, color: '#638EC6' })
  })
  it('says which rules it does not evaluate, and bounds hostile ones', () => {
    const sheet = sheetOf([[1]])
    const rules = rulesOf(sheet, block('A1', '<cfRule type="expression" dxfId="0"><formula>A1&gt;0</formula></cfRule>', '<cfRule type="iconSet"/>', '<cfRule type="cellIs" operator="equal"><formula>$B$1</formula></cfRule>'))
    expect(rules.skipped).toBe('parte da formatação condicional (regras com fórmula, ícones)')
    expect(rules.at(0, 0)).toBeNull()
    const wide = rulesOf(sheetOf(Array.from({ length: 40_000 }, () => [1])), block('A1:XFD1048576', '<cfRule type="duplicateValues" dxfId="0"/>'))
    expect(wide.skipped).toContain('intervalos grandes demais')
    expect(rulesOf(sheet, Array.from({ length: 1100 }, () => block('A1', '<cfRule type="containsErrors"/>')).join('')).skipped).toContain('limite')
    expect(rulesOf(sheet, block('A1', '<cfRule type="constructor"/>', '<cfRule type="cellIs" operator="toString"><formula>1</formula></cfRule>', '<cfRule type="colorScale"/>', '<cfRule type="dataBar"/>', '<cfRule type="cellIs" operator="equal" dxfId="99"><formula>1</formula></cfRule>')).at(0, 0)).toEqual({ dxfs: [99] })
    expect(new Looks(styles, sheet, [], rulesOf(sheet, block('A1', '<cfRule type="cellIs" operator="equal" dxfId="99"><formula>1</formula></cfRule>'))).at(0, 0).format).toEqual({})
    expect(parseRanges('A1:B2 $C$3 D:E 2:3 lixo ZZZZ9')).toEqual([[0, 0, 1, 1], [2, 2, 2, 2], [0, 3, 1048575, 4], [1, 0, 2, 16383]])
  })
})

describe('XLSX tables and comments', () => {
  const styles = stylesOf('<fonts><font/><font><color rgb="FF123456"/></font></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFABCDEF"/></patternFill></fill></fills><cellXfs><xf/><xf fontId="1" fillId="1"/></cellXfs><dxfs><dxf><font><b/></font></dxf></dxfs><tableStyles><tableStyle name="Meu"><tableStyleElement type="headerRow" dxfId="0"/><tableStyleElement type="wholeTable" dxfId="77"/></tableStyle></tableStyles>')
  const table: Table = { range: [0, 0, 3, 1], style: 'TableStyleMedium2', header: true, totals: false, rowStripes: true, columnStripes: false, first: false, last: false, filter: true }
  it('maps the built-in styles to the family and the accent, and reads the workbook\'s own', () => {
    expect(styles.table('TableStyleMedium2')!.headerRow).toMatchObject({ bold: true, color: '#FFFFFF', fill: '#4472C4' })
    expect(styles.table('TableStyleMedium2')!.firstRowStripe).toEqual({ fill: '#DAE3F3' })
    expect(styles.table('Meu')).toEqual({ headerRow: { bold: true } })
    const color = (at: number, tint = 0) => colorsOf(theme)({ theme: String(at), tint: String(tint) })!
    for (const [family, count] of [['Light', 21], ['Medium', 28], ['Dark', 11]] as const) {
      for (let i = 1; i <= count; i++) expect(JSON.stringify(builtInTable(`TableStyle${family}${i}`, color))).toMatch(/#[0-9A-F]{6}/)
      expect(builtInTable(`TableStyle${family}${count + 1}`, color)).toBeUndefined()
    }
  })
  it('bands the rows, and lets the cell\'s own format win', () => {
    const looks = new Looks(styles, sheetOf([['a', 'b'], [1, 2], [3, 4], [5, 6]], { styles: { rows: Uint32Array.of(0, 1), runs: Uint16Array.of(0, 65535, 1, 1, 1, 1) } }), [table])
    expect(looks.at(0, 0).format).toMatchObject({ bold: true, fill: '#4472C4', color: '#FFFFFF' })
    expect(looks.at(1, 0).format.fill).toBe('#DAE3F3')
    expect(looks.at(1, 1).format).toMatchObject({ fill: '#ABCDEF', color: '#123456' })
    expect(looks.at(2, 0).format.fill).toBeUndefined()
    expect(looks.at(2, 0).format).toBe(looks.at(2, 0).format)
    expect(looks.at(4, 0).format).toEqual({})
    expect(new Looks(styles, sheetOf([]), [{ ...table, style: 'Outro' }]).unknown).toEqual(['Outro'])
    // The outer lines on the table's edges, the inner ones between its cells.
    const style = { wholeTable: { top: edge('thick', '#000000'), innerH: edge('thin', '#000000') } }
    expect(tableLook(table, style, 0, 0).format).toEqual({ top: edge('thick', '#000000'), bottom: edge('thin', '#000000') })
  })
  it('reads a sheet\'s tables and comments, threads before their old-style copy', async () => {
    const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://x/relationships/${type}" Target="${target}"/>`
    const files: Record<string, string> = {
      'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships>${rel('1', 'table', '../tables/table1.xml')}${rel('2', 'comments', '../comments1.xml')}${rel('3', 'threadedComment', '../threadedComments/t1.xml')}${rel('4', 'table', '../falta.xml')}</Relationships>`,
      'xl/tables/table1.xml': '<table ref="A1:B4"><autoFilter ref="A1:B4"/><tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>',
      'xl/comments1.xml': '<comments><commentList><comment ref="A1"><text><r><t>[Threaded comment]</t></r></text></comment><comment ref="B2"><text><r><t>Ana:</t></r><r><t> conferir</t></r></text></comment></commentList></comments>',
      'xl/threadedComments/t1.xml': '<ThreadedComments><threadedComment ref="A1"><text>Certo?</text></threadedComment><threadedComment ref="A1"><text>Sim</text></threadedComment></ThreadedComments>'
    }
    const { tables, comments } = await readExtras({ has: name => name in files, text: async name => files[name] }, parse, 'xl/worksheets/sheet1.xml')
    expect(tables).toEqual([table])
    expect([...comments]).toEqual([['0:0', 'Certo?\nSim'], ['1:1', 'Ana: conferir']])
  })
})
