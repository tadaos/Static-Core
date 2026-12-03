import { FILE_EXTRACT_SLICE_CHARS, FileExtractionError, FileFormat, XlsxReadQuery, type FileExtractSlice } from '../../packages/protocol/file'
import { txt } from './text'

type Fragment = { text: string; end: boolean; anchor?: string }
const query = new URL(location.href).searchParams
const format = FileFormat.safeParse(query.get('format'))
const proposal = query.get('proposal') === '1'
const validationOnly = query.get('validate') === '1'
let source: AsyncGenerator<Fragment> | undefined
let pending: Fragment | undefined

async function read(part: string) {
  const response = await fetch('../' + part)
  if (!response.ok) throw new Error('file_extraction_failed')
  return new Uint8Array(await response.arrayBuffer())
}

async function* extract(format: FileFormat): AsyncGenerator<Fragment> {
  const bytes = await read('revision')
  if (format === 'txt') {
    yield* txt(bytes, proposal)
    return
  }
  if (format === 'docx' || format === 'pptx') {
    const { office } = await import('./office')
    const baseline = proposal ? await read('baseline') : undefined
    yield* office(bytes, format, proposal, baseline)
    return
  }
  if (format === 'xlsx') {
    const { xlsx } = await import('./xlsx')
    const raw = query.get('xlsx')
    const range = raw === null ? undefined : XlsxReadQuery.parse(JSON.parse(raw))
    yield* xlsx(bytes, proposal ? await read('baseline') : undefined, validationOnly, range)
    return
  }
  const { pdf } = await import('./pdf')
  yield* pdf(bytes)
}

async function slice(): Promise<FileExtractSlice> {
  try {
    if (!format.success) return { error: 'file_invalid_document' }
    source ??= extract(format.data)
    const fragments: Fragment[] = []
    let size = 0
    while (fragments.length < 128 && size < FILE_EXTRACT_SLICE_CHARS) {
      if (!pending) {
        const item = await source.next()
        if (item.done) return { done: true, fragments }
        pending = item.value
      }
      if (size + pending.text.length > FILE_EXTRACT_SLICE_CHARS) break
      size += pending.text.length
      fragments.push(pending)
      pending = undefined
    }
    return { done: false, fragments }
  } catch (error) {
    const code = FileExtractionError.safeParse(error instanceof Error ? error.message : undefined)
    return { error: code.success ? code.data : 'file_extraction_failed' }
  }
}

Object.assign(window, { stcoreExtractSlice: async () => JSON.stringify(await slice()) })
