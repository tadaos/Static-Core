import { z } from 'zod'

export const AutoResumeState = z.enum(['queued', 'prefilling', 'launching', 'waiting_ready', 'ready', 'launched', 'prefilled', 'skipped', 'waiting_user', 'cancelled'])
export type AutoResumeState = z.infer<typeof AutoResumeState>
export const AutoResumeReason = z.enum(['opt_out', 'no_autorun', 'empty', 'indeterminate', 'invalid_id', 'cwd_changed', 'preset_unknown', 'detector_unavailable', 'discovery_ambiguous', 'resume_rejected', 'fallback_startup', 'timeout', 'human_input', 'launch_failed', 'write_unknown', 'target_exited', 'generation_changed', 'shutdown', 'superseded'])
export type AutoResumeReason = z.infer<typeof AutoResumeReason>
export const AutoResumeDetailCode = z.enum(['no_saved_agent', 'provider_mismatch', 'missing_cwd', 'invalid_startup', 'compound_command', 'unclosed_quote', 'binary_mismatch', 'resume_already_present', 'command_too_long', 'unsupported_resume', 'pty_limit', 'prepare_failed', 'submit_failed', 'adapter_absent', 'resume_error_exact', 'persist_failed'])
export type AutoResumeDetailCode = z.infer<typeof AutoResumeDetailCode>
export const AUTO_RESUME_REASONS = AutoResumeReason.options
export const AUTO_RESUME_DETAIL_CODES = AutoResumeDetailCode.options
// Observational diagnostics, independent of launch/resume composition details. Never TUI text.
export const AutoResumeReadinessReason = z.enum(['inspect_pending', 'not_started', 'styles_unavailable', 'screen_unstable', 'hooks_review', 'no_composer', 'unknown_footer', 'cursor_not_at_start', 'human_draft', 'selection_or_overlay', 'modal_or_busy', 'claude_layout_unrecognized', 'placeholder_style_unrecognized', 'readiness_unrecognized'])
export type AutoResumeReadinessReason = z.infer<typeof AutoResumeReadinessReason>
export const AutoResumeProgress = z.object({
  bootId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  nodeId: z.string().uuid(),
  operationId: z.string().uuid(),
  cardId: z.string().uuid().nullable(),
  generation: z.number().int().nonnegative().nullable(),
  seq: z.number().int().nonnegative(),
  state: AutoResumeState,
  resume: z.enum(['exact', 'none', 'indeterminate']),
  association: z.enum(['saved', 'confirmed', 'absent', 'invalidated']),
  reason: AutoResumeReason.nullable(),
  warnings: z.array(AutoResumeReason).max(8),
  detailCode: AutoResumeDetailCode.nullable(),
  readinessReason: AutoResumeReadinessReason.nullable().optional(),
  fallbackUsed: z.boolean(),
  at: z.number().int().nonnegative(),
  deadlineAt: z.number().int().nonnegative().nullable()
}).strict()
export type AutoResumeProgress = z.infer<typeof AutoResumeProgress>
export const AutoResumeSnapshotInput = z.object({ workspaceId: z.string().uuid() }).strict()
export const AutoResumeSnapshot = z.object({ bootId: z.string().uuid(), items: z.array(AutoResumeProgress).max(10000) }).strict()
export const AutoResumeCancelInput = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
export const AutoResumeCancelResult = z.object({ cancelled: z.boolean(), operationId: z.string().uuid().nullable() }).strict()
export type AutoResumeReadyResult = { ready: boolean; reason: AutoResumeReason | null; detailCode: AutoResumeDetailCode | null; readinessReason?: AutoResumeReadinessReason | null }
