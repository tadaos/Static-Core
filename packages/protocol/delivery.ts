import { z } from 'zod'
import { HookDiagnostics } from './hook-diagnostics'

export const RequestId = z.string().regex(/^[\w-]{8,80}$/)
export const SCREEN_REPLY_REASON = 'screen_reply' as const
export const ASK_BACK_REASON = 'ask_back' as const
export const ScreenReplyStopReason = z.enum(['screen_reply_timeout', 'target_exited', 'edge_revoked', 'human_input', 'shell_prompt_changed'])
export type ScreenReplyStopReason = z.infer<typeof ScreenReplyStopReason>
export const DeliveryState = z.enum(['queued', 'attempting', 'attempted', 'confirmed', 'unknown', 'failed'])
export type DeliveryState = z.infer<typeof DeliveryState>
export const DeliveryBinding = z.object({
  workspaceId: z.string().uuid(), nodeId: z.string().uuid(), cardId: z.string().uuid(),
  agentId: z.string().uuid(), generation: z.number().int().nonnegative()
}).strict()
export type DeliveryBinding = z.infer<typeof DeliveryBinding>
export const QueueStateInput = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
const ResolutionBase = { binding: DeliveryBinding, requestId: RequestId, resolutionId: z.string().uuid() }
export const ResolveDelivery = z.discriminatedUnion('action', [
  z.object({ ...ResolutionBase, action: z.literal('mark_delivered') }).strict(),
  z.object({ ...ResolutionBase, action: z.literal('resend'), acknowledgeDuplicateRisk: z.literal(true),
    newRequestId: RequestId, expectedTarget: DeliveryBinding }).strict(),
  z.object({ ...ResolutionBase, action: z.literal('cancel'), acknowledgeMayHaveBeenDelivered: z.literal(true) }).strict()
])
export type ResolveDelivery = z.infer<typeof ResolveDelivery>
export const ResolutionRecord = z.object({
  id: z.string().uuid(), action: z.enum(['mark_delivered', 'resend', 'cancel']),
  at: z.number().int().nonnegative(), source: z.enum(['desktop', 'cli']), replacementRequestId: RequestId.nullable()
}).strict()
export type ResolutionRecord = z.infer<typeof ResolutionRecord>
export const ResolveDeliveryResult = z.object({
  requestId: RequestId, state: DeliveryState, resolution: ResolutionRecord,
  replacementRequestId: RequestId.nullable(), blocked: z.boolean()
}).strict()
export type ResolveDeliveryResult = z.infer<typeof ResolveDeliveryResult>
export const DeliveryConfirmation = z.object({
  source: z.enum(['hook', 'screen']), at: z.number().int().nonnegative(), turnId: z.string().optional()
}).strict()
export const DeliveryQueueRequest = z.object({
  id: RequestId, origin: z.string(), target: z.string(), binding: DeliveryBinding.nullable(),
  deliveryState: DeliveryState, outcome: z.enum(['pending', 'replied', 'unknown', 'failed', 'cancelled']),
  attemptId: z.string().uuid().nullable(), attemptedAt: z.number().int().nonnegative().nullable(),
  reason: z.string().nullable(), createdAt: z.number().int().nonnegative(),
  result: z.string().nullable(), lateResult: z.string().nullable(), candidate: z.string().nullable(),
  confirmation: DeliveryConfirmation.nullable(), resolution: ResolutionRecord.nullable(), replacementOf: RequestId.nullable()
}).strict()
export const DeliveryQueueSnapshot = z.object({
  workspaceId: z.string().uuid(), nodeId: z.string().uuid(), paused: z.boolean(),
  agent: z.object({ binding: DeliveryBinding, preset: z.string(), state: z.enum(['starting', 'active']),
    version: z.string().nullable() }).strict().nullable(),
  requests: z.array(DeliveryQueueRequest),
  delivery: z.object({ enabled: z.boolean(), reason: z.string().nullable(), blockedBy: z.array(RequestId),
    hooks: HookDiagnostics.optional()
  }).strict()
}).strict()
export type DeliveryQueueSnapshot = z.infer<typeof DeliveryQueueSnapshot>
