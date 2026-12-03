// F6 · the File card's side of XLSX: cell anchors, the changed cells of a proposal, the blocked states and the
// request band restored from main's list.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FileViewCommand, FileViewEvent, type FileAgentRequestEntry, type FileProposal } from '../../../packages/protocol/file'
import { anchorLabel, anchorTarget, selectionAnchor, selectionLine, shownRequest, RECENT_REQUEST_MS } from './file-notes'
import { actionLabel, cellContent, changesLine, formatNotice, proposalView, statusRow } from './file-state'
import { FileProposals } from './FileProposals'
import { parseCommand } from '../../file-viewer/host'

const hash = 'ab'.repeat(32), base = 'cd'.repeat(32)
const ids = { workspaceId: '00000000-0000-4000-8000-000000000001', nodeId: '00000000-0000-4000-8000-000000000002' }

describe('XLSX cell anchors (F6)', () => {
  it('anchors a selected cell as the contract says: unit cell, its row, Aba!A1, no quote', () => {
    const input = selectionAnchor('xlsx', hash, { text: 'R$ 4.500,00', page: 1, cell: 'G9', sheet: 'Página1' }, 1)
    expect(input).toEqual({ revision: hash, anchor: { unit: 'cell', number: 9, quote: '', path: 'Página1!G9' } })
    expect(selectionLine(input)).toBe('Célula Página1!G9')
  })
  it('has no point without a selected cell, nor on a proposal', () => {
    expect(selectionAnchor('xlsx', hash, null, 1)).toBeNull()
    expect(selectionAnchor('xlsx', null, { text: '', page: 1, cell: 'A1', sheet: 'S' }, 1)).toBeNull()
  })
  it('names and goes to an anchor by its sheet and cell, the last "!" splitting them', () => {
    const anchor = { unit: 'cell' as const, number: 3, offset: 0, quote: '', path: 'Vendas!2026!B3' }
    expect(anchorLabel(anchor)).toBe('Célula Vendas!2026!B3')
    expect(anchorTarget(anchor, 'xlsx')).toEqual({ sheet: 'Vendas!2026', cell: 'B3' })
  })
})

describe('XLSX preview transport (F6)', () => {
  it('takes goTo with a cell and a sheet name, and refuses a cell with a match', () => {
    expect(parseCommand({ type: 'goTo', page: 1, cell: 'B3', sheet: 'Página1' })).toEqual({ type: 'goTo', page: 1, cell: 'B3', sheet: 'Página1' })
    expect(parseCommand({ type: 'goTo', page: 2, cell: 'B3' })).toEqual({ type: 'goTo', page: 2, cell: 'B3' })
    expect(parseCommand({ type: 'goTo', page: 1, cell: 'B3', match: 0 })).toBeNull()
    expect(parseCommand({ type: 'goTo', page: 1, cell: '$B$3' })).toBeNull()
    expect(parseCommand({ type: 'goTo', page: 1, cell: 'B3', sheet: 'a/b' })).toBeNull()
    expect(FileViewCommand.safeParse({ type: 'goTo', page: 1, cell: 'B3', sheet: 'Página1' }).success).toBe(true)
  })
  it('accepts a cell selection, empty text included', () => {
    expect(FileViewEvent.safeParse({ type: 'selection', text: '', page: 1, cell: 'A1', sheet: 'Plan 1' }).success).toBe(true)
    expect(FileViewEvent.safeParse({ type: 'selection', text: '', page: 1, cell: 'a1' }).success).toBe(false)
  })
})

const diff: NonNullable<FileProposal['xlsxDiff']> = {
  total: 3, truncated: true,
  changes: [
    { sheet: 'Página1', cell: 'G9', before: { formula: null, savedValue: { type: 'number', text: '4500' }, state: 'value' }, after: { formula: null, savedValue: { type: 'number', text: '4800' }, state: 'value' }, recalculateOnOpen: false },
    { sheet: 'Página1', cell: 'B5', before: { formula: { text: 'SUM(I9:I16)', kind: 'normal' }, savedValue: { type: 'number', text: '29969.5' }, state: 'formula_cached' },
      after: { formula: { text: 'SUM(I9:I17)', kind: 'normal' }, savedValue: null, state: 'formula_without_cached_value' }, recalculateOnOpen: true }
  ]
}
const proposal: FileProposal = { id: '00000000-0000-4000-8000-0000000000a1', hash, base, bytes: 10, format: 'xlsx', summary: 'Ajuste', author: { id: '00000000-0000-4000-8000-0000000000b1', name: 'Codex' }, stale: false, xlsxDiff: diff }

describe('XLSX proposal: changed cells (F6)', () => {
  it('says each side with formula and saved value apart', () => {
    expect(cellContent(null)).toBe('(vazia)')
    expect(cellContent(diff.changes[0].after)).toBe('4800')
    expect(cellContent(diff.changes[1].before)).toBe('=SUM(I9:I16) → 29969,5')
    expect(cellContent({ formula: null, savedValue: { type: 'boolean', text: '1' }, state: 'value' })).toBe('VERDADEIRO')
    expect(cellContent({ formula: null, savedValue: { type: 'string', text: '1.5' }, state: 'value' })).toBe('1.5')
    expect(cellContent(diff.changes[1].after)).toBe('=SUM(I9:I17) (sem valor salvo)')
    expect(changesLine(2, 3)).toBe('3 células alteradas (mostrando 2)')
    expect(changesLine(1, 1)).toBe('1 célula alterada')
  })
  it('lists the cells with before, after and the recalculation notice, as buttons', () => {
    const view = proposalView(proposal)
    expect(view.changes?.map(change => [change.cell, change.recalculate])).toEqual([['G9', false], ['B5', true]])
    const html = renderToStaticMarkup(createElement(FileProposals, { proposals: [view], revision: { hash: base, bytes: 1, verified: true }, shown: null, onShow: () => {}, act: async () => null, message: String }))
    expect(html).toContain('3 células alteradas (mostrando 2)')
    expect(html).toContain('<strong>Página1!G9</strong>')
    expect(html.match(/valor recalculado ao abrir no Excel/g)).toHaveLength(1)
  })
})

describe('XLSX states on the card (F6)', () => {
  it('names the spreadsheet cases and offers Abrir no Excel', () => {
    expect(statusRow('legacy_format', 'xlsx').hint).toMatch(/\.xls\)/)
    expect(statusRow('active_content', 'xlsx').hint).toMatch(/macros \(\.xlsm\)/)
    expect(statusRow('protected_document', 'xlsx').hint).toMatch(/proteção do Excel/)
    expect(statusRow('legacy_format', 'docx').hint).not.toMatch(/\.xls\)/)
    expect(actionLabel('openExternal', 'xlsx')).toBe('Abrir no Excel')
    expect(actionLabel('openExternal', 'pdf')).toBe('Abrir no aplicativo')
    expect(formatNotice('xlsx')).toMatchObject({ open: 'Abrir no Excel' })
  })
})

describe('Request band from main list (F6)', () => {
  const entry = (requestId: string, status: FileAgentRequestEntry['status'], createdAt: number): FileAgentRequestEntry =>
    ({ ...ids, requestId, status, reason: null, observation: false, proposal: false, createdAt, agent: 'Codex' })
  const now = 10 * RECENT_REQUEST_MS
  const a = '00000000-0000-4000-8000-00000000000a', b = '00000000-0000-4000-8000-00000000000b'
  it('shows the followed request, else the newest one open or recent, never a closed one', () => {
    const list = [entry(b, 'replied', now - 2 * RECENT_REQUEST_MS), entry(a, 'working', now - 3 * RECENT_REQUEST_MS)]
    expect(shownRequest(list, a, new Set(), now)?.requestId).toBe(a)
    expect(shownRequest(list, null, new Set(), now)).toBeNull()
    expect(shownRequest([entry(b, 'working', 0)], null, new Set(), now)?.requestId).toBe(b)
    expect(shownRequest([entry(b, 'replied', now - 1000)], null, new Set(), now)?.requestId).toBe(b)
    expect(shownRequest([entry(b, 'working', 0)], null, new Set([b]), now)).toBeNull()
  })
})
