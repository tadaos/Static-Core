import { z } from 'zod'

export const FILE_MAX_BYTES = 50 * 1024 * 1024
export const FILE_VIEW_EVENT_MAX_BYTES = 64 * 1024
export const FILE_VIEW_EVENT_PREFIX = 'stcore-file-event:'
export const FILE_VIEW_COMMAND_EVENT = 'stcore-file-command'
export const FileFormat = z.enum(['pdf', 'txt', 'docx', 'pptx'])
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
export const FileProposal = z.object({
  id: z.string().uuid(), hash: FileHash, base: FileHash, bytes: z.number().int().min(0).max(FILE_MAX_BYTES),
  format: z.enum(['txt', 'docx', 'pptx']), summary: z.string().max(1000),
  author: z.object({ id: z.string().uuid(), name: z.string().max(200) }).strict(),
  stale: z.boolean()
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
export const FILE_EXTRACT_UNITS = 100_000
export const FILE_EXTRACT_TEXT_BYTES = 8 * 1024 * 1024
export const FILE_EXTRACT_SLICE_CHARS = 32 * 1024
export const FILE_RETRY_AFTER_MS = 500

const fileTarget = z.string().min(1).max(200)
const fileStart = z.number().int().min(1).max(FILE_EXTRACT_UNITS)
const fileLimit = z.number().int().min(1).max(100)
export const FileCliInfo = z.object({ target: fileTarget }).strict()
export const FileCliPropose = FileCliInfo.extend({ path: z.string().min(1).max(4096), summary: z.string().max(1000).optional() })
export const FileCliRead = z.union([
  FileCliInfo.extend({ from: fileStart.optional(), limit: fileLimit.optional() }),
  FileCliInfo.extend({ cursor: z.string().min(1).max(512) })
])
export const FileReadQuery = z.object({ from: fileStart, offset: z.number().int().min(0).max(FILE_EXTRACT_TEXT_BYTES), limit: fileLimit }).strict()
export type FileReadQuery = z.infer<typeof FileReadQuery>
export type FileCliMethod = 'file.list' | 'file.info' | 'file.read' | 'file.copy' | 'file.propose'
export type FileCliCard = Pick<FileState, 'nodeId' | 'format' | 'status' | 'revision'> & { title: string }
export const FileOfficeAnchor = z.string().max(56).regex(/^(?:(?:p|slide):[1-9]\d{0,8}|table:[1-9]\d{0,8}\/row:[1-9]\d{0,8}\/cell:[1-9]\d{0,8})$/)
export type FileReadItem = { anchor: { unit: 'page' | 'line' | 'paragraph' | 'cell' | 'slide'; number: number; offset: number; quote: string; path?: string }; text: string }
export const FileExtractionError = z.enum([...Object.values(officeStatusErrors), 'file_extraction_failed', 'file_extraction_timeout', 'file_pptx_text_only'])
export type FileExtractionError = z.infer<typeof FileExtractionError>
export const FileExtractSlice = z.union([
  z.object({ error: FileExtractionError }).strict(),
  z.object({
    done: z.boolean(),
    fragments: z.array(z.object({ text: z.string().max(FILE_EXTRACT_SLICE_CHARS), end: z.boolean(), anchor: FileOfficeAnchor.optional() }).strict()).max(128)
  }).strict().refine(slice => slice.fragments.reduce((size, fragment) => size + fragment.text.length, 0) <= FILE_EXTRACT_SLICE_CHARS)
])
export type FileExtractSlice = z.infer<typeof FileExtractSlice>
export type FileCliError = FileExtractionError | 'file_invalid_arguments' | 'file_unauthorized' | 'file_transport' |
  'file_not_connected' | 'file_ambiguous' | 'file_not_ready' | 'file_invalid_cursor' | 'file_stale_cursor' |
  'file_range_invalid' | 'file_queue_full' | 'file_failed' | 'work_root_not_granted' | 'file_unsupported' |
  'file_invalid_path' | 'file_work_not_found' | 'file_format_mismatch'
export type FileCliResult = { untrusted: true } & (
  | { ok: false; error: FileCliError; hint?: string; candidates?: Pick<FileCliCard, 'nodeId' | 'title'>[] }
  | { ok: true; files: FileCliCard[] }
  | { ok: true; file: FileCliCard }
  | { ok: true; path: string; revision: string }
  | { ok: true; proposal: FileProposal }
  | { ok: true; status: 'processing'; revision: string | null; retry_after_ms: number }
  | { ok: true; status: 'ready' | 'no_text'; revision: string; total: number; items: FileReadItem[]; truncated: boolean; cursor: string | null }
)

export const fileCliError = (error: FileCliError): FileCliResult => ({ ok: false, untrusted: true, error })
export const fileCliJson = (value: FileCliResult): string =>
  JSON.stringify(value).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')) + '\n'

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
  z.object({ type: z.literal('goTo'), page, match: z.number().int().min(0).max(99).optional() }).strict(),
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
  z.object({ type: z.literal('selection'), text: z.string().max(8192), page: page.nullable() }).strict(),
  z.object({ type: z.literal('pages'), page, total: page }).strict(),
  z.object({ type: z.literal('searchResults'), matches: z.array(z.object({ page, text: z.string().max(240), label: z.string().max(40).optional() }).strict()).max(100), truncated: z.boolean() }).strict(),
  z.object({ type: z.literal('zoom'), scale: z.number().min(0.25).max(5), fit: z.boolean() }).strict(),
  z.object({ type: z.literal('noText') }).strict()
])
export type FileViewEvent = z.infer<typeof FileViewEvent>
export type FileViewNotification = { binding: FileViewBinding; event: FileViewEvent }
