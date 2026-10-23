import { z } from 'zod'

export const HookRejection = z.enum(['auth', 'event_mismatch', 'invalid_payload', 'subagent', 'provider_mismatch', 'session_ended', 'internal'])
export type HookRejection = z.infer<typeof HookRejection>
export const HookDeliveryReason = z.enum(['hook_never_connected', 'hook_auth_failed', 'hook_rejected', 'hook_session_start_missing'])
export type HookDeliveryReason = z.infer<typeof HookDeliveryReason>
export const HookDiagnostics = z.object({
  configuration: z.object({ source: z.enum(['unknown', 'none', 'file', 'argv']), files: z.array(z.string().max(32767)).max(16) }).strict(),
  sessionStart: z.enum(['never', 'received', 'accepted', 'rejected']),
  rejection: HookRejection.nullable(),
  lastPipeAt: z.number().int().nonnegative().nullable(),
  lastHookAt: z.number().int().nonnegative().nullable(),
  lastAuthFailureAt: z.number().int().nonnegative().nullable(),
  lastAuthFailureCode: z.literal('auth').nullable(),
  // A rejected unauthenticated claim is diagnostic only, not proof of the caller's identity.
  authFailures: z.number().int().nonnegative()
}).strict()
export type HookDiagnostics = z.infer<typeof HookDiagnostics>
