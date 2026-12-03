import {
  FILE_EXTRACT_TEXT_BYTES, FILE_EXTRACT_UNITS, XLSX_CELL_CHARS, XLSX_DIFF_BYTES, XLSX_MAX_COLUMNS,
  XLSX_MAX_DIFF, XLSX_MAX_ROWS, XLSX_MAX_SHEETS, XLSX_PAGE_CELLS, XLSX_READ_PART_BYTES, XlsxSheetName, fileJsonString,
  type XlsxCellContent, type XlsxDiff, type XlsxReadQuery, type XlsxSheet
} from '../../packages/protocol/file'
import { parser } from 'sax'
import { xlsxAddress, xlsxBounds, xlsxPoint } from '../../packages/protocol/xlsx-address'
import {
  activeContent, attribute, children, contentTypes, digest, elements, first, invalid, is, namespace,
  officeRelationships, packageTypes, protectedDocument, related, relations, xml, xmlEncoding
} from './office'
import { textFragments } from './text'
import { OfficeZip } from './zip'

const ns = namespace('spreadsheetml')
const relNs = officeRelationships.map(prefix => prefix.slice(0, -1))
const mainType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
const partType = (kind: string) => 'application/vnd.openxmlformats-officedocument.spreadsheetml.' + kind + '+xml'
const limit = () => new Error('file_limit_exceeded')
const tags = (el: Element, name: string) => elements(el, ns, name)
const child = (el: Element, name: string) => first(el, ns, name)
const serial = (node: Node) => new XMLSerializer().serializeToString(node)
const utf8 = new TextEncoder()
const spreadsheetText = (text: string) => text.replace(/_x([a-f\d]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
const relationshipsPart = (part: string) => part.replace(/(^|\/)([^/]+)$/, '$1_rels/$2.rels')
const maxXmlBytes = XLSX_READ_PART_BYTES
const spreadsheetXml = (zip: OfficeZip, path: string, kind: string) => xml(zip, path, ns, kind, maxXmlBytes)

type Cells = Map<string, XlsxCellContent>
type SheetPart = { name: string; path: string; kind: 'worksheet' | 'chartsheet' }
type Sheet = SheetPart & { info: XlsxSheet; cells: Cells }
type BookDirectory = { path: string; sheets: SheetPart[]; stringsPath?: string; chain?: { path: string; id: string } }
type Book = Omit<BookDirectory, 'sheets'> & { sheets: Sheet[] }
type Formula = NonNullable<XlsxCellContent['formula']>
type WorkingCell = { value: XlsxCellContent['savedValue']; formula: Formula | null; sharedId?: string }

function richText(node: Element): string {
  // Phonetic runs have their own text. Only the displayed string and rich-text runs form the cell value.
  const runs = children(node).flatMap(el => is(el, ns, 't') ? [el] : is(el, ns, 'r') ? [child(el, 't')] : [])
  return spreadsheetText(runs.map(run => run?.textContent ?? '').join(''))
}

function readValue(cell: Element, stringAt: (index: number) => string | undefined): WorkingCell['value'] {
  const kind = cell.getAttribute('t') || 'n'
  const inline = child(cell, 'is')
  const raw = child(cell, 'v')?.textContent
  if (kind === 'inlineStr') return inline ? { type: 'string', text: richText(inline) } : null
  if (raw === undefined || raw === null || (raw === '' && kind !== 'str')) return null
  if (kind === 's') {
    const text = /^\d+$/.test(raw) ? stringAt(Number(raw)) : undefined
    if (text === undefined) throw invalid()
    return { type: 'string', text }
  }
  switch (kind) {
    case 'str': return { type: 'string', text: spreadsheetText(raw) }
    case 'n': return { type: 'number', text: raw }
    case 'b': return { type: 'boolean', text: raw }
    case 'e': return { type: 'error', text: raw }
    case 'd': return { type: 'date', text: raw }
    default: throw invalid()
  }
}

function readFormula(node: Element, cell: string): Pick<WorkingCell, 'formula' | 'sharedId'> {
  const kind = node.getAttribute('t') || 'normal'
  const text = node.textContent ?? ''
  const rawRange = node.getAttribute('ref')
  const range = rawRange && xlsxBounds(rawRange) ? rawRange : undefined
  if (rawRange && !range) throw invalid()
  if (kind === 'normal') {
    if (!text) throw invalid()
    return { formula: { kind, text } }
  }
  if (kind === 'shared') {
    const sharedId = node.getAttribute('si')
    if (!sharedId || !/^\d{1,10}$/.test(sharedId)) throw invalid()
    if (!text) return { formula: null, sharedId }
    if (!range) throw invalid()
    return { formula: { kind, text, range, origin: cell }, sharedId }
  }
  if ((kind !== 'array' && kind !== 'dataTable') || !range || (kind === 'array' && !text)) throw invalid()
  const attributes: Record<string, string> = {}
  for (const attr of ['r1', 'r2', 'dt2D', 'dtr', 'del1', 'del2']) {
    const value = node.getAttribute(attr)
    if (value !== null && value !== '') {
      if (value.length > 40) throw invalid()
      attributes[attr] = value
    }
  }
  return { formula: { kind, text, range, origin: cell, ...(Object.keys(attributes).length ? { attributes } : {}) } }
}

function rowIndex(node: Element, previous: number): number {
  const row = node.getAttribute('r')
  if (row) {
    if (!/^[1-9]\d{0,6}$/.test(row)) throw invalid()
    return Number(row)
  }
  const address = child(node, 'c')?.getAttribute('r')
  return (address && xlsxPoint(address)?.row) || previous + 1
}

function sharedExpression(text: string, origin: string, address: string): string {
  if (origin === address) return text
  const from = xlsxPoint(origin)!, to = xlsxPoint(address)!
  const rowOffset = to.row - from.row, columnOffset = to.column - from.column
  const rowNumber = (token: string) => Number(token.replace('$', '')) + (token.startsWith('$') ? 0 : rowOffset)
  const columnNumber = (token: string) => (xlsxPoint(token + '1')?.column ?? NaN) + (token.startsWith('$') ? 0 : columnOffset)
  const rowLabel = (token: string) => {
    const row = rowNumber(token)
    return row > 0 && row <= XLSX_MAX_ROWS ? (token.startsWith('$') ? '$' : '') + row : '#REF!'
  }
  const columnLabel = (token: string) => {
    const column = columnNumber(token)
    return column > 0 && column <= XLSX_MAX_COLUMNS ? (token.startsWith('$') ? '$' : '') + xlsxAddress(1, column).slice(0, -1) : '#REF!'
  }
  // Quoted strings, sheet names and structured-reference brackets can contain text that looks like A1.
  const tokens = /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|(?<![\p{L}\p{N}_.\\])(?:\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?[1-9]\d{0,6}:\$?[1-9]\d{0,6}|\$?[A-Z]{1,3}\$?[1-9]\d{0,6})(?![\p{L}\p{N}_.\\[!])(?!\s*\()/giu
  return text.replace(tokens, token => {
    if (['"', "'", '['].includes(token[0])) return token
    if (token.includes(':')) {
      const [left, right] = token.split(':')
      if (/^\$?\d/.test(left)) {
        if ([left, right].some(part => Number(part.replace('$', '')) > XLSX_MAX_ROWS)) return token
        return rowLabel(left) + ':' + rowLabel(right)
      }
      if (![left, right].every(part => xlsxPoint(part + '1'))) return token
      return columnLabel(left) + ':' + columnLabel(right)
    }
    if (!xlsxPoint(token)) return token
    const [, column, row] = /^(\$?[A-Z]+)(\$?\d+)$/i.exec(token)!
    const nextColumn = columnLabel(column), nextRow = rowLabel(row)
    return nextColumn === '#REF!' || nextRow === '#REF!' ? '#REF!' : nextColumn + nextRow
  })
}

function cellContent(cell: WorkingCell, address: string, shared: Map<string, Formula>): XlsxCellContent {
  let formula = cell.formula ?? (cell.sharedId ? shared.get(cell.sharedId) : null)
  if (formula === undefined) throw invalid()
  if (formula?.kind === 'shared') {
    const point = xlsxPoint(address)!
    const { start, end } = xlsxBounds(formula.range!)!
    if (point.row < start.row || point.row > end.row || point.column < start.column || point.column > end.column) throw invalid()
    if (formula.origin !== address) formula = { ...formula, text: sharedExpression(formula.text, formula.origin!, address) }
  }
  if ((formula?.text.length ?? 0) > XLSX_CELL_CHARS || (cell.value?.text.length ?? 0) > XLSX_CELL_CHARS) throw invalid()
  return { formula, savedValue: cell.value,
    state: formula ? (cell.value ? 'formula_cached' : 'formula_without_cached_value') : 'value' }
}

function sheetInfo(name: string, raw: string | null | undefined, rows: number, columns: number, minRow: number, minColumn: number): XlsxSheet {
  const computed = rows ? xlsxAddress(minRow, minColumn) : null
  const extent = raw && xlsxBounds(raw)
  const dimension = extent ? raw! : computed && (minRow === rows && minColumn === columns ? computed : computed + ':' + xlsxAddress(rows, columns))
  return {
    name, dimension, rows: extent ? Math.max(rows, extent.end.row) : rows,
    columns: extent ? Math.max(columns, extent.end.column) : columns
  }
}

function worksheet(root: Element, name: string, strings: string[], count: () => void, account: (value: unknown) => void): Pick<Sheet, 'info' | 'cells'> {
  if (['sheetProtection', 'protectedRanges'].some(tag => tags(root, tag).length)) throw protectedDocument()
  const data = child(root, 'sheetData')
  if (!data) throw invalid()
  const pending = new Map<string, WorkingCell>(), shared = new Map<string, Formula>()
  const seen = new Set<string>(), rowsSeen = new Set<number>()
  let row = 0, rows = 0, columns = 0, minRow = Infinity, minColumn = Infinity
  for (const rowNode of children(data).filter(el => is(el, ns, 'row'))) {
    row = rowIndex(rowNode, row)
    if (row > XLSX_MAX_ROWS || rowsSeen.has(row)) throw invalid()
    rowsSeen.add(row)
    let column = 0
    for (const cell of children(rowNode).filter(el => is(el, ns, 'c'))) {
      count()
      const address = cell.getAttribute('r') || xlsxAddress(row, column + 1)
      const point = xlsxPoint(address)
      if (!point || address !== xlsxAddress(point.row, point.column) || point.row !== row || seen.has(address)) throw invalid()
      seen.add(address)
      column = point.column
      rows = Math.max(rows, row)
      columns = Math.max(columns, column)
      minRow = Math.min(minRow, row)
      minColumn = Math.min(minColumn, column)
      const node = child(cell, 'f')
      const expr = node ? readFormula(node, address) : { formula: null }
      const value = readValue(cell, index => strings[index])
      if (expr.formula && expr.sharedId) {
        if (shared.has(expr.sharedId)) throw invalid()
        shared.set(expr.sharedId, expr.formula)
      }
      if (value || node) pending.set(address, { ...expr, value })
    }
  }
  const info = sheetInfo(name, child(root, 'dimension')?.getAttribute('ref'), rows, columns, minRow, minColumn)
  const cells: Cells = new Map()
  for (const [address, cell] of pending) {
    const content = cellContent(cell, address, shared)
    account({ cell: address, ...content })
    cells.set(address, content)
  }
  return { info, cells }
}

async function bookDirectory(zip: OfficeZip): Promise<BookDirectory> {
  const typeOf = await packageTypes(zip)
  const path = related(await relations(zip), '', 'officeDocument')
  if (!path) throw invalid()
  if (typeOf(path) === 'application/vnd.ms-excel.sheet.binary.macroEnabled.main' ||
      /\.bin$/i.test(path)) throw activeContent()
  if (typeOf(path) !== mainType) throw invalid()
  const root = await spreadsheetXml(zip, path, 'workbook')
  const sharing = child(root, 'fileSharing')
  if (tags(root, 'workbookProtection').length || (sharing && ['reservationPassword', 'hashValue', 'algorithmName']
    .some(name => sharing.hasAttribute(name)))) throw protectedDocument()
  const links = await relations(zip, path)
  if (links.some(link => /macrosheet$/i.test(link.kind))) throw activeContent()
  const stringsPath = related(links, path, 'sharedStrings')
  const chainPath = related(links, path, 'calcChain')
  const chainLink = links.find(link => officeRelationships.some(prefix => link.kind === prefix + 'calcChain'))
  if (chainPath && (typeOf(chainPath) !== partType('calcChain') || !zip.has(chainPath))) throw invalid()
  if (stringsPath && (typeOf(stringsPath) !== partType('sharedStrings') || !zip.has(stringsPath))) throw invalid()
  const list = child(root, 'sheets')
  if (!list) throw invalid()
  const entries = children(list)
  if (entries.length > XLSX_MAX_SHEETS) throw limit()
  if (!entries.length) throw invalid()
  const names = new Set<string>(), paths = new Set<string>(), sheets: SheetPart[] = []
  for (const entry of entries) {
    if (!is(entry, ns, 'sheet')) throw invalid()
    const name = XlsxSheetName.safeParse(entry.getAttribute('name')), id = attribute(entry, relNs, 'id')
    if (!name.success || !id || names.has(name.data.toLowerCase())) throw invalid()
    const sheetPath = related(links, path, 'worksheet', id)
    const chartPath = related(links, path, 'chartsheet', id)
    const location = sheetPath ?? chartPath
    const kind = sheetPath ? 'worksheet' : 'chartsheet'
    if (!location || typeOf(location) !== partType(kind) || paths.has(location) || !zip.has(location)) throw invalid()
    names.add(name.data.toLowerCase())
    paths.add(location)
    sheets.push({ name: name.data, path: location, kind })
  }
  return { path, sheets, stringsPath, chain: chainPath && chainLink ? { path: chainPath, id: chainLink.id } : undefined }
}

async function workbook(zip: OfficeZip, directory: BookDirectory): Promise<Book> {
  const strings: string[] = []
  let stringBytes = 0, cellCount = 0, bytes = 0
  if (directory.stringsPath) {
    for (const item of tags(await spreadsheetXml(zip, directory.stringsPath, 'sst'), 'si')) {
      const text = richText(item)
      stringBytes += utf8.encode(text).length
      if (strings.length >= FILE_EXTRACT_UNITS || text.length > XLSX_CELL_CHARS || stringBytes > FILE_EXTRACT_TEXT_BYTES) throw limit()
      strings.push(text)
    }
  }
  const count = () => { if (++cellCount > FILE_EXTRACT_UNITS) throw limit() }
  const account = (value: unknown) => {
    bytes += utf8.encode(JSON.stringify(value)).length
    if (bytes > FILE_EXTRACT_TEXT_BYTES) throw limit()
  }
  const sheets: Sheet[] = []
  for (const part of directory.sheets) {
    const root = await spreadsheetXml(zip, part.path, part.kind)
    const sheet = part.kind === 'worksheet' ? worksheet(root, part.name, strings, count, account)
      : { info: sheetInfo(part.name, null, 0, 0, 0, 0), cells: new Map() as Cells }
    if (part.kind === 'chartsheet' && tags(root, 'sheetProtection').length) throw protectedDocument()
    account(sheet.info)
    sheets.push({ ...part, ...sheet })
  }
  await zip.verifyRemaining()
  return { ...directory, sheets }
}

async function scanSheet(zip: OfficeZip, part: SheetPart): Promise<XlsxSheet> {
  const xml = parser(true, { xmlns: true, strictEntities: true, position: false })
  const stack: string[] = []
  let seenRoot = false, seenData = false, dimension: string | undefined
  let rows = 0, columns = 0, minRow = Infinity, minColumn = Infinity
  let row = 0, column = 0, explicitRow = false
  xml.onerror = xml.ondoctype = () => { throw invalid() }
  xml.onopentag = tag => {
    if (stack.length >= 256) throw limit()
    const name = ns.includes(tag.uri) ? tag.local : ''
    const depth = stack.length
    const parent = stack.at(-1)
    stack.push(name)
    if (depth === 0) {
      if (seenRoot || name !== part.kind) throw invalid()
      seenRoot = true
    }
    if (name === 'sheetProtection' || name === 'protectedRanges') throw protectedDocument()
    if (depth === 1 && name === 'sheetData') {
      if (seenData) throw invalid()
      seenData = true
    }
    if (depth === 1 && name === 'dimension') dimension = tag.attributes.ref?.value
    if (depth === 2 && name === 'row' && parent === 'sheetData') {
      const value = tag.attributes.r?.value
      if (value && !/^[1-9]\d{0,6}$/.test(value)) throw invalid()
      row = value ? Number(value) : row + 1
      explicitRow = !!value
      column = 0
    }
    if (depth === 3 && name === 'c' && parent === 'row' && stack[1] === 'sheetData') {
      const address = tag.attributes.r?.value
      const point = address ? xlsxPoint(address) : { row, column: column + 1 }
      if (!point) throw invalid()
      if (!explicitRow && column === 0) row = point.row
      if (row !== point.row || row > XLSX_MAX_ROWS || point.column > XLSX_MAX_COLUMNS) throw invalid()
      column = point.column
      rows = Math.max(rows, row)
      columns = Math.max(columns, column)
      minRow = Math.min(minRow, row)
      minColumn = Math.min(minColumn, column)
    }
  }
  xml.onclosetag = () => { stack.pop() }
  let decoder: TextDecoder | undefined
  let prefix: Uint8Array | undefined
  await zip.scan(part.path, chunk => {
    if (!decoder) {
      if (prefix) {
        const joined = new Uint8Array(prefix.length + chunk.length)
        joined.set(prefix)
        joined.set(chunk, prefix.length)
        chunk = joined
      }
      if (chunk.length < 2) { prefix = chunk; return }
      decoder = new TextDecoder(xmlEncoding(chunk), { fatal: true })
    }
    xml.write(decoder.decode(chunk, { stream: true }))
  })
  if (!decoder) throw invalid()
  xml.write(decoder.decode()).close()
  if (!seenRoot || (part.kind === 'worksheet' && !seenData)) throw invalid()
  return sheetInfo(part.name, dimension, rows, columns, minRow, minColumn)
}

const rangeError = () => new Error('file_range_invalid')
const pageXml = (zip: OfficeZip, path: string, kind: string) => {
  if (zip.size(path) > XLSX_READ_PART_BYTES) throw new Error('file_xlsx_part_limit')
  return spreadsheetXml(zip, path, kind)
}

function* numberedRows(data: Element) {
  let row = 0
  for (let element = data.firstChild; element; element = element.nextSibling) {
    if (element.nodeType !== 1 || !is(element as Element, ns, 'row')) continue
    row = rowIndex(element as Element, row)
    yield { row, node: element as Element }
  }
}

function* numberedCells(node: Element, row: number) {
  let column = 0
  for (let element = node.firstChild; element; element = element.nextSibling) {
    if (element.nodeType !== 1 || !is(element as Element, ns, 'c')) continue
    const cell = element as Element
    const address = cell.getAttribute('r') || xlsxAddress(row, column + 1)
    const point = xlsxPoint(address)
    if (!point || point.row !== row || address !== xlsxAddress(row, point.column)) throw invalid()
    column = point.column
    yield { address, column, cell }
  }
}

function pageCells(data: Element, query: XlsxReadQuery) {
  const bounds = xlsxBounds(query.range)
  if (!bounds || query.row < bounds.start.row || query.row > bounds.end.row ||
      query.column < bounds.start.column || query.column > bounds.end.column) throw rangeError()
  const { start, end } = bounds
  const last = Math.min(query.row + query.limit - 1, end.row)
  const rows = new Map<number, Element>()
  for (const { row, node } of numberedRows(data)) {
    if (row < query.row || row > last) continue
    if (rows.has(row)) throw invalid()
    rows.set(row, node)
  }
  const selected = new Map<string, Element>()
  for (const [row, node] of [...rows].sort(([a], [b]) => a - b)) {
    const first = row === query.row ? query.column : start.column
    const cells = [...numberedCells(node, row)].filter(({ column, cell }) => column >= first && column <= end.column &&
      (child(cell, 'f') || child(cell, 'v') || child(cell, 'is')))
    cells.sort((a, b) => a.column - b.column)
    for (const { address, cell } of cells) {
      if (selected.has(address)) throw invalid()
      if (selected.size === XLSX_PAGE_CELLS) return { selected, nextCell: address }
      selected.set(address, cell)
    }
  }
  return { selected }
}

async function* readSheet(zip: OfficeZip, directory: BookDirectory, query: XlsxReadQuery) {
  const part = directory.sheets.find(sheet => sheet.name === query.sheet)
  if (!part) throw rangeError()
  if (part.kind === 'chartsheet') {
    yield* unit(sheetInfo(part.name, null, 0, 0, 0, 0))
    return
  }
  const root = await pageXml(zip, part.path, part.kind)
  const data = child(root, 'sheetData')
  if (!data) throw invalid()
  yield* unit(sheetInfo(part.name, child(root, 'dimension')?.getAttribute('ref'), 0, 0, 0, 0))
  const page = pageCells(data, query)
  const strings = new Map<number, string>(), wanted = new Set<number>()
  const formulas = new Map<string, ReturnType<typeof readFormula>>()
  const shared = new Map<string, Formula>(), missing = new Set<string>()
  for (const [address, cell] of page.selected) {
    if (cell.getAttribute('t') === 's') {
      const raw = child(cell, 'v')?.textContent
      if (raw) wanted.add(Number(raw))
    }
    const node = child(cell, 'f')
    if (!node) continue
    const expression = readFormula(node, address)
    formulas.set(address, expression)
    if (expression.sharedId) {
      if (expression.formula) shared.set(expression.sharedId, expression.formula)
      else missing.add(expression.sharedId)
    }
  }
  if (wanted.size && directory.stringsPath) {
    const root = await pageXml(zip, directory.stringsPath, 'sst')
    let index = 0
    for (let item = root.firstChild; item; item = item.nextSibling) {
      if (item.nodeType !== 1 || !is(item as Element, ns, 'si')) continue
      if (wanted.delete(index)) strings.set(index, richText(item as Element))
      if (!wanted.size) break
      index++
    }
  }
  for (const id of shared.keys()) missing.delete(id)
  if (missing.size) {
    findMasters: for (const { row, node } of numberedRows(data)) {
      for (const { address, cell } of numberedCells(node, row)) {
        const formula = child(cell, 'f')
        const id = formula?.getAttribute('si')
        if (id && missing.has(id) && formula?.getAttribute('t') === 'shared' && formula.textContent) {
          const expression = readFormula(formula, address)
          shared.set(id, expression.formula!)
          missing.delete(id)
          if (!missing.size) break findMasters
        }
      }
    }
  }
  let bytes = 0
  for (const [address, cell] of page.selected) {
    const expr = formulas.get(address) ?? { formula: null }
    const value = readValue(cell, index => strings.get(index))
    if (!value && !formulas.has(address)) continue
    const output = { cell: address, ...cellContent({ ...expr, value }, address, shared) }
    const length = utf8.encode(JSON.stringify(output)).length
    if (bytes && bytes + length > 256 * 1024) {
      yield* unit({ nextCell: address })
      return
    }
    bytes += length
    yield* unit(output)
  }
  if (page.nextCell) yield* unit({ nextCell: page.nextCell })
}

const functions = new Set((
  'ABS ACOS ACOSH ACOT AND ARABIC ASIN ASINH ATAN ATAN2 ATANH AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS ' +
  'CEILING CEILING.MATH CHAR CHOOSE CHOOSECOLS CHOOSEROWS CLEAN CODE COLUMN COLUMNS CONCAT CONCATENATE COS COSH ' +
  'COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS DATE DATEDIF DATEVALUE DAY DAYS DAYS360 DECIMAL DEGREES DROP EDATE EOMONTH ' +
  'ERROR.TYPE EVEN EXACT EXP FACT FILTER FIND FIXED FLOOR FLOOR.MATH FORMULATEXT FREQUENCY GCD HLOOKUP HOUR HSTACK ' +
  'IF IFERROR IFNA IFS INDEX INT ISBLANK ISERR ISERROR ISEVEN ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER ISODD ' +
  'ISREF ISTEXT LARGE LCM LEFT LEN LET LN LOG LOG10 LOOKUP LOWER MATCH MAX MAXIFS MEDIAN MID MIN MINIFS MINUTE MOD MONTH ' +
  'MROUND N NA NETWORKDAYS NOT NOW NUMBERVALUE ODD OR PERCENTILE PERCENTILE.INC PI POWER PRODUCT PROPER QUOTIENT ' +
  'RADIANS RAND RANDARRAY RANDBETWEEN RANK RANK.EQ REPLACE REPT RIGHT ROMAN ROUND ROUNDDOWN ROUNDUP ROW ROWS ' +
  'SEARCH SECOND SEQUENCE SIGN SIN SINH SMALL SORT SORTBY SQRT STDEV STDEV.P STDEV.S SUBSTITUTE SUBTOTAL SUM SUMIF ' +
  'SUMIFS SUMPRODUCT SUMSQ SWITCH T TAKE TAN TANH TEXT TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TIME TIMEVALUE TODAY ' +
  'TOCOL TOROW TRANSPOSE TRIM TRUNC TYPE UNICHAR UNICODE UNIQUE UPPER VALUE VAR VAR.P VAR.S VLOOKUP VSTACK ' +
  'WEEKDAY WEEKNUM WORKDAY XLOOKUP XMATCH XOR YEAR YEARFRAC'
).split(' '))

function safeFormula(text: string): boolean {
  // Remove string literals and quoted local sheet names before inspecting formula tokens.
  // A quoted [workbook] reference stays visible to the external-link check.
  const tokens = text.replace(/"(?:[^"]|"")*"/g, '""').replace(/'(?:[^']|'')*'/g, name => /[\[\]|:\\/]/.test(name) ? name : "''")
  if (/[\[\]|'"\\\p{C}]/u.test(tokens.replaceAll('""', '').replaceAll("''", '').replace(/[\t\r\n]/g, ''))) return false
  for (const call of tokens.matchAll(/([\p{L}\p{N}_.]+)\s*\(/gu)) {
    const name = call[1].toUpperCase().replace(/^_XLFN\./, '').replace(/^_XLWS\./, '')
    if (!functions.has(name)) return false
  }
  // Calling a function returned by another expression can invoke a workbook-defined LAMBDA.
  return !/[\])}]\s*\(/.test(tokens)
}

function localAttributes(el: Element, names: string): boolean {
  const allowed = new Set(names.split(' '))
  return Array.from(el.attributes).every(attr => attr.namespaceURI === 'http://www.w3.org/2000/xmlns/' ||
    attr.namespaceURI === 'http://www.w3.org/XML/1998/namespace' && attr.localName === 'space' ||
    !attr.namespaceURI && allowed.has(attr.name))
}

function shape(el: Element, attrs: string, tags: string, text = false) {
  const allowed = new Set(tags.split(' '))
  if (!localAttributes(el, attrs) || Array.from(el.childNodes).some(node =>
    node.nodeType === 1 ? !ns.includes((node as Element).namespaceURI ?? '') || !allowed.has((node as Element).localName)
      : node.nodeType === 3 || node.nodeType === 4 ? !text && !!node.nodeValue?.trim() : node.nodeType !== 8))
    throw activeContent()
}

function checkInline(el: Element) {
  const formatting = 'rFont charset family b i strike outline shadow condense extend color sz u vertAlign scheme'
  shape(el, '', 't r rPh phoneticPr')
  for (const run of children(el)) {
    if (run.localName === 't') shape(run, '', '', true)
    if (run.localName === 'phoneticPr') shape(run, 'fontId type alignment', '')
    if (run.localName !== 'r' && run.localName !== 'rPh') continue
    shape(run, run.localName === 'rPh' ? 'sb eb' : '', 'rPr t')
    for (const part of children(run)) {
      if (part.localName === 't') shape(part, '', '', true)
      else {
        shape(part, '', formatting)
        for (const property of children(part)) shape(property, 'val rgb indexed auto theme tint', '')
      }
    }
  }
}

function sheetStructure(root: Element, check: boolean, activeAttributes: Map<string, string>): string {
  const data = child(root, 'sheetData')!
  const dimension = child(root, 'dimension')
  let number = 0
  const active = (address: string, cell: Element, formula: Element | undefined) => {
    const attributes = [cell.getAttribute('cm'), cell.getAttribute('vm'), formula?.getAttribute('bx') ?? null]
    if (attributes.every(value => value === null || value === '')) return
    const signature = JSON.stringify(attributes)
    if (check) {
      if (activeAttributes.get(address) !== signature) throw activeContent()
    } else activeAttributes.set(address, signature)
  }
  if (check) {
    if (dimension) {
      shape(dimension, 'ref', '')
      if (!xlsxBounds(dimension.getAttribute('ref') ?? '')) throw invalid()
    }
    shape(data, '', 'row')
  }
  for (const row of children(data)) {
    if (check) shape(row, 'r spans s customFormat ht hidden customHeight outlineLevel collapsed thickTop thickBot ph', 'c')
    if (!is(row, ns, 'row')) continue
    number = rowIndex(row, number)
    let column = 0
    for (const cell of children(row)) {
      if (check) shape(cell, 'r s t ph cm vm', 'f v is')
      if (!is(cell, ns, 'c')) continue
      const address = cell.getAttribute('r') || xlsxAddress(number, column + 1)
      column = xlsxPoint(address)!.column
      active(address, cell, child(cell, 'f'))
      if (check) {
        const seen = new Set<string>()
        for (const part of children(cell)) {
          if (seen.has(part.localName)) throw invalid()
          seen.add(part.localName)
          if (part.localName === 'is') checkInline(part)
          else shape(part, part.localName === 'f' ? 't ref si aca ca bx dt2D dtr del1 del2 r1 r2' : '', '', true)
        }
      }
    }
  }
  data.parentNode!.removeChild(data)
  if (dimension) dimension.parentNode!.removeChild(dimension)
  return serial(root)
}

async function checkProposal(zip: OfficeZip, book: Book, baseZip: OfficeZip, base: Book) {
  if (book.path !== base.path || book.sheets.length !== base.sheets.length) throw activeContent()
  const samePart = async (path: string) => zip.has(path) && baseZip.has(path) &&
    await digest(await zip.xml(path)) === await digest(await baseZip.xml(path))
  const normalizedWorkbook = (root: Element, check: boolean) => {
    const properties = child(root, 'calcPr')
    if (properties) {
      if (check) shape(properties, 'calcId calcMode fullCalcOnLoad refMode iterate iterateCount iterateDelta fullPrecision calcCompleted calcOnSave concurrentCalc concurrentManualCount forceFullCalc', '')
      // Keep calculation settings except the two flags used to request recalculation.
      properties.removeAttribute('fullCalcOnLoad')
      properties.removeAttribute('forceFullCalc')
      if (!Array.from(properties.attributes).some(attr => !attr.namespaceURI)) properties.parentNode!.removeChild(properties)
    }
    return serial(root)
  }
  const mutable = new Set([book.path])
  const root = await spreadsheetXml(zip, book.path, 'workbook')
  const baseRoot = await spreadsheetXml(baseZip, base.path, 'workbook')
  const chain = base.chain && !book.chain ? base.chain : undefined
  const recalcFlags = ['fullCalcOnLoad', 'forceFullCalc']
  const recalculate = !!chain || tags(root, 'calcPr').some(calc => recalcFlags.some(flag => {
    const value = calc.getAttribute(flag)?.trim().toLowerCase()
    return !!value && value !== '0' && value !== 'false'
  }))
  const definedNames = tags(baseRoot, 'definedName')
  const unsafeNames = definedNames.some(name => ['xlm', 'vbProcedure', 'function'].some(attr => ['1', 'true'].includes(name.getAttribute(attr) ?? '')) ||
    !safeFormula(name.textContent ?? ''))
  if (recalculate && (unsafeNames || base.sheets.some(sheet => {
    for (const { formula } of sheet.cells.values()) {
      if (formula && (formula.kind === 'dataTable' || !safeFormula(formula.text))) return true
    }
    return false
  }))) throw activeContent()
  if (!await samePart(book.path) && normalizedWorkbook(root, true) !== normalizedWorkbook(baseRoot, false)) throw activeContent()
  for (const [index, sheet] of book.sheets.entries()) {
    const prior = base.sheets[index]
    if (sheet.info.name !== prior.info.name || sheet.path !== prior.path || sheet.kind !== prior.kind) throw activeContent()
    if (sheet.kind !== 'worksheet') continue
    mutable.add(sheet.path)
    if (await samePart(sheet.path)) continue
    const after = await spreadsheetXml(zip, sheet.path, 'worksheet')
    const before = await spreadsheetXml(baseZip, prior.path, 'worksheet')
    const activeAttributes = new Map<string, string>()
    if (sheetStructure(before, false, activeAttributes) !== sheetStructure(after, true, activeAttributes)) throw activeContent()
    for (const [address, { formula }] of sheet.cells) {
      if (formula && JSON.stringify(formula) !== JSON.stringify(prior.cells.get(address)?.formula)) {
        if (unsafeNames || formula.kind === 'dataTable' || !safeFormula(formula.text)) throw activeContent()
        if (formula.kind === 'array' && formula.attributes) throw activeContent()
      }
    }
  }

  // Only recalculation can remove a part. In particular, every external relationship, connection,
  // external-link cache and OLE part must be identical to the base.
  if (chain) {
    const typesPath = '[Content_Types].xml', relPath = relationshipsPart(book.path)
    const relationNs = ['http://schemas.openxmlformats.org/package/2006/relationships']
    for (const [path, ns, tag, field, value] of [
      [typesPath, [contentTypes], 'Types', 'PartName', '/' + chain.path],
      [relPath, relationNs, 'Relationships', 'Id', chain.id]
    ] as const) {
      const previous = await xml(baseZip, path, [...ns], tag, maxXmlBytes)
      const current = await xml(zip, path, [...ns], tag, maxXmlBytes)
      const removed = children(previous).find(node => node.getAttribute(field) === value)
      if (!removed) throw activeContent()
      previous.removeChild(removed)
      if (serial(previous) !== serial(current)) throw activeContent()
      mutable.add(path)
    }
  }
  for (const path of new Set([...zip.names(), ...baseZip.names()])) {
    if (mutable.has(path)) continue
    if (path === chain?.path && !zip.has(path)) continue
    if (!await samePart(path)) throw activeContent()
  }
}

function differences(before: Book, after: Book): XlsxDiff {
  const changes: XlsxDiff['changes'] = []
  let total = 0, bytes = 128 // Leave space for the envelope and separators.
  for (const [index, sheet] of after.sheets.entries()) {
    const old = before.sheets[index].cells
    for (const cell of new Set([...old.keys(), ...sheet.cells.keys()])) {
      const previous = old.get(cell) ?? null, next = sheet.cells.get(cell) ?? null
      if (JSON.stringify(previous) === JSON.stringify(next)) continue
      total++
      if (changes.length >= XLSX_MAX_DIFF) continue
      const change = { sheet: sheet.info.name, cell, before: previous, after: next,
        recalculateOnOpen: next?.state === 'formula_without_cached_value' }
      const length = utf8.encode(fileJsonString(change)).length + 1
      if (bytes + length <= XLSX_DIFF_BYTES) {
        bytes += length
        changes.push(change)
      }
    }
  }
  return { changes, total, truncated: changes.length < total }
}

function* unit(value: unknown) {
  yield* textFragments(JSON.stringify(value))
  yield { text: '', end: true }
}

export async function* xlsx(bytes: Uint8Array<ArrayBuffer>, baseline?: Uint8Array<ArrayBuffer>, validationOnly = false, query?: XlsxReadQuery) {
  try {
    const zip = new OfficeZip(bytes)
    const directory = await bookDirectory(zip)
    if (baseline) {
      const baseZip = new OfficeZip(baseline)
      const book = await workbook(zip, directory)
      const base = await workbook(baseZip, await bookDirectory(baseZip))
      await checkProposal(zip, book, baseZip, base)
      yield* unit(differences(base, book))
    } else if (query) yield* readSheet(zip, directory, query)
    else {
      for (const part of directory.sheets) {
        const info = await scanSheet(zip, part)
        if (!validationOnly) yield* unit(info)
      }
      if (validationOnly) await zip.verifyRemaining()
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('file_')) throw error
    throw invalid()
  }
}
