import { FileFormat, XlsxReadQuery } from '../../packages/protocol/file'
import { newClock, slicer, type Fragment } from './slice'
import { txt } from './text'

const query = new URL(location.href).searchParams
const format = FileFormat.safeParse(query.get('format'))
const validationOnly = query.get('validate') === '1'
const clock = newClock()

async function read() {
  const response = await fetch('../revision')
  if (!response.ok) throw new Error('file_extraction_failed')
  return new Uint8Array(await response.arrayBuffer())
}

async function* extract(): AsyncGenerator<Fragment> {
  if (!format.success) throw new Error('file_invalid_document')
  const bytes = await read()
  if (format.data === 'txt') {
    yield* txt(bytes)
    return
  }
  if (format.data === 'docx' || format.data === 'pptx') {
    const { office } = await import('./office')
    yield* office(bytes, format.data, validationOnly, clock)
    return
  }
  if (format.data === 'xlsx') {
    const { xlsx } = await import('./xlsx')
    const raw = query.get('xlsx')
    const range = raw === null ? undefined : XlsxReadQuery.parse(JSON.parse(raw))
    yield* xlsx(bytes, validationOnly, range, clock)
    return
  }
  const { pdf } = await import('./pdf')
  yield* pdf(bytes)
}

const slice = slicer(extract, clock)
Object.assign(window, { stcoreExtractSlice: async () => JSON.stringify(await slice()) })
