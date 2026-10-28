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

// D52 (live test 7, Codex 0.164.0): the update menu Codex opened right after the card's first message, as relayed.
export const UPDATE_MENU = ['  ✨ Update available · 0.164.0 → 0.165.0', '', '› 1. Update now (runs npm install -g @openai/codex)', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip']
export function codexMenuInspection(menu: string[] = UPDATE_MENU): Inspection {
  const lines = [...menu]
  while (lines.length < 30) lines.unshift('')
  return codexInspection(undefined, {
    lines, rows: lines.length, cols: 100, cursor: { x: 2, y: lines.findIndex(line => /^› \d+\./.test(line)) },
    styled: lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
  })
}

// Synthetic 0.164.0 composer: soft wraps, plain (non-dim) paste, blank
// padding before the model/cwd/context footer, cursor on the last input row.
export function codex164Inspection(content?: string, changes: Partial<Inspection> = {}): Inspection {
  const width = 70
  const input = content === undefined ? ['Ask Codex to do anything'] : content.split('\n').flatMap(line => {
    const rows: string[] = []
    for (let i = 0; i === 0 || i < line.length; i += width) rows.push(line.slice(i, i + width))
    return rows
  })
  const lines = ['Codex 0.164.0', '', ...input.map((line, i) => (i ? '  ' : '› ') + line), '', 'GPT-6.1-Sol low · cwd · Context 5% used']
  while (lines.length < 30) lines.unshift('')
  const row = lines.length - 3
  return codexInspection(content, {
    lines, rows: lines.length, cols: width + 2,
    cursor: { x: content === undefined ? 2 : 2 + input.at(-1)!.length, y: row },
    styled: lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] })),
    ...changes
  })
}
