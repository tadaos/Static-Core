import { z } from 'zod'

export const PortalNode = z.object({ workspaceId: z.string().uuid(), portalId: z.string().uuid() }).strict()
export type PortalNode = z.infer<typeof PortalNode>
export const PortalBinding = PortalNode.extend({ instance: z.string().uuid(), generation: z.number().int().positive() }).strict()
export type PortalBinding = z.infer<typeof PortalBinding>
export const PortalErrorCode = z.enum([
  'portal_not_found', 'portal_forbidden', 'portal_generation_changed', 'portal_destroyed',
  'portal_not_ready', 'portal_debugger_detached', 'portal_navigation_denied', 'portal_permission_denied',
  'portal_selector_invalid', 'portal_selector_ambiguous', 'portal_target_not_editable', 'portal_out_of_bounds',
  'portal_limit_exceeded', 'portal_busy', 'portal_timeout', 'portal_cancelled', 'portal_shutdown', 'portal_transport_failed',
  // D51a: a date, time, datetime-local, month or week field given a value outside its HTML format or min/max.
  'portal_value_invalid',
  // D51b: a page's alert/confirm/prompt/beforeunload is open (and blocks the page), or none is open to answer.
  'portal_dialog_open', 'portal_no_dialog'
])
export type PortalErrorCode = z.infer<typeof PortalErrorCode>
export const PortalUrl = z.string().min(1).max(4096).refine(value => {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !/[\p{Cc}\p{Cf}]/u.test(value)
  } catch {
    return false
  }
})
export const PortalProgress = z.object({
  binding: PortalBinding,
  epoch: z.number().int().positive(),
  seq: z.number().int().nonnegative(),
  url: z.string().max(4096),
  title: z.string().max(512),
  loading: z.boolean(),
  attached: z.boolean(),
  destroyed: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  driver: z.object({ agentId: z.string().uuid(), name: z.string().max(128), domain: z.string().max(253) }).strict().nullable(),
  hasGrant: z.boolean(),
  driving: z.boolean(),
  error: z.object({ code: PortalErrorCode, mayHaveActed: z.boolean() }).strict().nullable()
}).strict()
export type PortalProgress = z.infer<typeof PortalProgress>
export const PortalAttachResult = z.object({ binding: PortalBinding, token: z.string().regex(/^[a-f0-9]{64}$/), src: z.string().regex(/^about:blank#stcore-portal-[a-f0-9]{64}$/), partition: z.string().regex(/^persist:ws-[a-f0-9-]{36}$/) }).strict()
export const PortalBounds = z.object({
  binding: PortalBinding,
  revision: z.number().int().nonnegative(),
  rect: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().min(0).max(20000), height: z.number().finite().min(0).max(20000) }).strict(),
  clip: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().min(0).max(20000), height: z.number().finite().min(0).max(20000) }).strict(),
  visible: z.boolean(),
  active: z.boolean()
}).strict()
export type PortalBounds = z.infer<typeof PortalBounds>
export const PortalNavigateInput = PortalNode.extend({ url: PortalUrl }).strict()
export const PortalHistoryInput = PortalNode.extend({ action: z.enum(['back', 'forward', 'reload', 'stop']) }).strict()
export const PortalStateInput = PortalNode
export const PortalInterruptInput = PortalNode

export const PORTAL_KEYS = ['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const
const Selector = z.string().min(1).max(1024).regex(/^[^\p{Cc}\p{Cf}]*$/u)
export const PortalOperation = z.discriminatedUnion('command', [
  z.object({ command: z.literal('navigate'), url: PortalUrl }).strict(),
  z.object({ command: z.literal('read'), selector: Selector.optional(), maxChars: z.number().int().min(1).max(32768).default(32768) }).strict(),
  z.object({ command: z.literal('click'), selector: Selector.optional(), point: z.object({ x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative() }).strict().optional() }).strict().refine(value => (value.selector === undefined) !== (value.point === undefined)),
  z.object({ command: z.literal('type'), selector: Selector.optional(), text: z.string().min(1).max(8192).regex(/^[^\p{Cc}\p{Cf}]*$/u) }).strict(),
  z.object({ command: z.literal('screenshot'), format: z.literal('png').default('png') }).strict(),
  // D42 (live test 2026-10-28): a page taller than the card had controls an agent could not reach.
  z.object({ command: z.literal('scroll'), selector: Selector.optional(), by: z.number().int().min(-100000).max(100000).optional() }).strict().refine(value => (value.selector === undefined) !== (value.by === undefined)),
  // D43: Enter, Esc and the like, to the focused element (or the selector, focused first).
  z.object({ command: z.literal('key'), key: z.enum(PORTAL_KEYS), selector: Selector.optional() }).strict(),
  // D51c: the files the Portal's page downloaded, saved without a dialog in its card's folder.
  z.object({ command: z.literal('downloads') }).strict(),
  // D51b: the agent answers the page's open dialog; --text only accepts a prompt.
  z.object({ command: z.literal('dialog'), action: z.enum(['accept', 'dismiss']), text: z.string().max(8192).regex(/^[^\p{Cc}\p{Cf}]*$/u).optional() }).strict().refine(value => value.text === undefined || value.action === 'accept')
])
export type PortalOperation = z.infer<typeof PortalOperation>
export const PortalCommand = z.object({ binding: PortalBinding, operation: PortalOperation }).strict()
export type PortalCommand = z.infer<typeof PortalCommand>
export const PortalCommandInput = z.object({ portalId: z.string().uuid(), instance: z.string().uuid(), generation: z.number().int().positive(), operation: PortalOperation }).strict()
// A download of the Portal's page (D51c): its file's name and full path, bytes received so far, and how it ended.
export const PortalDownload = z.object({ name: z.string().max(255), path: z.string().max(4096), bytes: z.number().int().nonnegative(), state: z.enum(['progressing', 'completed', 'cancelled', 'interrupted']) }).strict()
export type PortalDownload = z.infer<typeof PortalDownload>
const PortalData = z.union([
  z.object({ downloads: z.array(PortalDownload).max(20) }).strict(),
  z.object({ text: z.string().max(32768), truncated: z.boolean() }).strict(),
  z.object({ url: z.string().max(4096), title: z.string().max(512) }).strict(),
  z.object({ acted: z.literal(true) }).strict(),
  z.object({ format: z.literal('png'), data: z.string().max(4 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/), width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096) }).strict()
])
// The page's open dialog (D51b), reported with every command's result until the agent answers it.
export const PortalDialog = z.object({ type: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']), message: z.string().max(4096), defaultPrompt: z.string().max(4096) }).strict()
export type PortalDialog = z.infer<typeof PortalDialog>
export const PortalCommandResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), binding: PortalBinding, data: PortalData, dialog: PortalDialog.optional() }).strict(),
  z.object({ ok: z.literal(false), binding: PortalBinding, code: PortalErrorCode, mayHaveActed: z.boolean(), dialog: PortalDialog.optional() }).strict()
])
export type PortalCommandResult = z.infer<typeof PortalCommandResult>
export const PORTAL_RESPONSE_LIMIT = 4 * 1024 * 1024 + 16384
