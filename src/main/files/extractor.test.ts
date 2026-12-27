import { randomUUID } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import type { FileFormat, XlsxReadQuery } from '../../../packages/protocol/file'

// The extractor page is only a source of slices here: what main accepts from it.
const page = vi.hoisted(() => ({ slices: [] as unknown[], urls: [] as string[] }))
vi.mock('electron', () => {
  class BrowserWindow {
    private url = ''
    webContents = {
      id: 1, mainFrame: { url: '', executeJavaScript: async () => JSON.stringify(page.slices.shift()) },
      setWindowOpenHandler() {}, setWebRTCIPHandlingPolicy() {}, on() {}, isDestroyed: () => false, getOSProcessId: () => 0, forcefullyCrashRenderer() {},
      loadURL: async (url: string) => { page.urls.push(url); this.webContents.mainFrame.url = url }
    }
    isDestroyed() { return false }
    destroy() {}
  }
  const partition = {
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {}, on() {},
    webRequest: { onBeforeRequest() {} }, protocol: { handle() {}, unhandle() {}, isProtocolHandled: () => false }
  }
  return { app: { getAppMetrics: () => [] }, BrowserWindow, session: { fromPartition: () => partition } }
})
const { FileExtractor } = await import('./extractor')

beforeEach(() => { page.slices = []; page.urls = [] })
const extractor = new FileExtractor('', async () => { throw new Error('unused') })
const revision = (format: FileFormat) => ({ workspaceId: randomUUID(), nodeId: randomUUID(), format, generation: 1, hash: 'a'.repeat(64), bytes: 1 })
function extract(fragments: object[], format: FileFormat = 'docx', query?: XlsxReadQuery) {
  page.slices = [{ done: true, fragments }]
  return extractor.extract(revision(format), new AbortController().signal, () => true, query)
}
const end = (number: number) => ({ text: '', end: true, anchor: 'p:' + number })
const piece = (text: string) => ({ text, end: false, objects: true })
const image = { kind: 'image', name: 'Foto' }
const chart = { kind: 'chart', type: 'line', series: [{ name: 'S', values: [1, null] }] }

it('keeps the objects of a unit apart from its text', async () => {
  const json = JSON.stringify({ objects: [image, chart], truncated: true })
  await expect(extract([{ text: 'um', end: false }, end(1), { text: 'dois', end: false }, piece(json.slice(0, 20)), piece(json.slice(20)), end(2)])).resolves.toMatchObject({
    units: ['um', 'dois'], anchors: ['p:1', 'p:2'], objects: new Map([[2, { objects: [image, chart], truncated: true }]])
  })
  expect(await extract([end(1)])).not.toHaveProperty('objects')
})

it.each([
  ['unknown kinds', [{ kind: 'link', url: 'x' }]],
  ['unknown fields', [{ ...image, url: 'https://exemplo.test' }]],
  ['numbers as text', [{ ...chart, series: [{ values: ['1'] }] }]],
  ['long texts', [{ ...image, name: 'x'.repeat(501) }]],
  ['too many points', [{ ...chart, series: [{ values: Array(501).fill(1) }] }]],
  ['too many series', [{ ...chart, series: Array(51).fill({}) }]],
  ['too many objects', Array(201).fill({ kind: 'object' })],
  ['a list above its bytes', Array(80).fill({ ...image, description: 'x'.repeat(480) })],
  ['a list that is not one', image]
])('refuses objects with %s', async (_, objects) => {
  const text = JSON.stringify({ objects })
  await expect(extract([...(text.match(/.{1,16000}/g) ?? []).map(piece), end(1)])).rejects.toThrow('file_extraction_failed')
})

it('refuses infinite numbers, broken JSON, unended objects and objects where none are read', async () => {
  await expect(extract([piece('{"objects":[{"kind":"chart","type":"line","series":[{"values":[1e999]}]}]}'), end(1)])).rejects.toThrow('file_extraction_failed')
  await expect(extract([piece('{'), end(1)])).rejects.toThrow('file_extraction_failed')
  const some = piece(JSON.stringify({ objects: [image] }))
  await expect(extract([end(1), some])).rejects.toThrow('file_extraction_failed')
  await expect(extract([{ ...some, end: true, anchor: 'p:1' }])).rejects.toThrow('file_extraction_failed')
  await expect(extract([some, { text: '', end: true }], 'txt')).rejects.toThrow('file_extraction_failed')
  page.slices = [{ done: true, fragments: [some, end(1)] }]
  await expect(extractor.validate({ format: 'docx', bytes: 1 }, new AbortController().signal, async () => { throw new Error('unused') })).rejects.toThrow('file_extraction_failed')
  expect(new URL(page.urls.at(-1)!).searchParams.get('validate')).toBe('1')
})

it('stops an extractor that never ends the objects of a unit', async () => {
  const endless = async (fragment: object, slices: number) => {
    page.slices = Array.from({ length: slices }, () => ({ done: false, fragments: Array(128).fill(fragment) }))
    await expect(extractor.extract(revision('docx'), new AbortController().signal, () => true)).rejects.toThrow('file_extraction_failed')
    // The first slice was enough.
    expect(page.slices).toHaveLength(slices - 1)
  }
  await endless(piece(''), 5)
  await endless(piece('x'), 5)
  await expect(extract([piece('x'.repeat(16_000)), piece('x'.repeat(16_000)), piece('x'.repeat(768 + 65)), end(1)])).rejects.toThrow('file_extraction_failed')
  // The room is of each unit.
  const json = JSON.stringify({ objects: Array(60).fill({ ...image, description: 'x'.repeat(480) }) })
  const pieces = [json.slice(0, 16_000), json.slice(16_000)].map(piece)
  await expect(extract([...pieces, end(1)])).resolves.toMatchObject({ units: [''] })
  page.slices = [{ done: false, fragments: [...pieces, end(1)] }, { done: true, fragments: [...pieces, end(2)] }]
  await expect(extractor.extract(revision('docx'), new AbortController().signal, () => true)).resolves.toMatchObject({ units: ['', ''] })
})

it('refuses a chart reference with a path or another workbook', async () => {
  for (const valuesRef of ['[1]S!$A$1', "'C:\\x'!A1", 'https://exemplo.test'])
    await expect(extract([piece(JSON.stringify({ objects: [{ ...chart, series: [{ valuesRef }] }] })), end(1)])).rejects.toThrow('file_extraction_failed')
})

it('accepts the objects of a sheet in its information only, by the same rules', async () => {
  const sheet = (objects: unknown) => [{ text: JSON.stringify({ name: 'Dados', dimension: 'A1', rows: 1, columns: 1, objects }), end: false }, { text: '', end: true }]
  const objects = [{ ...chart, anchor: 'B2:C9', series: [{ valuesRef: 'Dados!$A$1' }] }]
  await expect(extract(sheet(objects), 'xlsx')).resolves.toMatchObject({ sheets: [{ info: { objects } }] })
  await expect(extract(sheet([{ ...image, anchor: 'fora' }]), 'xlsx')).rejects.toThrow('file_extraction_failed')
  await expect(extract(sheet(objects), 'xlsx', { sheet: 'Dados', range: 'A1', row: 1, column: 1, limit: 1 })).rejects.toThrow('file_extraction_failed')
})
