import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { FILE_CLI_BYTES, fileCliJson, type FileObjects, type FileState, type XlsxReadQuery } from '../../../packages/protocol/file'
import { xlsxAddress, xlsxPoint } from '../../../packages/protocol/xlsx-address'
import { FileAgentReads } from './agent-reads'
import type { ExtractedText, ExtractionRevision } from './extractor'
import { FileJobs } from './jobs'

function fixture() {
  const actor = { workspaceId: randomUUID(), agentId: randomUUID(), generation: 1 }
  const nodes = Array.from({ length: 3 }, () => ({ nodeId: randomUUID(), title: 'relatório' }))
  const [first, second, hidden] = nodes
  const linked = new Set<string>([first.nodeId])
  let generation = 1
  let hash = 'f'.repeat(64)
  let live = true
  let document: ExtractedText = { units: ['linha um', 'ação'], bytes: 13, noText: false }
  let format: FileState['format'] = 'txt'
  const state = (ref: { workspaceId: string; nodeId: string }): FileState => ({
    ...ref, seq: 1, name: 'original.txt', format, status: 'ready', revision: { hash, bytes: 13, verified: true }
  })
  const jobs = { read: vi.fn<FileJobs['read']>(() => ({ document })) }
  const reads = new FileAgentReads({
    nodes: () => nodes, state, revision: (ref, asked) => asked === hash ? { ...ref, generation, hash, bytes: 13, format } : undefined,
    connected: (_agent, id) => linked.has(id), live: () => live, jobs
  })
  return {
    actor, reads, jobs, first, second, hidden, linked,
    read: (parameters: object = {}) => reads.run(actor, 'file.read', { target: first.nodeId, ...parameters }),
    info: (target: string) => reads.run(actor, 'file.info', { target }),
    setDocument: (units: string[], noText = false, anchors?: string[], objects?: ExtractedText['objects']) => { document = { units, bytes: 0, noText, anchors, objects } },
    setSheets: (sheets: ExtractedText['sheets']) => { document = { units: [], bytes: 0, noText: false, sheets }; format = 'xlsx' },
    setFormat: (value: typeof format) => { format = value },
    revoke: () => { live = false },
    change: () => { hash = 'e'.repeat(64); generation++ },
    reopen: () => { generation++ }
  }
}

it('lists Excel dimensions and paginates sparse cell ranges by row with a revision-bound cursor', () => {
  const f = fixture()
  const items = [
    { cell: 'A1', formula: null, savedValue: { type: 'number', text: '0' }, state: 'value' },
    { cell: 'C1', formula: { text: 'A1+1', kind: 'normal' }, savedValue: null, state: 'formula_without_cached_value' },
    { cell: 'B3', formula: { text: 'A1+5', kind: 'normal' }, savedValue: { type: 'number', text: '5' }, state: 'formula_cached' }
  ] as const
  const info = { name: 'Resultados!', dimension: 'A1:C3', rows: 3, columns: 3 }
  f.setSheets([{ info, cells: new Map(items.map(cell => [cell.cell, cell])),
    ordered: items.map(cell => ({ ...xlsxPoint(cell.cell)!, cell })) }])
  f.jobs.read.mockReturnValueOnce('processing')
  expect(f.info(f.first.nodeId)).toMatchObject({ status: 'processing' })
  expect(f.info(f.first.nodeId)).toMatchObject({ file: { sheets: [info] } })
  expect(f.read()).toMatchObject({ error: 'file_invalid_arguments' })
  for (const range of ['XFE1:XFE2', 'B1:A3', 'A1048577:A1048577'])
    expect(f.read({ sheet: info.name, range })).toMatchObject({ error: 'file_range_invalid' })
  expect(f.read({ sheet: 'Ausente', range: 'A1:C3' })).toMatchObject({ error: 'file_range_invalid' })
  const first = f.read({ sheet: info.name, range: '$a$1:c3', limit: 1 })
  expect(first).toMatchObject({ range: 'A1:C3', total: 3, fromRow: 1, toRow: 1, items: [
    { cell: 'A1', anchor: { path: 'Resultados!!A1', unit: 'cell', number: 1, quote: '0' } },
    { cell: 'C1', formula: { text: 'A1+1' }, savedValue: null, state: 'formula_without_cached_value' }
  ] })
  if (!('sheet' in first) || !first.cursor) throw new Error('missing XLSX cursor')
  const second = f.read({ cursor: first.cursor })
  expect(second).toMatchObject({ fromRow: 2, toRow: 2, items: [] })
  if (!('sheet' in second) || !second.cursor) throw new Error('missing XLSX cursor')
  expect(f.read({ cursor: second.cursor })).toMatchObject({ fromRow: 3, toRow: 3, cursor: null, items: [{ cell: 'B3', savedValue: { text: '5' } }] })
  f.change()
  expect(f.read({ cursor: second.cursor })).toMatchObject({ error: 'file_stale_cursor' })
})

it('resumes a wide XLSX row at the next cell and keeps escaped text within the byte cap', () => {
  const f = fixture()
  const cells = Array.from({ length: 12 }, (_, index) => ({
    cell: xlsxAddress(1, index + 1), formula: null,
    savedValue: { type: 'string' as const, text: '\u202e😀'.repeat(1500) }, state: 'value' as const
  }))
  f.setSheets([{ info: { name: 'Dados', dimension: 'A1:L1', rows: 1, columns: 12 },
    cells: new Map(cells.map(cell => [cell.cell, cell])), ordered: cells.map(cell => ({ ...xlsxPoint(cell.cell)!, cell })) }])
  const read = []
  let result = f.read({ sheet: 'Dados', range: 'A1:L1' })
  do {
    if (!('sheet' in result)) throw new Error('missing spreadsheet page')
    expect(Buffer.byteLength(fileCliJson(result))).toBeLessThanOrEqual(FILE_CLI_BYTES)
    expect(result).toMatchObject({ fromRow: 1, toRow: 1, truncated: true })
    read.push(...result.items.map(item => item.cell))
    if (!result.cursor) break
    result = f.read({ cursor: result.cursor })
  } while (read.length < cells.length)
  expect(read).toEqual(cells.map(cell => cell.cell))
})

it('encodes document quotes and literal XLSX sheet names into shell-safe anchor64 tokens', () => {
  const f = fixture()
  const payload = "'; example; '$" + String.fromCharCode(96)
  f.setDocument([payload])
  const check = (reply: ReturnType<typeof f.read>) => {
    if (!('items' in reply)) throw new Error('missing file read')
    const { anchor, anchor64 } = reply.items[0]
    expect(anchor.quote).toBe(payload)
    expect(anchor64).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(JSON.parse(Buffer.from(anchor64, 'base64url').toString('utf8'))).toEqual(anchor)
  }
  check(f.read())
  const name = "x';example;'"
  const cell = { cell: 'A1', formula: null, savedValue: { type: 'string' as const, text: payload }, state: 'value' as const }
  f.setSheets([{ info: { name, dimension: 'A1', rows: 1, columns: 1 }, cells: new Map([['A1', cell]]),
    ordered: [{ row: 1, column: 1, cell }] }])
  check(f.read({ sheet: name, range: 'A1' }))
})

it('forwards a scoped XLSX page and resumes an extractor continuation without reading the whole sheet', () => {
  const f = fixture()
  const info = { name: 'Dados', dimension: 'A1:Z100001', rows: 100001, columns: 26 }
  const a = { cell: 'A100001', formula: null, savedValue: { type: 'number' as const, text: '1' }, state: 'value' as const }
  const z = { ...a, cell: 'Z100001' }
  f.setSheets([{ info, cells: new Map([[a.cell, a]]), ordered: [{ ...xlsxPoint(a.cell)!, cell: a }], nextCell: z.cell }])
  const first = f.read({ sheet: 'Dados', range: 'A100001:Z100001', limit: 1 })
  expect(f.jobs.read.mock.lastCall?.[4]).toEqual({ sheet: 'Dados', range: 'A100001:Z100001', row: 100001, column: 1, limit: 1 })
  expect(first).toMatchObject({ truncated: true, items: [{ cell: a.cell }] })
  if (!('sheet' in first) || !first.cursor) throw new Error('missing extractor continuation')
  f.setSheets([{ info, cells: new Map([[z.cell, z]]), ordered: [{ ...xlsxPoint(z.cell)!, cell: z }] }])
  expect(f.read({ cursor: first.cursor })).toMatchObject({ cursor: null, items: [{ cell: z.cell }] })
  expect(f.jobs.read.mock.lastCall?.[4]).toMatchObject({ row: 100001, column: 26 })
  f.jobs.read.mockReturnValueOnce({ error: 'file_xlsx_part_limit' })
  expect(f.read({ sheet: 'Dados', range: 'A1' })).toMatchObject({
    error: 'file_xlsx_part_limit', hint: expect.stringContaining('24 MiB')
  })
})

it('resolves exact names and UUIDs using only the connected file cards', () => {
  const f = fixture()
  expect(f.info('relatório')).toMatchObject({ ok: true, file: { nodeId: f.first.nodeId } })
  expect(f.info(f.hidden.nodeId)).toMatchObject({ error: 'file_not_connected' })
  expect(f.reads.run(f.actor, 'file.list', {})).toMatchObject({ files: [{ nodeId: f.first.nodeId }] })
  f.linked.add(f.second.nodeId)
  expect(f.info('relatório')).toMatchObject({ error: 'file_ambiguous', candidates: [f.first, f.second] })
  expect(f.info(f.first.nodeId.toUpperCase())).toMatchObject({ ok: true })
  expect(fileCliJson(f.info(f.first.nodeId))).not.toContain('original.txt')
  f.revoke()
  expect(f.read()).toMatchObject({ error: 'file_unauthorized' })
})

it('revalidates the edge and generation before returning text or job state', () => {
  const f = fixture()
  f.jobs.read.mockImplementationOnce(() => { f.linked.clear(); return 'processing' })
  expect(f.read()).toMatchObject({ error: 'file_not_connected' })
  f.linked.add(f.first.nodeId)
  f.jobs.read.mockImplementationOnce(() => { f.reopen(); return 'processing' })
  expect(f.read()).toMatchObject({ error: 'file_not_ready' })
  f.jobs.read.mockImplementationOnce(() => { f.revoke(); return 'processing' })
  expect(f.read()).toMatchObject({ error: 'file_unauthorized' })
})

it('paginates by structure with a signed continuation bound to card, revision, generation and query', () => {
  const f = fixture()
  f.linked.add(f.second.nodeId)
  const page = f.read({ limit: 1 })
  expect(page).toMatchObject({ status: 'ready', items: [{ anchor: { unit: 'line', number: 1, offset: 0, quote: 'linha um' } }], truncated: false })
  if (!('cursor' in page) || !page.cursor) throw new Error('missing continuation')
  const { cursor } = page
  expect(f.read({ cursor })).toMatchObject({ items: [{ text: 'ação' }], cursor: null, revision: page.revision })
  expect(f.read({ target: f.second.nodeId, cursor })).toMatchObject({ error: 'file_stale_cursor' })
  expect(f.read({ cursor: cursor.replace(/^./, '0') })).toMatchObject({ error: 'file_invalid_cursor' })
  expect(f.read({ cursor, limit: 2 })).toMatchObject({ error: 'file_invalid_arguments' })
  f.reopen()
  expect(f.read({ cursor })).toMatchObject({ error: 'file_stale_cursor' })
  f.change()
  expect(f.read({ cursor })).toMatchObject({ error: 'file_stale_cursor' })
})

it('measures escaped stdout JSON including anchors, handles Unicode and resumes inside a long line', () => {
  const f = fixture()
  const long = '\u001b\u202e😀"\\'.repeat(10_000)
  f.setDocument(['before', long, 'after'])
  const parts: string[] = []
  let reply = f.read()
  expect(reply).toMatchObject({ truncated: true })
  for (let index = 0; index < 8; index++) {
    if (!('items' in reply) || 'sheet' in reply) throw new Error('missing text')
    expect(Buffer.byteLength(fileCliJson(reply))).toBeLessThanOrEqual(FILE_CLI_BYTES)
    for (const { text, anchor } of reply.items) {
      if (anchor.number !== 2) continue
      expect(anchor.offset).toBe(parts.join('').length)
      expect(text.startsWith(anchor.quote)).toBe(true)
      expect(text).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/)
      parts.push(text)
    }
    if (!reply.cursor) break
    reply = f.read({ cursor: reply.cursor })
  }
  expect(parts.join('')).toBe(long)
  expect(reply).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ text: 'after' })]), cursor: null })
})

it('reports a PDF with no text separately from an empty TXT', () => {
  const f = fixture()
  f.setFormat('pdf')
  f.setDocument(['', ''], true)
  expect(f.read()).toMatchObject({ ok: true, status: 'no_text', total: 2, items: [] })
  f.setFormat('txt')
  f.setDocument([], true)
  expect(f.read()).toMatchObject({ ok: true, status: 'ready', total: 0, items: [] })
})

it('paginates Office units and keeps structural anchors on cursor continuation', () => {
  const f = fixture()
  f.setFormat('docx')
  f.setDocument(['título', 'célula'], false, ['p:1', 'table:1/row:1/cell:1'])
  const first = f.read({ limit: 1 })
  expect(first).toMatchObject({ total: 2, items: [{ anchor: { unit: 'paragraph', path: 'p:1', number: 1 } }] })
  if (!('cursor' in first) || !first.cursor) throw new Error('missing Office continuation')
  expect(f.read({ cursor: first.cursor })).toMatchObject({
    cursor: null, items: [{ text: 'célula', anchor: { unit: 'cell', path: 'table:1/row:1/cell:1', number: 2 } }]
  })
  f.setFormat('pptx')
  f.setDocument(['abertura', 'slide\n\nNotas:\nfala'], false, ['slide:1', 'slide:2'])
  expect(f.read({ from: 2 })).toMatchObject({ items: [{ text: 'slide\n\nNotas:\nfala', anchor: { unit: 'slide', path: 'slide:2' } }] })
})

it('gives the objects of a unit once, with the piece that starts it, within the byte cap', () => {
  const f = fixture()
  f.setFormat('docx')
  const full = { objects: Array.from({ length: 60 }, () => ({ kind: 'image' as const, description: '\u202e'.repeat(80) })) }
  const chart = { kind: 'chart' as const, type: 'line' as const, series: [{ values: [1, null] }] }
  const units = ['\u001b'.repeat(8000), '', 'fim', '', '\u001b"'.repeat(20_000)]
  const huge = { objects: Array.from({ length: 200 }, () => ({ kind: 'image' as const, name: 'x'.repeat(500) })) }
  f.setDocument(units, false, units.map((_, index) => 'p:' + (index + 1)), new Map<number, FileObjects>([[1, full], [2, full], [3, { objects: [chart], truncated: true as const }], [4, huge], [5, full]]))
  const texts = units.map(() => ''), seen: Array<[number, number | undefined, true | undefined]> = []
  let reply = f.read(), pages = 0
  for (; pages < 20; pages++) {
    if (!('items' in reply) || 'sheet' in reply) throw new Error('missing text')
    expect(Buffer.byteLength(fileCliJson(reply))).toBeLessThanOrEqual(FILE_CLI_BYTES)
    for (const { anchor, text, objects, objectsTruncated } of reply.items) {
      expect(anchor.offset).toBe(texts[anchor.number - 1].length)
      texts[anchor.number - 1] += text
      if (objects || objectsTruncated) seen.push([anchor.number, objects?.length, objectsTruncated])
    }
    if (!reply.cursor) break
    reply = f.read({ cursor: reply.cursor })
  }
  expect(texts).toEqual(units)
  expect(seen).toEqual([[1, 60, undefined], [2, 60, undefined], [3, 1, true], [4, undefined, true], [5, 60, undefined]])
  expect(pages).toBeLessThan(20)
})

it('keeps the sheet list of a workbook with many objects within the byte cap', () => {
  const f = fixture()
  const objects = Array.from({ length: 30 }, () => ({ kind: 'image' as const, name: 'x'.repeat(480) }))
  const sheet = (index: number, name = 'Aba ' + index) => ({ info: { name, dimension: null, rows: 0, columns: 0, ...(index ? { objects } : {}) }, cells: new Map(), ordered: [] })
  const names = (count: number, name?: string) => {
    f.setSheets(Array.from({ length: count }, (_, index) => sheet(index, name && name + index)))
    const reply = f.info(f.first.nodeId)
    expect(Buffer.byteLength(fileCliJson(reply))).toBeLessThanOrEqual(FILE_CLI_BYTES)
    if (!('file' in reply)) throw new Error('missing information')
    return reply.file.sheets!
  }
  const listed = names(200)
  expect(listed).toHaveLength(200)
  expect(listed.map(entry => entry.objects?.length).slice(0, 6)).toEqual([undefined, 30, 30, 30, undefined, undefined])
  expect(listed.slice(4).every(entry => entry.objectsTruncated)).toBe(true)
  expect(listed[0].objectsTruncated).toBeUndefined()
  expect(names(3).slice(1).every(entry => entry.objects?.length === 30 && !entry.objectsTruncated)).toBe(true)
})

const revision = (): ExtractionRevision => ({
  workspaceId: randomUUID(), nodeId: randomUUID(), format: 'pdf', generation: 1, hash: 'a'.repeat(64), bytes: 10
})
const interested = () => true

it('defers and deduplicates jobs, shares cached results and invalidates them on revoke', async () => {
  const each = revision()
  const document = { units: ['text'], bytes: 4, noText: false }
  const extract = vi.fn().mockResolvedValue(document)
  const jobs = new FileJobs({ extract })
  try {
    expect(jobs.read(each, 'a', interested, interested)).toBe('processing')
    expect(jobs.read(each, 'b', interested, interested)).toBe('processing')
    expect(extract).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(jobs.read(each, 'a', interested, interested)).toEqual({ document }))
    expect(extract).toHaveBeenCalledTimes(1)
    jobs.revoke(each)
    expect(jobs.read(each, 'a', interested, interested)).toBe('processing')
  } finally { jobs.close() }
})

it('keeps separate XLSX jobs and caches for info and different ranges on the same revision', async () => {
  const each = { ...revision(), format: 'xlsx' as const }
  const extract = vi.fn(async (_revision: ExtractionRevision, _signal: AbortSignal, _current: () => boolean, query?: XlsxReadQuery) =>
    ({ units: [query?.range ?? 'info'], bytes: 10, noText: false }))
  const jobs = new FileJobs({ extract })
  const first = { sheet: 'Dados', range: 'A1', row: 1, column: 1, limit: 1 }
  const next = { ...first, range: 'A2', row: 2 }
  const read = (query?: XlsxReadQuery) => jobs.read(each, 'a', interested, interested, query)
  try {
    expect(read()).toBe('processing')
    expect(read(first)).toBe('processing')
    expect(read({ ...first })).toBe('processing')
    expect(read(next)).toBe('processing')
    await vi.waitFor(() => {
      expect(read()).toMatchObject({ document: { units: ['info'] } })
      expect(read(first)).toMatchObject({ document: { units: ['A1'] } })
      expect(read(next)).toMatchObject({ document: { units: ['A2'] } })
    })
    expect(extract).toHaveBeenCalledTimes(3)
  } finally { jobs.close() }
})
it('bounds the queue and aborts when the last interested agent loses its edge', async () => {
  const each = revision()
  let linked = true
  let stopped = false
  const extract = vi.fn((_each: ExtractionRevision, signal: AbortSignal) => new Promise<ExtractedText>((_, reject) => {
    signal.addEventListener('abort', () => { stopped = true; reject(signal.reason) }, { once: true })
  }))
  const jobs = new FileJobs({ extract })
  try {
    jobs.read(each, 'a', () => linked, interested)
    for (let index = 0; index < 7; index++) expect(jobs.read(revision(), 'a', () => linked, interested)).toBe('processing')
    expect(jobs.read(revision(), 'a', interested, interested)).toBe('full')
    await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1))
    linked = false
    await vi.waitFor(() => expect(stopped).toBe(true))
    expect(extract).toHaveBeenCalledTimes(1)
  } finally { jobs.close() }
})
