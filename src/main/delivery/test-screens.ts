import type { Inspection } from '../terminals'
import type { AttemptContext, ConfirmationInput } from './adapter'
import { deliveryScreen } from './host'
import fixture from '../fixtures/claude-2.1.305.json'

export const binding = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  nodeId: '22222222-2222-4222-8222-222222222222',
  cardId: '33333333-3333-4333-8333-333333333333',
  agentId: '44444444-4444-4444-8444-444444444444',
  generation: 1
}
export const envelope = 'This is Origem. Please review this ação  com espaços and explain the result in detail.\nKeep the important evidence in your answer and report back to Origem when the task is complete.'
export function inspection(content?: string, changes: Partial<Inspection> = {}): Inspection {
  const lines = [...fixture.doneIdle.lines]
  let cursor = { ...fixture.doneIdle.cursor }
  if (content !== undefined) {
    const input = content.split('\n').map((line, i) => (i ? '  ' : '❯\u00a0') + line)
    lines.splice(cursor.y, 1, ...input)
    cursor = { x: 2 + input.at(-1)!.length, y: cursor.y + input.length - 1 }
  }
  return {
    sessionId: binding.agentId,
    generation: 1,
    seq: content === undefined ? 1 : 2,
    exited: false,
    lines,
    cursor,
    cols: 120,
    rows: lines.length,
    bracketedPaste: true,
    altScreen: false,
    lastOutputAt: 0,
    lastHumanInputAt: null,
    humanInputRevision: 0,
    promptRevision: 1,
    promptSeq: 1,
    styled: lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] })),
    ...changes
  }
}
// Keep geometry constant when multi-line input grows, as a real viewport does.
export function pasted(content = envelope, changes: Partial<Inspection> = {}) {
  const raw = inspection(content)
  const shift = raw.lines.length - fixture.doneIdle.lines.length
  raw.lines = raw.lines.slice(shift)
  raw.cursor.y -= shift
  raw.rows = raw.lines.length
  raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
  return { ...raw, ...changes }
}
export function context(): AttemptContext {
  return {
    binding,
    requestId: 'test-request',
    attemptId: 'test-attempt',
    envelope,
    envelopeHash: 'test-hash',
    signal: new AbortController().signal,
    baseline: deliveryScreen(inspection(), 0, null),
    humanInputRevision: 0,
    hooks: true,
    writePaste() {},
    writeEnter() {}
  }
}
export function hook(changes: Partial<Extract<ConfirmationInput, { kind: 'hook' }>> = {}): ConfirmationInput {
  return {
    kind: 'hook',
    event: 'UserPromptSubmit',
    agentId: binding.agentId,
    generation: 1,
    providerId: '55555555-5555-4555-8555-555555555555',
    turnId: 'turn-1',
    prompt: envelope,
    ...changes
  }
}
