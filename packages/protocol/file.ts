import { z } from 'zod'

export const FILE_MAX_BYTES = 50 * 1024 * 1024
export const FILE_VIEW_EVENT_MAX_BYTES = 64 * 1024
export const FILE_VIEW_EVENT_PREFIX = 'stcore-file-event:'
export const FILE_VIEW_COMMAND_EVENT = 'stcore-file-command'
export const FileFormat = z.enum(['pdf', 'txt', 'docx', 'pptx', 'xlsx'])
export type FileFormat = z.infer<typeof FileFormat>
export const FileNodeData = z.object({ title: z.string().max(200), format: FileFormat }).strict()
export const FileRef = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
export type FileRef = z.infer<typeof FileRef>
export const FileOpenInput = FileRef.omit({ nodeId: true }).extend({
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
  width: z.number().min(1).max(20000).optional(), height: z.number().min(1).max(20000).optional()
}).strict()
export type FileOpenInput = z.infer<typeof FileOpenInput>
export const FileDropInput = FileOpenInput.extend({ path: z.string().min(1).max(4096) })
export type FileDropInput = z.infer<typeof FileDropInput>
export const FileHash = z.string().regex(/^[a-f0-9]{64}$/)
export const XLSX_MAX_ROWS = 1_048_576
export const XLSX_MAX_COLUMNS = 16_384
export const XLSX_MAX_SHEETS = 200
export const XLSX_MAX_DIFF = 100
export const XLSX_CELL_CHARS = 32767
export const XlsxSheetName = z.string().min(1).max(31).regex(/^[^\p{Cc}\\/:?*\[\]]+$/u)
export const XlsxAddress = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/)
export const XlsxRange = z.string().regex(/^\$?[a-z]{1,3}\$?[1-9]\d{0,6}(?::\$?[a-z]{1,3}\$?[1-9]\d{0,6})?$/i)
// The charts, pictures, diagrams and embedded objects an agent is told about, per item (paragraph, cell, slide) or sheet.
// One item's objects always fit a CLI response with room for its anchor, some text and the cursor.
export const FILE_OBJECTS = 200
export const FILE_OBJECT_SERIES = 50
export const FILE_OBJECT_POINTS = 500
export const FILE_OBJECT_LINES = 100
export const FILE_OBJECT_CHARS = 500
export const FILE_OBJECTS_BYTES = 32 * 1024
const objectText = z.string().max(FILE_OBJECT_CHARS)
const cellsRef = objectText.regex(/^[^[\]\\/]+$/)
const objectNumbers =z.array(z.number().finite().nullable()).max(FILE_OBJECT_POINTS)
const plotType = z.enum(['bar', 'column', 'line', 'area', 'pie', 'doughnut', 'scatter', 'bubble', 'radar', 'stock', 'surface', 'other'])
export type FilePlotType = z.infer<typeof plotType>
const chartGrouping = z.enum(['stacked', 'percent'])
const placed = { anchor: XlsxRange.optional() }
const described = { name: objectText.optional(), description: objectText.optional(), ...placed }
const cut = z.literal(true).optional()
export const FileObject = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('chart'), title: objectText.optional(), description: objectText.optional(),
    type: z.union([plotType, z.literal('combo')]), grouping: chartGrouping.optional(), ...placed,
    // In a combo each series has its own type. A series without categories shares the ones of the first series.
    series: z.array(z.object({
      name: objectText.optional(), type: plotType.optional(), grouping: chartGrouping.optional(),
      categories: z.array(objectText).max(FILE_OBJECT_POINTS).optional(), values: objectNumbers.optional(),
      x: objectNumbers.optional(), sizes: objectNumbers.optional(),
      // Cells of the workbook itself; external: the series points to another one, which is not named.
      nameRef: cellsRef.optional(), categoriesRef: cellsRef.optional(), valuesRef: cellsRef.optional(), xRef: cellsRef.optional(),
      external: z.literal(true).optional()
    }).strict()).max(FILE_OBJECT_SERIES),
    cached: z.literal(false).optional(), truncated: cut
  }).strict(),
  z.object({ kind: z.literal('image'), ...described, format: z.string().regex(/^[a-z0-9]{1,8}$/).optional(), linked: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal('diagram'), ...described, text: z.array(objectText).max(FILE_OBJECT_LINES), truncated: cut }).strict(),
  z.object({ kind: z.literal('object'), ...described }).strict()
])
export type FileObject = z.infer<typeof FileObject>
export const fileObjectBytes = (value: object): number => new TextEncoder().encode(fileJsonString(value)).length
const FileObjectList = z.array(FileObject).max(FILE_OBJECTS).refine(list => fileObjectBytes(list) <= FILE_OBJECTS_BYTES)
export const FileObjects = z.object({ objects: FileObjectList, truncated: cut }).strict()
export type FileObjects = z.infer<typeof FileObjects>
export const XlsxSheet = z.object({
  name: XlsxSheetName, dimension: XlsxRange.nullable(),
  rows: z.number().int().min(0).max(XLSX_MAX_ROWS), columns: z.number().int().min(0).max(XLSX_MAX_COLUMNS),
  objects: FileObjectList.optional(), objectsTruncated: cut
}).strict()
export type XlsxSheet = z.infer<typeof XlsxSheet>
export const XlsxFormula = z.object({
  text: z.string().max(XLSX_CELL_CHARS),
  kind: z.enum(['normal', 'shared', 'array', 'dataTable']),
  origin: XlsxAddress.optional(), range: XlsxRange.optional(),
  attributes: z.record(z.string().max(40), z.string().max(40)).optional()
}).strict()
export const XlsxCellContent = z.object({
  formula: XlsxFormula.nullable(),
  savedValue: z.object({ type: z.enum(['number', 'string', 'boolean', 'error', 'date']), text: z.string().max(XLSX_CELL_CHARS) }).strict().nullable(),
  state: z.enum(['value', 'formula_cached', 'formula_without_cached_value'])
}).strict()
export type XlsxCellContent = z.infer<typeof XlsxCellContent>
export const XlsxCell = XlsxCellContent.extend({ cell: XlsxAddress }).strict()
export type XlsxCell = z.infer<typeof XlsxCell>
export const XlsxDiff = z.object({
  changes: z.array(z.object({
    sheet: XlsxSheetName, cell: XlsxAddress, before: XlsxCellContent.nullable(), after: XlsxCellContent.nullable(),
    recalculateOnOpen: z.boolean()
  }).strict()).max(XLSX_MAX_DIFF),
  total: z.number().int().nonnegative(), truncated: z.boolean()
}).strict().refine(diff => diff.total >= diff.changes.length && diff.truncated === (diff.total > diff.changes.length))
export type XlsxDiff = z.infer<typeof XlsxDiff>
export const FileProposal = z.object({
  id: z.string().uuid(), hash: FileHash, base: FileHash, bytes: z.number().int().min(0).max(FILE_MAX_BYTES),
  format: z.enum(['txt', 'docx', 'pptx', 'xlsx']), summary: z.string().max(1000),
  author: z.object({ id: z.string().uuid(), name: z.string().max(200) }).strict(),
  stale: z.boolean(), requestId: z.string().uuid().optional(), xlsxDiff: XlsxDiff.optional()
}).strict()
export type FileProposal = z.infer<typeof FileProposal>
export const FileProposalInput = FileRef.extend({ proposalId: z.string().uuid() })
export type FileProposalInput = z.infer<typeof FileProposalInput>
export const FileSavedCopyInput = FileRef.extend({ receipt: z.string().uuid() })
export type FileSavedCopyInput = z.infer<typeof FileSavedCopyInput>
export const officeStatusErrors = {
  legacy_format: 'file_legacy_format',
  active_content: 'file_active_content',
  password_required: 'file_password_required',
  protected_document: 'file_protected_document',
  invalid_document: 'file_invalid_document',
  archive_limit: 'file_limit_exceeded'
} as const
export const FileStatus = z.enum(['capturing', 'ready', 'unverified', 'changed', 'missing', 'busy', 'denied', 'too_large', 'error',
  'legacy_format', 'active_content', 'password_required', 'protected_document', 'invalid_document', 'archive_limit'])
export type FileStatus = z.infer<typeof FileStatus>
export const FileState = FileRef.extend({
  seq: z.number().int().positive(),
  name: z.string().min(1).max(255),
  format: FileFormat,
  status: FileStatus,
  revision: z.object({ hash: FileHash, bytes: z.number().int().min(0).max(FILE_MAX_BYTES), verified: z.boolean() }).strict().nullable(),
  proposals: FileProposal.array().optional()
}).strict()
export type FileState = z.infer<typeof FileState>
export const FILE_CLI_BYTES = 64 * 1024
export const XLSX_PAGE_CELLS = 512
export const XLSX_READ_PART_BYTES = 24 * 1024 * 1024
export const FILE_EXTRACT_UNITS = 100_000
export const FILE_EXTRACT_TEXT_BYTES = 8 * 1024 * 1024
// The objects of one document, apart from its text so that they never make a readable document exceed the limit.
export const FILE_EXTRACT_OBJECT_BYTES = 1024 * 1024
export const FILE_EXTRACT_SLICE_CHARS = 32 * 1024
export const FILE_RETRY_AFTER_MS = 500
export const FILE_ANCHOR_QUOTE = 512
export const FILE_COMMENT_LIMIT = 200
export const FILE_COMMENT_AUTHOR_LIMIT = 40
export const FILE_COMMENT_AGENT_LIMIT = FILE_COMMENT_LIMIT - FILE_COMMENT_AUTHOR_LIMIT

const fileTarget = z.string().min(1).max(200)
const fileStart = z.number().int().min(1).max(FILE_EXTRACT_UNITS)
const fileLimit = z.number().int().min(1).max(100)
export const FileCliInfo = z.object({ target: fileTarget }).strict()
export const FileCliRead = z.union([
  FileCliInfo.extend({ from: fileStart.optional(), limit: fileLimit.optional() }),
  FileCliInfo.extend({ sheet: XlsxSheetName, range: XlsxRange, limit: fileLimit.optional() }),
  FileCliInfo.extend({ cursor: z.string().min(1).max(1024) })
])
export const FileReadQuery = z.object({ from: fileStart, offset: z.number().int().min(0).max(FILE_EXTRACT_TEXT_BYTES), limit: fileLimit }).strict()
export type FileReadQuery = z.infer<typeof FileReadQuery>
export const XlsxReadQuery = z.object({
  sheet: XlsxSheetName, range: XlsxRange, row: z.number().int().min(1).max(XLSX_MAX_ROWS),
  column: z.number().int().min(1).max(XLSX_MAX_COLUMNS), limit: fileLimit
}).strict()
export type XlsxReadQuery = z.infer<typeof XlsxReadQuery>
export const XlsxPageNext = z.object({ nextCell: XlsxAddress }).strict()
// file.open, from an agent: a File card for a file of its folder. How many File cards may be linked to an agent's card for
// it to open one more (as the items of a Vitrine), and how many times a minute one agent may ask.
export const FILE_OPEN_CARDS = 24
export const FILE_OPENS_PER_MINUTE = 30
export const FileCliOpen = z.object({ path: z.string().min(1).max(4096) }).strict()
export type FileCliMethod = 'file.list' | 'file.info' | 'file.read' | 'file.open' | 'file.comment.add' | 'file.comment.list'
export type FileCliCard = Pick<FileState, 'nodeId' | 'format' | 'status' | 'revision'> & { title: string }
export const FileOfficeAnchor = z.string().max(56).regex(/^(?:(?:p|slide):[1-9]\d{0,8}|table:[1-9]\d{0,8}\/row:[1-9]\d{0,8}\/cell:[1-9]\d{0,8})$/)
const XlsxAnchor = z.string().max(43).regex(/^[^\p{Cc}\\/:?*\[\]]{1,31}![A-Z]{1,3}[1-9]\d{0,6}$/u)
export const FileAnchor = z.object({
  unit: z.enum(['page', 'line', 'paragraph', 'cell', 'slide']), number: z.number().int().min(1).max(XLSX_MAX_ROWS),
  offset: FileReadQuery.shape.offset, quote: z.string().max(FILE_ANCHOR_QUOTE), path: z.union([FileOfficeAnchor, XlsxAnchor]).optional()
}).strict()
export type FileAnchor = z.infer<typeof FileAnchor>
export type FileReadItem = { anchor: FileAnchor; anchor64: string; text: string; objects?: FileObject[]; objectsTruncated?: true }
const AnchorInput = FileAnchor.partial({ offset: true })
const selectionInput = z.object({ revision: FileHash, anchor: AnchorInput }).strict()
export type FileSelectionInput = z.infer<typeof selectionInput>
const commentText = z.string().trim().min(1).max(2000)
const commentId = z.string().uuid()
export const FileCommentAuthor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('person') }).strict(),
  z.object({ kind: z.literal('agent'), id: z.string().uuid(), name: z.string().max(200) }).strict()
])
export type FileCommentAuthor = z.infer<typeof FileCommentAuthor>
export type FileComment = { id: string; author: FileCommentAuthor; revision: string; anchor: FileAnchor;
  text: string; createdAt: number; stale: boolean; requestId?: string }
export const FileCommentCreateInput = FileRef.extend({
  ...selectionInput.shape, text: commentText, id: commentId
})
export type FileCommentCreateInput = z.infer<typeof FileCommentCreateInput>
export const FileCommentDeleteInput = FileRef.extend({ id: commentId })
export type FileCommentDeleteInput = z.infer<typeof FileCommentDeleteInput>
export const FileCliCommentAdd = FileCliInfo.extend({
  revision: FileHash, anchor: FileAnchor, text: commentText, id: commentId.optional(), requestId: z.string().uuid().optional()
})
export type FileCliCommentAdd = z.infer<typeof FileCliCommentAdd>
export const FileCliCommentList = FileCliInfo.extend({ from: z.number().int().min(1).max(FILE_COMMENT_LIMIT + FILE_COMMENT_AUTHOR_LIMIT + 1).optional() })
export type FileCommentsSnapshot = FileRef & { seq: number; comments: FileComment[] }
export type FileProcessing = { status: 'processing'; revision: string | null; retry_after_ms: number }
export type FileAgentTarget = { nodeId: string; agentId: string; generation: number; name: string }
export const FileAgentRequestPreviewInput = FileRef.extend({
  target: z.object({ nodeId: z.string().uuid(), agentId: z.string().uuid(), generation: z.number().int().positive() }).strict(),
  requestId: z.string().uuid(),
  text: z.string().trim().min(1).max(4000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/),
  selection: selectionInput.optional()
})
export type FileAgentRequestPreviewInput = z.infer<typeof FileAgentRequestPreviewInput>
export const FileAskAgentInput = FileAgentRequestPreviewInput.extend({ previewHash: FileHash })
export type FileAskAgentInput = z.infer<typeof FileAskAgentInput>
export const FileAgentRequestRef = FileRef.extend({ requestId: z.string().uuid() })
export type FileAgentRequestRef = z.infer<typeof FileAgentRequestRef>
export type FileAgentRequestState = FileAgentRequestRef & {
  status: 'queued' | 'working' | 'replied' | 'failed' | 'uncertain' | 'cancelled'
  reason: string | null; observation: boolean; proposal: boolean
}
export type FileAgentRequestEntry = FileAgentRequestState & { createdAt: number; agent: string }
export type FileAgentRequestPreview = FileProcessing | { status: 'ready'; body: string; hash: string }
export const FileExtractionError = z.enum([...Object.values(officeStatusErrors), 'file_extraction_failed', 'file_extraction_timeout',
  'file_pptx_text_only', 'file_xlsx_part_limit', 'file_range_invalid'])
export type FileExtractionError = z.infer<typeof FileExtractionError>
export const FileExtractSlice = z.union([
  z.object({ error: FileExtractionError }).strict(),
  z.object({
    done: z.boolean(),
    // objects: the text is a piece of the unit's FileObjects as JSON, not of its text.
    fragments: z.array(z.object({ text: z.string().max(FILE_EXTRACT_SLICE_CHARS), end: z.boolean(), anchor: FileOfficeAnchor.optional(), objects: z.literal(true).optional() }).strict()).max(128)
  }).strict().refine(slice => slice.fragments.reduce((size, fragment) => size + fragment.text.length, 0) <= FILE_EXTRACT_SLICE_CHARS)
])
export type FileExtractSlice = z.infer<typeof FileExtractSlice>
export type FileCliError = FileExtractionError | 'file_invalid_arguments' | 'file_unauthorized' | 'file_transport' |
  'file_not_connected' | 'file_ambiguous' | 'file_not_ready' | 'file_invalid_cursor' | 'file_stale_cursor' |
  'file_queue_full' | 'file_failed' | 'file_unsupported' |
  'file_invalid_path' | 'file_format_mismatch' | 'file_invalid_anchor' | 'file_stale_revision' |
  'file_comment_conflict' | 'file_request_not_found' |
  'file_outside_project' | 'file_path_not_found' | 'file_card_limit' | 'file_rate_limited'
export type FileCliResult = { untrusted: true } & (
  | { ok: false; error: FileCliError; hint?: string; candidates?: Pick<FileCliCard, 'nodeId' | 'title'>[] }
  | { ok: true; files: FileCliCard[] }
  // created: only from file.open; false when the file already was in a card linked to the agent's.
  | { ok: true; file: FileCliCard & { sheets?: XlsxSheet[] }; created?: boolean }
  | { ok: true; path: string; revision: string }
  | { ok: true; proposal: FileProposal }
  | ({ ok: true } & FileProcessing)
  | { ok: true; comment: FileComment }
  | { ok: true; comments: FileComment[]; next: number | null }
  | { ok: true; status: 'ready' | 'no_text'; revision: string; total: number; items: FileReadItem[]; truncated: boolean; cursor: string | null }
  | { ok: true; status: 'ready'; revision: string; sheet: string; range: string; total: number; fromRow: number; toRow: number;
      items: Array<XlsxCell & { anchor: FileAnchor; anchor64: string; truncated: boolean }>; truncated: boolean; cursor: string | null }
)

export const fileCliError = (error: FileCliError): FileCliResult => ({ ok: false, untrusted: true, error })
export const fileJsonString = (value: object): string =>
  JSON.stringify(value).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
export const fileCliJson = (value: FileCliResult): string => fileJsonString(value) + '\n'

export const FileReserveViewInput = FileRef.extend({ revision: FileHash, proposalId: z.string().uuid().optional() }).strict()
export type FileReserveViewInput = z.infer<typeof FileReserveViewInput>
export const FileViewBinding = FileReserveViewInput.extend({ viewId: z.string().uuid(), generation: z.number().int().positive() }).strict()
export type FileViewBinding = z.infer<typeof FileViewBinding>
export const FileViewReservation = z.object({
  binding: FileViewBinding, src: z.string().regex(/^about:blank#stcore-file-[a-f0-9]{64}$/),
  partition: z.string().regex(/^stcore-file-[a-f0-9-]{36}$/)
}).strict()
export type FileViewReservation = z.infer<typeof FileViewReservation>
const page = z.number().int().positive()
// F1b: the preview's theme colors, plain #rrggbb only (they land in CSS custom properties of the guest).
export const FILE_VIEW_COLOR = z.string().regex(/^#[0-9a-f]{6}$/i)
export const FileViewCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('zoom'), scale: z.number().min(0.25).max(5) }).strict(),
  z.object({ type: z.literal('search'), query: z.string().max(512) }).strict(),
  // F6: in an XLSX, page is the sheet (1-based) and cell an A1 address in it (no $); sheet, when given, names the
  // sheet instead of page (an anchor Aba!A1, a changed cell of a proposal).
  z.object({ type: z.literal('goTo'), page, match: z.number().int().min(0).max(99).optional(), cell: XlsxAddress.optional(), sheet: XlsxSheetName.optional() }).strict(),
  z.object({ type: z.literal('fit') }).strict(),
  z.object({ type: z.literal('theme'), accent: FILE_VIEW_COLOR, accent2: FILE_VIEW_COLOR, bg: FILE_VIEW_COLOR }).strict(),
  // F3: TXT line wrapping (on by default; other formats ignore it).
  z.object({ type: z.literal('wrap'), on: z.boolean() }).strict()
])
export type FileViewCommand = z.infer<typeof FileViewCommand>
export const FileViewCommandInput = z.object({ binding: FileViewBinding, command: FileViewCommand }).strict()
export type FileViewCommandInput = z.infer<typeof FileViewCommandInput>
export const FileViewEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }).strict(),
  z.object({ type: z.literal('error'), code: z.enum(['load_failed', 'invalid_document', 'password_required', 'renderer_gone', 'limit_exceeded']) }).strict(),
  // F6: an XLSX selection is a cell (page is its sheet's number, sheet its name); text is its shown value, empty for an
  // empty cell.
  z.object({ type: z.literal('selection'), text: z.string().max(8192), page: page.nullable(), cell: XlsxAddress.optional(), sheet: XlsxSheetName.optional() }).strict(),
  z.object({ type: z.literal('pages'), page, total: page }).strict(),
  z.object({ type: z.literal('searchResults'), matches: z.array(z.object({ page, text: z.string().max(240), label: z.string().max(40).optional() }).strict()).max(100), truncated: z.boolean() }).strict(),
  z.object({ type: z.literal('zoom'), scale: z.number().min(0.25).max(5), fit: z.boolean() }).strict(),
  z.object({ type: z.literal('noText') }).strict()
])
export type FileViewEvent = z.infer<typeof FileViewEvent>
export type FileViewNotification = { binding: FileViewBinding; event: FileViewEvent }
