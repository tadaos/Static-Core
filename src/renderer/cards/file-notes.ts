// F5 · Observações and Pedir ao agente on the File card (plano-arquivos, Desenho 6 and 7; contrato 6.6, F5): what the
// card says about a note, where a note or a request points, and the request's state. Pure, tested without a card.
import { FILE_ANCHOR_QUOTE, type FileAgentRequestState, type FileAnchor, type FileComment, type FileFormat, type FileSelectionInput } from '../../../packages/protocol/file'
import type { Tone } from './file-state'

// Who wrote it: the person is "Você"; an agent by its card's name (data, shown as text).
export const commentAuthor = (comment: Pick<FileComment, 'author'>) => comment.author.kind === 'person' ? 'Você' : comment.author.name || 'Agente'
export const commentDate = (createdAt: number, locale = 'pt-BR') =>
  new Date(createdAt).toLocaleString(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

// The place an anchor names, in words: a DOCX cell by its table, row and cell.
export function anchorLabel(anchor: Pick<FileAnchor, 'unit' | 'number' | 'path'>): string {
  const cell = anchor.path?.match(/^table:(\d+)\/row:(\d+)\/cell:(\d+)$/)
  if (cell) return `Tabela ${cell[1]}, linha ${cell[2]}, célula ${cell[3]}`
  const paragraph = anchor.path?.match(/^p:(\d+)$/), slide = anchor.path?.match(/^slide:(\d+)$/)
  if (paragraph) return `Parágrafo ${paragraph[1]}`
  if (slide) return `Slide ${slide[1]}`
  const word = { page: 'Página', line: 'Linha', paragraph: 'Parágrafo', cell: 'Célula', slide: 'Slide' }[anchor.unit]
  return `${word} ${anchor.number}`
}

// Where the preview goes for an anchor: the unit the preview numbers (a DOCX paragraph by p:N, which the preview counts
// apart from table cells; a slide by slide:N), or a search of the quote for a DOCX cell, which the preview has no
// number for. Null when there is nothing to go to.
export type AnchorTarget = { page: number } | { search: string } | null
export function anchorTarget(anchor: FileAnchor, format: FileFormat): AnchorTarget {
  if (format === 'docx') {
    const paragraph = anchor.path?.match(/^p:(\d+)$/)
    if (paragraph) return { page: Number(paragraph[1]) }
    return anchor.quote.trim() ? { search: anchor.quote.slice(0, 512) } : null
  }
  const slide = anchor.path?.match(/^slide:(\d+)$/)
  return { page: slide ? Number(slide[1]) : anchor.number }
}

// The unit the preview of a format reports (selection and position) as the contract's anchor input.
const UNIT: Record<FileFormat, FileAnchor['unit']> = { pdf: 'page', txt: 'line', docx: 'paragraph', pptx: 'slide' }
// What a note or a request is attached to: the selection when the preview has one (its first unit; main finds the
// exact, single occurrence there), else the unit on screen with an empty quote. Only the original's revision: a
// proposal in the preview has its own and stays out of this flow (null).
export type Selected = { text: string; page: number | null }
export function selectionAnchor(format: FileFormat, revision: string | null, selected: Selected | null, position: number | null, unitOnly = false): FileSelectionInput | null {
  if (!revision) return null
  // A selection the preview could not place in a unit (a DOCX table) goes as the unit on screen, without its quote.
  const quote = unitOnly || !selected?.page ? '' : selected.text.trim().slice(0, FILE_ANCHOR_QUOTE)
  const number = quote ? selected!.page : position
  if (!number || number < 1) return null
  const unit = UNIT[format]
  const path = format === 'docx' ? `p:${number}` : format === 'pptx' ? `slide:${number}` : undefined
  return { revision, anchor: { unit, number, quote, ...(path ? { path } : {}) } }
}
// The line the person reads before saving or sending: the quote, or the unit alone.
export function selectionLine(selection: FileSelectionInput | null): string {
  if (!selection) return 'Sem ponto do arquivo: o pedido vai sem trecho.'
  const place = anchorLabel({ ...selection.anchor })
  return selection.anchor.quote ? `${place}: “${selection.anchor.quote}”` : `${place} (sem trecho)`
}

// Ordered as the contract lists them (date, then id); a snapshot older than the newest change event is dropped.
export const sortComments = (comments: readonly FileComment[]) => [...comments].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
export const freshSnapshot = (seq: number, newestEvent: number) => seq >= newestEvent

// The action errors of F5 in words; anything else as main sent it.
const ERRORS: Record<string, string> = {
  file_invalid_anchor: 'o trecho selecionado não foi encontrado uma única vez nesse ponto do arquivo',
  file_stale_revision: 'o arquivo mudou desde esta prévia. Atualize e tente de novo',
  file_request_changed: 'a mensagem mudou. Confira a nova versão antes de enviar',
  file_not_connected: 'o agente não está mais ligado a este card',
  file_agent_changed: 'o agente foi reiniciado. Escolha de novo',
  file_limit_exceeded: 'o card chegou ao limite de observações',
  file_not_ready: 'o arquivo ainda não está pronto'
}
export const notesError = (message: string) => ERRORS[message.trim()] ?? message
export const anchorRefused = (message: string) => message.trim() === 'file_invalid_anchor'

// The request's band: what happened to it, with a warning when the agent answered and left nothing on the card.
export function requestLine(state: Pick<FileAgentRequestState, 'status' | 'reason' | 'observation' | 'proposal'>, agent: string): { text: string; tone: Tone; done: boolean } {
  const reason = state.reason ? `: ${state.reason}` : '.'
  switch (state.status) {
    case 'queued': return { text: `Pedido na fila de ${agent}.`, tone: 'progress', done: false }
    case 'working': return { text: `Enviado a ${agent}; aguardando a resposta.`, tone: 'progress', done: false }
    case 'replied': {
      const left = [state.observation && 'uma observação', state.proposal && 'uma proposta'].filter(Boolean).join(' e ')
      return left ? { text: `${agent} respondeu e deixou ${left} no card.`, tone: 'ok', done: true }
        : { text: `${agent} respondeu, mas não deixou observação nem proposta no card. Veja a resposta no terminal dele.`, tone: 'warn', done: true }
    }
    case 'failed': return { text: `O pedido não chegou a ${agent}${reason}`, tone: 'error', done: true }
    case 'uncertain': return { text: `Não foi possível confirmar a entrega a ${agent}${reason} Confira o terminal dele.`, tone: 'warn', done: true }
    case 'cancelled': return { text: `Pedido a ${agent} cancelado${reason}`, tone: 'warn', done: true }
  }
}

// Operations that answer `processing` are repeated after retry_after_ms with the same arguments (and UUIDs).
export async function untilReady<R>(run: () => Promise<R>, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), tries = 40): Promise<Exclude<R, { status: 'processing' }>> {
  for (let attempt = 0; ; attempt++) {
    const result = await run()
    if (!(result && typeof result === 'object' && (result as { status?: unknown }).status === 'processing')) return result as Exclude<R, { status: 'processing' }>
    if (attempt >= tries) throw new Error('file_not_ready')
    await wait(Math.max(100, (result as unknown as { retry_after_ms: number }).retry_after_ms))
  }
}
