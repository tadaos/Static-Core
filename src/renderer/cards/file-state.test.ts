import { describe, expect, it } from 'vitest'
import { FileStatus } from '../../../packages/protocol/file'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BLOCKED, STATUS, formatBytes, formatNotice, newerState, nodeFormat, previewKey, previewProblem, proposalError, proposalOutcome, proposalOutdated, proposalTitle, proposalView, revisionLabel, shownProposal, stepMatch, unitName, unitStep, zoomLabel, type ProposalView } from './file-state'
import { FileProposals } from './FileProposals'

const state = (seq: number) => ({ workspaceId: '00000000-0000-4000-8000-000000000001', nodeId: '00000000-0000-4000-8000-000000000002', seq, name: 'a.pdf', format: 'pdf' as const, status: 'ready' as const, revision: null })

describe('file card state', () => {
  it('has a word, a tone and an action for every status of the contract', () => {
    for (const status of FileStatus.options) {
      expect(STATUS[status].word).toBeTruthy()
      if (status !== 'ready' && status !== 'capturing') { expect(STATUS[status].hint).toBeTruthy(); expect(STATUS[status].actions.length).toBeGreaterThan(0) }
    }
    expect(STATUS.missing.actions).toEqual(['locate'])
    expect(STATUS.changed.actions).toEqual(['refresh'])
  })
  it('keeps only newer events', () => {
    expect(newerState(state(2), null)).toBe(true)
    expect(newerState(state(2), state(1))).toBe(true)
    expect(newerState(state(2), state(2))).toBe(false)
    expect(newerState(state(1), state(2))).toBe(false)
  })
  it('says preview failures in Portuguese with their action', () => {
    expect(previewProblem('password_required', 'pdf').action).toBe('openExternal')
    expect(previewProblem('invalid_document', 'txt').text).toContain('texto')
    expect(previewProblem('renderer_gone', 'pdf').action).toBe('reload')
    expect(previewProblem('load_failed', 'pdf').action).toBe('reload')
  })
  it('formats sizes, revisions and zoom', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1,5 KB')
    expect(formatBytes(50 * 1024 * 1024)).toBe('50,0 MB')
    expect(revisionLabel({ hash: 'ab'.repeat(32), bytes: 2048, verified: true })).toBe('rev. abababab · 2,0 KB')
    expect(revisionLabel(null)).toBe('sem prévia')
    expect(zoomLabel(1.25)).toBe('125%')
  })
  it('a new format with the same hash takes a new preview (F1b)', () => {
    const hash = 'ab'.repeat(32)
    expect(previewKey(hash, 'pdf')).not.toBe(previewKey(hash, 'txt'))
    expect(previewKey(hash, 'pdf')).toBe(previewKey(hash, 'pdf'))
    expect(previewKey(null, 'pdf')).toBeNull()
  })
  it('steps through the hits with wrap-around', () => {
    expect(stepMatch(-1, 3, 1)).toBe(0)
    expect(stepMatch(-1, 3, -1)).toBe(2)
    expect(stepMatch(2, 3, 1)).toBe(0)
    expect(stepMatch(0, 3, -1)).toBe(2)
    expect(stepMatch(0, 0, 1)).toBe(-1)
  })
})

describe('file card formats (F3)', () => {
  it('names units with the gender the buttons need', () => {
    expect(unitName('docx')).toBe('Parágrafo')
    expect(unitName('pptx', true)).toBe('slides')
    expect(unitStep('docx', 1)).toBe('Próximo parágrafo')
    expect(unitStep('pptx', -1)).toBe('Slide anterior')
    expect(unitStep('pdf', 1)).toBe('Próxima página')
    expect(unitStep('txt', -1)).toBe('Linha anterior')
  })
  it('says what each Office preview is and offers PowerPoint for a deck', () => {
    expect(formatNotice('docx')?.text).toBe('Visualização aproximada: a paginação pode diferir do Word')
    expect(formatNotice('pptx')).toEqual({ text: 'Visualização aproximada dos slides: fontes e efeitos podem diferir do PowerPoint', open: 'Abrir no PowerPoint' })
    expect(formatNotice('pdf')).toBeNull()
  })
  it('blocks the preview for the Office statuses, each with Abrir no aplicativo', () => {
    for (const status of ['legacy_format', 'active_content', 'password_required', 'protected_document', 'invalid_document', 'archive_limit'] as const) {
      expect(BLOCKED.has(status)).toBe(true)
      expect(STATUS[status].actions).toContain('openExternal')
    }
    expect(BLOCKED.has('ready')).toBe(false)
  })
  it('reads a stored format defensively and words preview failures per format', () => {
    expect(nodeFormat('docx')).toBe('docx'); expect(nodeFormat('pptx')).toBe('pptx'); expect(nodeFormat('x')).toBe('pdf')
    expect(previewProblem('invalid_document', 'docx').text).toContain('documento do Word')
    expect(previewProblem('password_required', 'pptx').text).toContain('Este arquivo')
    expect(previewProblem('limit_exceeded', 'docx').action).toBe('openExternal')
  })
})

describe('file card proposals (F4)', () => {
  const base = 'aa'.repeat(32), other = 'bb'.repeat(32)
  const proposal = (over: Partial<ProposalView> = {}): ProposalView => ({ id: 'p1', author: 'Codex', summary: 'Troca o prazo', baseHash: base, hash: 'cc'.repeat(32), ...over })
  const revision = (hash: string) => ({ hash, bytes: 10, verified: true })
  it('names the author and warns when the original changed after the base', () => {
    expect(proposalTitle(proposal())).toBe('Proposta de Codex')
    expect(proposalOutdated(proposal(), revision(base))).toBe(false)
    expect(proposalOutdated(proposal(), revision(other))).toBe(true)
    expect(proposalOutdated(proposal(), null)).toBe(false)
    // Main's word wins over the card's comparison.
    expect(proposalOutdated(proposal({ outdated: true }), revision(base))).toBe(true)
    expect(proposalOutdated(proposal({ outdated: false }), revision(other))).toBe(false)
  })
  it('shows a proposal through its own preview, and the original once it leaves', () => {
    expect(previewKey(base, 'docx', 'p1')).not.toBe(previewKey(base, 'docx'))
    expect(previewKey(base, 'docx', 'p1')).not.toBe(previewKey(base, 'docx', 'p2'))
    expect(previewKey(null, 'docx', 'p1')).toBeNull()
    expect(shownProposal('p1', [proposal()])).toBe('p1')
    expect(shownProposal('p1', [])).toBeNull()
    expect(shownProposal(null, [proposal()])).toBeNull()
  })
  it('maps main\'s proposal and words the contract\'s action errors', () => {
    const id = '00000000-0000-4000-8000-000000000003'
    expect(proposalView({ id, hash: 'cc'.repeat(32), base, bytes: 3, format: 'docx', summary: 's', author: { id, name: 'Codex' }, stale: true }))
      .toEqual({ id, author: 'Codex', summary: 's', baseHash: base, hash: 'cc'.repeat(32), outdated: true })
    expect(proposalError('file_destination_exists')).toMatch(/já existe/)
    expect(proposalError('outra coisa')).toBe('outra coisa')
  })
  it('says what each action did, and a failure with main\'s message', () => {
    expect(proposalOutcome('save', { ok: true, name: 'Contrato (revisado).docx' })).toEqual({ text: 'Salvo como Contrato (revisado).docx, ao lado do original.', tone: 'ok' })
    expect(proposalOutcome('save', { ok: true }).tone).toBe('ok')
    expect(proposalOutcome('open', { ok: true }).text).toContain('só leitura')
    expect(proposalOutcome('discard', { ok: true }).text).toBe('Proposta descartada.')
    expect(proposalOutcome('save', { ok: false, message: 'file_target_exists' })).toEqual({ text: 'Não foi possível salvar a cópia: file_target_exists', tone: 'error' })
    expect(proposalOutcome('discard', { ok: false, message: 'x' }).text).toMatch(/^Não foi possível descartar/)
  })
})

describe('FileProposals (F4)', () => {
  const props = (over: Partial<Parameters<typeof FileProposals>[0]> = {}) => ({ proposals: [], revision: null, shown: null, onShow() {}, act: async () => null, message: String, ...over })
  const render = (over: Partial<Parameters<typeof FileProposals>[0]> = {}) => renderToStaticMarkup(createElement(FileProposals, props(over)))
  const one: ProposalView = { id: 'p1', author: 'Codex', summary: 'Troca o prazo da cláusula 3', baseHash: 'aa'.repeat(32), hash: 'cc'.repeat(32) }
  it('shows nothing without proposals', () => {
    expect(render()).toBe('')
  })
  it('names the band, offers Original and the proposal as a pressed toggle, and the three actions', () => {
    const html = render({ proposals: [one], revision: { hash: 'aa'.repeat(32), bytes: 1, verified: true } })
    expect(html).toContain('aria-label="Propostas de edição"')
    expect(html).toContain('aria-label="Mostrar na prévia"')
    expect(html).toMatch(/aria-pressed="true"[^>]*>Original</)
    expect(html).toMatch(/aria-pressed="false"[^>]*>Proposta de Codex</)
    expect(html).toContain('Troca o prazo da cláusula 3')
    for (const label of ['Salvar como cópia…', 'Abrir proposta no aplicativo', 'Descartar']) expect(html).toContain(`>${label}</button>`)
    expect(html).not.toContain('Confirmar descarte')
    expect(html).not.toContain('Baseada numa versão anterior')
    expect(html).toContain('role="status"')
  })
  it('warns on an old base and lists two proposals apart', () => {
    const html = render({ proposals: [one, { ...one, id: 'p2', author: 'Claude', summary: '' }], revision: { hash: 'bb'.repeat(32), bytes: 1, verified: true }, shown: 'p2' })
    expect(html.match(/Baseada numa versão anterior/g)).toHaveLength(2)
    expect(html).toMatch(/aria-pressed="true"[^>]*>Proposta de Claude</)
    expect(html.match(/>Descartar</g)).toHaveLength(2)
  })
})
