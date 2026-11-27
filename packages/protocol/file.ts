import { z } from 'zod'

export const FILE_MAX_BYTES = 50 * 1024 * 1024
export const FILE_VIEW_EVENT_MAX_BYTES = 64 * 1024
export const FILE_VIEW_EVENT_PREFIX = 'stcore-file-event:'
export const FILE_VIEW_COMMAND_EVENT = 'stcore-file-command'
export const FileFormat = z.enum(['pdf', 'txt'])
export type FileFormat = z.infer<typeof FileFormat>
export const FileNodeData = z.object({ title: z.string().max(200), format: FileFormat }).strict()
export const FileRef = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
export type FileRef = z.infer<typeof FileRef>
export const FileOpenInput = FileRef.omit({ nodeId: true }).extend({
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
  width: z.number().min(1).max(20000).optional(), height: z.number().min(1).max(20000).optional()
}).strict()
export type FileOpenInput = z.infer<typeof FileOpenInput>
export const FileHash = z.string().regex(/^[a-f0-9]{64}$/)
export const FileStatus = z.enum(['capturing', 'ready', 'unverified', 'changed', 'missing', 'busy', 'denied', 'too_large', 'error'])
export type FileStatus = z.infer<typeof FileStatus>
export const FileState = FileRef.extend({
  seq: z.number().int().positive(),
  name: z.string().min(1).max(255),
  format: FileFormat,
  status: FileStatus,
  revision: z.object({ hash: FileHash, bytes: z.number().int().min(0).max(FILE_MAX_BYTES), verified: z.boolean() }).strict().nullable()
}).strict()
export type FileState = z.infer<typeof FileState>
export const FileReserveViewInput = FileRef.extend({ revision: FileHash }).strict()
export type FileReserveViewInput = z.infer<typeof FileReserveViewInput>
export const FileViewBinding = FileReserveViewInput.extend({ viewId: z.string().uuid(), generation: z.number().int().positive() }).strict()
export type FileViewBinding = z.infer<typeof FileViewBinding>
export const FileViewReservation = z.object({
  binding: FileViewBinding, src: z.string().regex(/^about:blank#stcore-file-[a-f0-9]{64}$/),
  partition: z.string().regex(/^stcore-file-[a-f0-9-]{36}$/)
}).strict()
export type FileViewReservation = z.infer<typeof FileViewReservation>
const page = z.number().int().positive()
export const FileViewCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('zoom'), scale: z.number().min(0.25).max(5) }).strict(),
  z.object({ type: z.literal('search'), query: z.string().max(512) }).strict(),
  z.object({ type: z.literal('goTo'), page }).strict()
])
export type FileViewCommand = z.infer<typeof FileViewCommand>
export const FileViewCommandInput = z.object({ binding: FileViewBinding, command: FileViewCommand }).strict()
export type FileViewCommandInput = z.infer<typeof FileViewCommandInput>
export const FileViewEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }).strict(),
  z.object({ type: z.literal('error'), code: z.enum(['load_failed', 'invalid_document', 'password_required', 'renderer_gone']) }).strict(),
  z.object({ type: z.literal('selection'), text: z.string().max(8192), page: page.nullable() }).strict(),
  z.object({ type: z.literal('pages'), page, total: page }).strict(),
  z.object({ type: z.literal('searchResults'), matches: z.array(z.object({ page, text: z.string().max(240) }).strict()).max(100), truncated: z.boolean() }).strict()
])
export type FileViewEvent = z.infer<typeof FileViewEvent>
export type FileViewNotification = { binding: FileViewBinding; event: FileViewEvent }
