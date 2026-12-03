import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { FileAgentTarget, FileComment } from '../../../packages/protocol/file'
import { anchorLabel, anchorRefused, anchorTarget, commentAuthor, freshSnapshot, notesError, requestLine, selectionAnchor, selectionLine, sortComments, untilReady } from './file-notes'
import { FileComments } from './FileComments'
import { FileAsk } from './FileAsk'

const hash = 'ab'.repeat(32)
const comment = (over: Partial<FileComment> = {}): FileComment => ({
  id: '00000000-0000-4000-8000-000000000001', author: { kind: 'agent', id: '00000000-0000-4000-8000-000000000009', name: 'Codex' },
  revision: hash, anchor: { unit: 'page', number: 2, offset: 4, quote: 'cláusula 3' }, text: 'Prazo curto', createdAt: Date.UTC(2026, 11, 2, 15), stale: false, ...over
})

describe('file notes (F5)', () => {
  it('names the author and the place of an anchor', () => {
    expect(commentAuthor(comment())).toBe('Codex')
    expect(commentAuthor(comment({ author: { kind: 'person' } }))).toBe('Você')
    expect(anchorLabel({ unit: 'cell', number: 7, path: 'table:1/row:2/cell:3' })).toBe('Tabela 1, linha 2, célula 3')
    expect(anchorLabel({ unit: 'paragraph', number: 9, path: 'p:4' })).toBe('Parágrafo 4')
    expect(anchorLabel({ unit: 'slide', number: 2, path: 'slide:2' })).toBe('Slide 2')
    expect(anchorLabel({ unit: 'line', number: 12 })).toBe('Linha 12')
  })
  it('goes to the unit the preview numbers, and searches a DOCX cell', () => {
    expect(anchorTarget(comment().anchor, 'pdf')).toEqual({ page: 2 })
    expect(anchorTarget({ unit: 'paragraph', number: 9, offset: 0, quote: 'x', path: 'p:4' }, 'docx')).toEqual({ page: 4 })
    expect(anchorTarget({ unit: 'cell', number: 9, offset: 0, quote: 'valor', path: 'table:1/row:1/cell:1' }, 'docx')).toEqual({ search: 'valor' })
    expect(anchorTarget({ unit: 'cell', number: 9, offset: 0, quote: '', path: 'table:1/row:1/cell:1' }, 'docx')).toBeNull()
    expect(anchorTarget({ unit: 'slide', number: 3, offset: 0, quote: '', path: 'slide:3' }, 'pptx')).toEqual({ page: 3 })
  })
  it('anchors to the selection, else the unit on screen, only on the original', () => {
    expect(selectionAnchor('pdf', hash, { text: '  alvo  ', page: 2 }, 1)).toEqual({ revision: hash, anchor: { unit: 'page', number: 2, quote: 'alvo' } })
    expect(selectionAnchor('pdf', hash, null, 5)).toEqual({ revision: hash, anchor: { unit: 'page', number: 5, quote: '' } })
    expect(selectionAnchor('docx', hash, { text: 'trecho', page: 4 }, 1)).toEqual({ revision: hash, anchor: { unit: 'paragraph', number: 4, quote: 'trecho', path: 'p:4' } })
    expect(selectionAnchor('pptx', hash, null, 2)?.anchor).toEqual({ unit: 'slide', number: 2, quote: '', path: 'slide:2' })
    expect(selectionAnchor('txt', hash, { text: 'x', page: 3 }, 1, true)?.anchor).toEqual({ unit: 'line', number: 1, quote: '' })
    expect(selectionAnchor('txt', hash, { text: 'a'.repeat(600), page: 3 }, 1)?.anchor.quote).toHaveLength(512)
    // A selection the preview could not place (a DOCX table) falls back to the unit on screen without the quote.
    expect(selectionAnchor('docx', hash, { text: 'célula', page: null }, 6)?.anchor).toEqual({ unit: 'paragraph', number: 6, quote: '', path: 'p:6' })
    expect(selectionAnchor('pdf', null, { text: 'x', page: 1 }, 1)).toBeNull()
    expect(selectionAnchor('pdf', hash, null, null)).toBeNull()
    expect(selectionLine(selectionAnchor('pdf', hash, { text: 'alvo', page: 2 }, 1))).toBe('Página 2: “alvo”')
    expect(selectionLine(selectionAnchor('pdf', hash, null, 2))).toBe('Página 2 (sem trecho)')
  })
  it('orders by date then id and drops a reply older than the newest event', () => {
    const a = comment({ id: 'b', createdAt: 2 }), b = comment({ id: 'a', createdAt: 2 }), c = comment({ id: 'c', createdAt: 1 })
    expect(sortComments([a, b, c]).map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(freshSnapshot(3, 3)).toBe(true)
    expect(freshSnapshot(2, 3)).toBe(false)
  })
  it('says each request state, warning when the agent left nothing', () => {
    const base = { reason: null, observation: false, proposal: false }
    expect(requestLine({ ...base, status: 'queued' }, 'Codex')).toMatchObject({ tone: 'progress', done: false })
    expect(requestLine({ ...base, status: 'working' }, 'Codex').text).toBe('Enviado a Codex; aguardando a resposta.')
    expect(requestLine({ ...base, status: 'replied' }, 'Codex')).toMatchObject({ tone: 'warn', done: true })
    expect(requestLine({ ...base, status: 'replied' }, 'Codex').text).toContain('não deixou observação nem proposta')
    expect(requestLine({ ...base, status: 'replied', observation: true, proposal: true }, 'Codex').text).toBe('Codex respondeu e deixou uma observação e uma proposta no card.')
    expect(requestLine({ ...base, status: 'failed', reason: 'fila cheia' }, 'Codex')).toMatchObject({ tone: 'error', text: 'O pedido não chegou a Codex: fila cheia' })
    expect(requestLine({ ...base, status: 'cancelled' }, 'Codex').done).toBe(true)
    expect(requestLine({ ...base, status: 'uncertain' }, 'Codex').tone).toBe('warn')
  })
  it('words the contract errors and repeats processing with the same call', async () => {
    expect(notesError('file_invalid_anchor')).toMatch(/não foi encontrado/)
    expect(notesError('outro')).toBe('outro')
    expect(anchorRefused('file_invalid_anchor')).toBe(true)
    let calls = 0
    const result = await untilReady(async () => ++calls < 3 ? { status: 'processing' as const, revision: null, retry_after_ms: 1 } : { status: 'ready' as const, body: 'b', hash }, async () => {})
    expect(result).toEqual({ status: 'ready', body: 'b', hash })
    expect(calls).toBe(3)
  })
})

describe('FileComments (F5)', () => {
  const noop = async () => {}
  const render = (over: Partial<Parameters<typeof FileComments>[0]> = {}) => renderToStaticMarkup(createElement(FileComments, {
    comments: [], target: selectionAnchor('pdf', hash, { text: 'alvo', page: 2 }, 1), unitOnly: null, blockedReason: null,
    create: noop, remove: noop, open() {}, close() {}, message: String, ...over
  }))
  it('shows the count, the quote before saving and an empty list', () => {
    const html = render()
    expect(html).toContain('aria-label="Observações"')
    expect(html).toContain('Observações (0)')
    expect(html).toContain('Página 2: “alvo”')
    expect(html).toContain('Nenhuma observação ainda.')
  })
  it('lists author, place, quote and text as plain text, and marks an older revision', () => {
    const html = render({ comments: [comment({ text: '<b>x</b> https://exemplo.com', stale: true })] })
    expect(html).toContain('<strong>Codex</strong>')
    expect(html).toContain('Página 2')
    expect(html).toContain('<q>cláusula 3</q>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt; https://exemplo.com')
    expect(html).not.toContain('<a ')
    expect(html).toContain('de versão anterior')
    expect(html).toContain('aria-label="Excluir observação de Codex"')
  })
  it('says why it cannot anchor and disables the field', () => {
    const html = render({ target: null, blockedReason: 'Volte ao Original para anotar: a proposta tem revisão própria.' })
    expect(html).toContain('Volte ao Original')
    expect(html).toMatch(/<textarea[^>]*disabled/)
  })
})

describe('FileAsk (F5)', () => {
  it('looks for the linked agents first', () => {
    const html = renderToStaticMarkup(createElement(FileAsk, { targets: () => new Promise<FileAgentTarget[]>(() => {}), selection: null, unitOnly: null,
      preview: async () => ({ body: '', hash }), send: async () => { throw new Error('x') }, onSent() {}, close() {}, message: String }))
    expect(html).toContain('aria-label="Pedir ao agente"')
    expect(html).toContain('Procurando agentes ligados')
  })
})
