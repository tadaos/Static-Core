import type { Inspection } from '../terminals'
import fixture from '../fixtures/delivery/codex/synthetic.json'

export function codexInspection(content?:string, changes:Partial<Inspection> = {}): Inspection {
  const input = content === undefined ? ['› '] : content.split('\n').map((line, index) => (index ? '  ' : '› ') + line)
  const lines = [fixture.lines[0], '', ...input, fixture.lines[3]]
  // Keep geometry stable while the input grows.
  while (lines.length < 20) lines.unshift('')
  const row = lines.length - 2
  return {
    sessionId: 'synthetic',
    generation: 1,
    seq: content === undefined ? 1 : 2,
    exited: false,
    lines,
    cursor: {x: content === undefined ? 2 : input.at(-1)!.length, y: row},
    cols: fixture.cols,
    rows: lines.length,
    bracketedPaste: true,
    altScreen: false,
    humanInputRevision: 0,
    promptRevision: 1,
    promptSeq: 1,
    lastOutputAt: 0,
    lastHumanInputAt: null,
    styled: lines.map((text, row) => ({row, runs:[{text, fg:-1, bg:-1, dim:false, italic:false, inverse:false}]})),
    ...changes
  }
}
