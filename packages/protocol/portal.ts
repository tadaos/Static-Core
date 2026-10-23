import { z } from 'zod'

export const PortalNode = z.object({ workspaceId: z.string().uuid(), portalId: z.string().uuid() }).strict()
export type PortalNode = z.infer<typeof PortalNode>
export const PortalBinding = PortalNode.extend({ instance: z.string().uuid(), generation: z.number().int().positive() }).strict()
export type PortalBinding = z.infer<typeof PortalBinding>
export const PortalErrorCode = z.enum([
  'portal_not_found', 'portal_forbidden', 'portal_generation_changed', 'portal_destroyed',
  'portal_not_ready', 'portal_debugger_detached', 'portal_navigation_denied', 'portal_permission_denied',
  'portal_selector_invalid', 'portal_selector_ambiguous', 'portal_target_not_editable', 'portal_out_of_bounds',
  'portal_limit_exceeded', 'portal_busy', 'portal_timeout', 'portal_cancelled', 'portal_shutdown', 'portal_transport_failed'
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
