import type { DeliveryBinding } from '../../../packages/protocol/delivery'
export type Preset = 'claude' | 'codex' | 'opencode' | 'antigravity'
export type Verdict = { ready: boolean; reason: string | null }
export type Evidence = { ok: boolean; reason: string | null; seq: number }
// symbols-dropped: the text matches once symbol characters (arrows, emoji…) the TUI did not render are ignored.
export type PasteEvidence = Evidence & { proof: 'full-text' | 'collapsed-marker' | 'symbols-dropped' | 'prefix' | null }
export type StyledCell = { text: string; fg: number; bg: number; dim: boolean; italic: boolean; inverse: boolean }
// Styled rows use Terminals' runs without expanding wide/combining glyphs into fake columns.
export type DeliveryScreen = {
  seq: number; parsedAt: number; lines: string[]; styled: { row: number; cells: StyledCell[] }[]
  cursor: { x: number; y: number }; cols: number; rows: number
  bracketedPaste: boolean; altScreen: boolean; lastTypedAt: number | null; lastOutputAt?: number | null
  humanInputRevision: number; promptRevision: number; promptSeq: number; exited: boolean
  hash?: string; hashChangedAt?: number | null; hashChanges?: number
}
export type AttemptContext = {
  binding: DeliveryBinding; requestId: string; attemptId: string; envelope: string; envelopeHash: string
  signal: AbortSignal; baseline: DeliveryScreen; humanInputRevision: number
  hooks: boolean
  writePaste(text: string): void; writeEnter(): void
}
export type ConfirmationInput =
  | { kind: 'hook'; event: 'UserPromptSubmit'; agentId: string; generation: number; providerId: string; turnId: string; prompt: string }
  | { kind: 'screen'; beforeEnter: DeliveryScreen; afterEnter: DeliveryScreen }
export interface DeliveryAdapter {
  readonly preset: Preset
  ready(screen: DeliveryScreen): Verdict
  paste(ctx: AttemptContext): Promise<void>
  verify(screen: DeliveryScreen, ctx: AttemptContext): PasteEvidence
  verifyPrefix?(screen: DeliveryScreen, ctx: AttemptContext): PasteEvidence
  submit(ctx: AttemptContext): Promise<void>
  confirm(evidence: ConfirmationInput, ctx: AttemptContext): Evidence
}
