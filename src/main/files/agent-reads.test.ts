import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { FILE_CLI_BYTES, fileCliJson, type FileState } from '../../../packages/protocol/file'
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
  const jobs = { read: vi.fn((): ReturnType<FileJobs['read']> => ({ document })) }
  const reads = new FileAgentReads({
    nodes: () => nodes, state, revision: (ref, asked) => asked === hash ? { ...ref, generation, hash, bytes: 13, format } : undefined,
    connected: (_agent, id) => linked.has(id), live: () => live, jobs
  })
  return {
    actor, reads, jobs, first, second, hidden, linked,
    read: (parameters: object = {}) => reads.run(actor, 'file.read', { target: first.nodeId, ...parameters }),
    info: (target: string) => reads.run(actor, 'file.info', { target }),
    setDocument: (units: string[], noText = false, anchors?: string[]) => { document = { units, bytes: 0, noText, anchors } },
    setFormat: (value: typeof format) => { format = value },
    revoke: () => { live = false },
    change: () => { hash = 'e'.repeat(64); generation++ },
    reopen: () => { generation++ }
  }
}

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
    if (!('items' in reply)) throw new Error('missing text')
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
