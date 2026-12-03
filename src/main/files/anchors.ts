import { FILE_RETRY_AFTER_MS, type FileAnchor, type FileFormat,
  type FileProcessing, type FileRef, type FileSelectionInput, type XlsxReadQuery } from '../../../packages/protocol/file'
import type { FileCards } from './service'
import type { FileJobs } from './jobs'
import type { ExtractedText } from './extractor'
import { xlsxAnchorText, xlsxPoint } from '../../../packages/protocol/xlsx-address'

export function anchorUnit(format: FileFormat, path?: string): FileAnchor['unit'] {
  if (format === 'pdf') return 'page'
  if (format === 'txt') return 'line'
  if (format === 'pptx') return 'slide'
  if (format === 'xlsx') return 'cell'
  return path?.startsWith('table:') ? 'cell' : 'paragraph'
}

export const fileProcessing = (revision: string | null): FileProcessing =>
  ({ status: 'processing', revision, retry_after_ms: FILE_RETRY_AFTER_MS })

export const encodeFileAnchor = (anchor: FileAnchor): string => Buffer.from(JSON.stringify(anchor)).toString('base64url')

function cellQuery(anchor: FileSelectionInput['anchor']): XlsxReadQuery {
  const separator = anchor.path?.lastIndexOf('!') ?? -1
  const range = anchor.path?.slice(separator + 1)
  const point = range && xlsxPoint(range)
  if (separator < 1 || !range || !point || point.row !== anchor.number || anchor.unit !== 'cell')
    throw new Error('file_invalid_anchor')
  return { sheet: anchor.path!.slice(0, separator), range, ...point, limit: 1 }
}

function resolveAnchor(document: ExtractedText, format: FileFormat, anchor: FileSelectionInput['anchor']): FileAnchor {
  const invalid = () => new Error('file_invalid_anchor')
  let text: string | undefined, path: string | undefined
  let number = anchor.number
  if (format === 'xlsx') {
    const { sheet: name, range } = cellQuery(anchor)
    const sheet = document.sheets?.find(entry => entry.info.name === name)
    if (!sheet) throw invalid()
    path = anchor.path
    text = xlsxAnchorText(sheet.cells.get(range))
  } else {
    // The DOCX preview numbers paragraphs separately, so its path identifies the extracted unit.
    const index = anchor.offset === undefined && anchor.path ? document.anchors?.indexOf(anchor.path) ?? -1 : number - 1
    number = index + 1
    text = document.units[index]
    path = document.anchors?.[index]
  }
  if (text === undefined || anchor.unit !== anchorUnit(format, path) || (anchor.path !== undefined && anchor.path !== path)) throw invalid()
  const quote = anchor.quote
  let offset = anchor.offset ?? 0
  if (anchor.offset === undefined && quote) {
    offset = text.indexOf(quote)
    if (offset < 0 || text.indexOf(quote, offset + 1) !== -1) throw invalid()
  }
  if (offset > text.length || text.slice(offset, offset + quote.length) !== quote) throw invalid()
  const splitsSurrogate = (index: number) => /[\ud800-\udbff]/.test(text.charAt(index - 1)) && /[\udc00-\udfff]/.test(text.charAt(index))
  if (splitsSurrogate(offset) || splitsSurrogate(offset + quote.length)) throw invalid()
  return { unit: anchor.unit, number, offset, quote, ...(path ? { path } : {}) }
}

export class FileAnchors {
  constructor(private cards: Pick<FileCards, 'extractRevision' | 'state'>, private jobs: Pick<FileJobs, 'read'>) {}

  check(ref: FileRef, input: FileSelectionInput, actor: string, authorized: () => boolean): FileAnchor | FileProcessing {
    const state = this.cards.state(ref)
    if (!state) throw new Error('file_not_found')
    const revision = this.cards.extractRevision(ref, input.revision)
    if (!revision) throw new Error('file_stale_revision')
    const current = () => this.cards.extractRevision(ref, revision.hash)?.generation === revision.generation
    if (!authorized()) throw new Error('file_not_connected')
    const cell = revision.format === 'xlsx' ? cellQuery(input.anchor) : undefined
    const query = cell && (input.anchor.quote || input.anchor.offset) ? cell : undefined
    const outcome = this.jobs.read(revision, actor, authorized, current, query)
    if (!current()) throw new Error('file_stale_revision')
    if (outcome === 'processing') return fileProcessing(revision.hash)
    if (outcome === 'full') throw new Error('file_queue_full')
    if ('error' in outcome) throw new Error(cell && outcome.error === 'file_range_invalid' ? 'file_invalid_anchor' : outcome.error)
    return resolveAnchor(outcome.document, revision.format, input.anchor)
  }
}
