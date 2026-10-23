import { z } from 'zod'
import { DeliveryBinding } from './delivery'

export const CaptureVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,40})?$/)
export const DeliveryCaptureInput = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid(), binding: DeliveryBinding, version: CaptureVersion, diagnostic: z.boolean().optional() }).strict()
export const DeliveryCaptureSaveInput = z.object({ captureId: z.string().uuid(), confirmed: z.literal(true), digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict()
const Run = z.object({ text: z.string().max(2000).regex(/^[^\p{Cc}\p{Cf}]*$/u), fg: z.number().int(), bg: z.number().int(), dim: z.boolean(), italic: z.boolean(), inverse: z.boolean() }).strict()
const Region = z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).strict()
export const DeliveryAnyCaptureFixture = z.object({
  schemaVersion: z.literal(1),
  origin: z.literal('real-user-capture'),
  validation: z.enum(['readiness-only', 'diagnostic-only']),
  diagnostic: z.boolean().optional(),
  preset: z.enum(['claude', 'codex']),
  version: CaptureVersion,
  versionSource: z.literal('user-reported'),
  viewport: z.object({ cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }).strict(),
  cursor: z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), relativeTo: z.literal('composer') }).strict(),
  composer: Region,
  modes: z.object({ bracketedPaste: z.boolean(), altScreen: z.boolean() }).strict(),
  lines: z.array(z.string().max(2000).regex(/^[^\p{Cc}\p{Cf}]*$/u)).max(500),
  styled: z.array(z.object({ row: z.number().int().nonnegative(), runs: z.array(Run).max(1000) }).strict()).max(500),
  omittedRegions: z.array(Region).max(500)
}).strict().superRefine((value, ctx) => {
  if ((value.diagnostic === true) !== (value.validation === 'diagnostic-only')) ctx.addIssue({ code: 'custom', message: 'Diagnostic captures cannot validate readiness' })
  if (value.lines.length !== value.viewport.rows || value.styled.length !== value.viewport.rows || value.composer.start > value.composer.end || value.composer.end >= value.viewport.rows || value.cursor.x >= value.viewport.cols || value.cursor.y > value.composer.end - value.composer.start) ctx.addIssue({ code: 'custom', message: 'Invalid capture geometry' })
  for (let row = 0; row < value.styled.length; row++) {
    if (value.styled[row].row !== row || value.styled[row].runs.map(run => run.text).join('').trimEnd() !== value.lines[row].trimEnd()) ctx.addIssue({ code: 'custom', message: 'Invalid styled row' })
  }
  for (const region of value.omittedRegions) {
    if (region.start > region.end || region.end >= value.viewport.rows) ctx.addIssue({ code: 'custom', message: 'Invalid omitted region' })
    for (let row = region.start; row <= Math.min(region.end, value.viewport.rows - 1); row++) {
      if (value.lines[row] !== '' || value.styled[row]?.runs.length) ctx.addIssue({ code: 'custom', message: 'Omitted data must be empty' })
    }
  }
})
export const DeliveryCaptureFixture = DeliveryAnyCaptureFixture.refine(value => value.diagnostic !== true, 'Diagnostic capture is not readiness evidence')
export type DeliveryCaptureFixture = z.infer<typeof DeliveryCaptureFixture>
export const DeliveryDiagnosticCaptureFixture = DeliveryAnyCaptureFixture.refine(value => value.diagnostic === true, 'Expected diagnostic capture')
export type DeliveryAnyCaptureFixture = z.infer<typeof DeliveryAnyCaptureFixture>
export const DeliveryCaptureResult = z.object({
  captureId: z.string().uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  fixture: DeliveryAnyCaptureFixture,
  preview: z.string().max(1000000)
}).strict()
export const DeliveryCaptureSaveResult = z.object({ filename: z.string().min(1).max(2048) }).strict()
