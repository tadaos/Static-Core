// What the File card says about its state (contrato 6.6, Estado): a short word for the header, the sentence with the
// human action for the hint, and which buttons that action is. Pure, so tested without a card.
import type { FileProposal, FileState, FileStatus, FileViewEvent } from '../../../packages/protocol/file'
import { swapSeparators } from '../../file-viewer/xlsx-cells'

export type FileAction = 'refresh' | 'locate' | 'openExternal' | 'showInFolder'
export type Tone = 'ok' | 'progress' | 'warn' | 'error'
type Row = { word: string; tone: Tone; hint: string | null; actions: FileAction[] }
export const STATUS: Record<FileStatus, Row> = {
  capturing: { word: 'capturando', tone: 'progress', hint: 'Capturando o último salvamento. Aguarde.', actions: [] },
  ready: { word: 'atualizado', tone: 'ok', hint: null, actions: [] },
  unverified: { word: 'não confirmado', tone: 'warn', hint: 'Não foi possível confirmar a captura: a prévia pode estar incompleta.', actions: ['refresh', 'openExternal'] },
  changed: { word: 'alterado', tone: 'warn', hint: 'O arquivo mudou desde esta prévia.', actions: ['refresh'] },
  missing: { word: 'não encontrado', tone: 'error', hint: 'Arquivo não encontrado: foi movido, renomeado ou excluído.', actions: ['locate'] },
  busy: { word: 'em uso', tone: 'warn', hint: 'O arquivo está em uso ou mudou durante a captura. Salve ou feche no aplicativo e clique Atualizar.', actions: ['refresh'] },
  denied: { word: 'recusado', tone: 'error', hint: 'Caminho recusado ou acesso negado. Localize uma cópia local acessível.', actions: ['locate'] },
  too_large: { word: 'grande demais', tone: 'error', hint: 'O arquivo passa de 50 MiB. Localize um arquivo menor.', actions: ['locate'] },
  legacy_format: { word: 'formato antigo', tone: 'warn', hint: 'Formato antigo do Office. Abra no aplicativo; para ver aqui, salve como .docx, .pptx ou .xlsx e use Localizar….', actions: ['openExternal', 'locate'] },
  active_content: { word: 'conteúdo ativo', tone: 'warn', hint: 'O formato permite macros ou contém conteúdo ativo. Abra no aplicativo.', actions: ['openExternal', 'refresh', 'locate'] },
  password_required: { word: 'com senha', tone: 'warn', hint: 'Arquivo protegido por senha: a prévia não abre. Abra no aplicativo para informar a senha.', actions: ['openExternal', 'refresh', 'locate'] },
  protected_document: { word: 'protegido', tone: 'warn', hint: 'Documento com proteção do Office (edição restrita ou permissões): a prévia não abre. Abra no aplicativo.', actions: ['openExternal', 'refresh', 'locate'] },
  invalid_document: { word: 'arquivo inválido', tone: 'error', hint: 'O conteúdo não corresponde a um documento Office válido para esta extensão.', actions: ['openExternal', 'refresh', 'locate'] },
  archive_limit: { word: 'grande demais', tone: 'error', hint: 'O conteúdo compactado passou dos limites da prévia.', actions: ['openExternal', 'locate'] },
  error: { word: 'erro', tone: 'error', hint: 'Falha ao ler ou guardar o arquivo.', actions: ['refresh', 'openExternal'] }
}
export const ACTION_LABEL: Record<FileAction, string> = { refresh: 'Atualizar', locate: 'Localizar…', openExternal: 'Abrir no aplicativo', showInFolder: 'Mostrar na pasta' }

// F6: a spreadsheet's blocked states say what Excel calls them, and the action opens it in Excel.
const XLSX_HINTS: Partial<Record<FileStatus, string>> = {
  legacy_format: 'Planilha no formato antigo do Excel (.xls): a prévia e os agentes não a leem. Abra no Excel; para ver aqui, salve como .xlsx e use Localizar….',
  active_content: 'Planilha com macros (.xlsm) ou outro conteúdo ativo: a prévia e os agentes não a abrem. Abra no Excel.',
  password_required: 'Planilha protegida por senha: a prévia não abre. Abra no Excel para informar a senha.',
  protected_document: 'Planilha com proteção do Excel (pasta de trabalho ou permissões): a prévia não abre. Abra no Excel.',
  invalid_document: 'O conteúdo não corresponde a uma planilha do Excel válida (.xlsx).',
  archive_limit: 'A planilha passa dos limites da prévia (tamanho ou número de células): a prévia e os agentes não a abrem. Abra no Excel.'
}
export function statusRow(status: FileStatus, format: FileState['format']): Row {
  const row = STATUS[status], hint = format === 'xlsx' ? XLSX_HINTS[status] : undefined
  return hint ? { ...row, hint } : row
}
export const actionLabel = (action: FileAction, format: FileState['format']) => action === 'openExternal' && format === 'xlsx' ? 'Abrir no Excel' : ACTION_LABEL[action]

// The viewer's own failures (the preview, not the file): what to say and what to offer.
export type PreviewError = Extract<FileViewEvent, { type: 'error' }>['code']
const FORMAT_NAME: Record<FileState['format'], string> = { pdf: 'PDF', txt: 'texto', docx: 'documento do Word', pptx: 'apresentação do PowerPoint', xlsx: 'planilha do Excel' }
export function previewProblem(code: PreviewError, format: FileState['format']): { text: string; action: 'openExternal' | 'reload' } {
  if (code === 'password_required') return { text: `Este ${format === 'pdf' ? 'PDF' : 'arquivo'} está protegido por senha: a prévia não abre. Abra no aplicativo.`, action: 'openExternal' }
  if (code === 'invalid_document') return { text: `O arquivo não pôde ser lido como ${FORMAT_NAME[format]}: pode estar corrompido. Abra no aplicativo.`, action: 'openExternal' }
  if (code === 'limit_exceeded') return { text: 'O conteúdo compactado do arquivo passa dos limites da prévia. Abra no aplicativo.', action: 'openExternal' }
  return { text: 'A prévia parou de responder.', action: 'reload' }
}
// The fixed notice of a format whose preview is not the application's (F3): DOCX and PPTX are an
// approximate drawing; PPTX's notice carries the primary Abrir no PowerPoint.
export function formatNotice(format: FileState['format']): { text: string; open?: string } | null {
  if (format === 'docx') return { text: 'Visualização aproximada: a paginação pode diferir do Word' }
  if (format === 'pptx') return { text: 'Visualização aproximada dos slides: fontes e efeitos podem diferir do PowerPoint', open: 'Abrir no PowerPoint' }
  // F6: the grid shows the values the file saved; fonts, borders, drawn charts and recalculation are Excel's.
  if (format === 'xlsx') return { text: 'Grade só leitura com os valores salvos no arquivo: sem fontes nem bordas, gráficos como texto, e nenhuma fórmula é recalculada', open: 'Abrir no Excel' }
  return null
}
// The statuses where main kept no preview of the file (Office checks, F3): the card shows the hint and its actions.
export const BLOCKED: ReadonlySet<FileStatus> = new Set(['legacy_format', 'active_content', 'password_required', 'protected_document', 'invalid_document', 'archive_limit'])
// A stored node's format, read defensively (an older layout or a damaged one falls back to PDF).
export const nodeFormat = (value: unknown): FileState['format'] => value === 'txt' || value === 'docx' || value === 'pptx' || value === 'xlsx' ? value : 'pdf'

// Main's state events are ordered by seq per card; an older or repeated one is ignored.
export const newerState = (event: FileState, known: FileState | null) => !known || event.seq > known.seq

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0).replace('.', ',')} KB`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`
}
// The revision as the footer shows it: the hash's first 8 characters and the size.
export const revisionLabel = (revision: FileState['revision']) => revision ? `rev. ${revision.hash.slice(0, 8)} · ${formatBytes(revision.bytes)}` : 'sem prévia'
export const zoomLabel = (scale: number) => `${Math.round(scale * 100)}%`
// What the preview's reservation depends on: a new hash or a new format (Localizar can change the format with the same
// bytes, and main revokes the old view then) takes a new one. Null while there is no revision.
// A proposal (F4) is another source of the same preview: showing it, or going back to the original, takes a new one.
export const previewKey = (hash: string | null, format: FileState['format'], proposal: string | null = null) => hash ? `${format}:${hash}${proposal ? `:proposal:${proposal}` : ''}` : null
// The next hit from `current` when going through the list with Enter (Shift+Enter goes back), wrapping around.
export const stepMatch = (current: number, count: number, direction: 1 | -1) => count ? (current < 0 ? (direction > 0 ? 0 : count - 1) : (current + direction + count) % count) : -1
// What a unit is called in the bar: a PDF has pages, a TXT lines, a DOCX paragraphs (p:N of the CLI), a PPTX slides;
// with the gender the previous/next buttons need.
const UNITS: Record<FileState['format'], { one: string; many: string; previous: string; next: string }> = {
  pdf: { one: 'Página', many: 'páginas', previous: 'Página anterior', next: 'Próxima página' },
  txt: { one: 'Linha', many: 'linhas', previous: 'Linha anterior', next: 'Próxima linha' },
  docx: { one: 'Parágrafo', many: 'parágrafos', previous: 'Parágrafo anterior', next: 'Próximo parágrafo' },
  pptx: { one: 'Slide', many: 'slides', previous: 'Slide anterior', next: 'Próximo slide' },
  xlsx: { one: 'Aba', many: 'abas', previous: 'Aba anterior', next: 'Próxima aba' }
}
export const unitName = (format: FileState['format'], plural = false) => plural ? UNITS[format].many : UNITS[format].one
export const unitStep = (format: FileState['format'], direction: 1 | -1) => direction > 0 ? UNITS[format].next : UNITS[format].previous

// F4 · proposal of an edit (plano-arquivos, Desenho 5): an agent edited a working copy and proposed it; the card shows
// who, the summary and whether the original changed after the copy's base, lets the person see it in the preview and
// save it as a copy, open it in the application or discard it. The original is never written. This is the card's view
// of one; main's own type (contrato 6.6, F4) maps onto it.
export type ProposalView = {
  id: string
  author: string
  summary: string
  // The original's revision the working copy was made from, and the proposal's own (what the preview shows).
  baseHash: string
  hash: string
  // Main's word on it when it gives one; else the card compares the base with the current revision.
  outdated?: boolean
  // F6: an XLSX proposal's changed cells, as main compared them with the base.
  changes?: CellChange[]
  changesTotal?: number
}
// Main's proposal (contrato 6.6, F4) as the card shows it.
export const proposalView = (proposal: FileProposal): ProposalView => ({
  id: proposal.id, author: proposal.author.name, summary: proposal.summary, baseHash: proposal.base, hash: proposal.hash, outdated: proposal.stale,
  ...(proposal.xlsxDiff ? { changes: proposal.xlsxDiff.changes.map(cellChange), changesTotal: Math.max(proposal.xlsxDiff.total, proposal.xlsxDiff.changes.length) } : {})
})

// F6 · a changed cell of an XLSX proposal in words: where, before and after (formula and saved value), and whether
// Excel recalculates it on opening (the proposal saved no value for it).
export type CellChange = { sheet: string; cell: string; before: string; after: string; recalculate: boolean }
type CellContent = NonNullable<FileProposal['xlsxDiff']>['changes'][number]['before']
export function cellContent(content: CellContent): string {
  if (!content) return '(vazia)'
  // A number as a plain pt-BR value (29969,5); main sends it without the cell's number format.
  const saved = content.savedValue
  const value = saved ? (saved.type === 'number' ? swapSeparators(saved.text) : saved.type === 'boolean' ? (/^(1|true)$/i.test(saved.text) ? 'VERDADEIRO' : 'FALSO') : saved.text) : null
  if (!content.formula) return value ?? '(vazia)'
  const formula = `=${content.formula.text}`
  return value === null ? `${formula} (sem valor salvo)` : `${formula} → ${value}`
}
export const cellChange = (change: NonNullable<FileProposal['xlsxDiff']>['changes'][number]): CellChange => ({
  sheet: change.sheet, cell: change.cell, before: cellContent(change.before), after: cellContent(change.after),
  recalculate: change.recalculateOnOpen || (!!change.after?.formula && !change.after.savedValue)
})
export const RECALCULATE_TEXT = 'valor recalculado ao abrir no Excel'
// The list's heading: how many cells changed, and how many the list shows when main cut it.
export function changesLine(shown: number, total: number): string {
  if (!total) return 'Nenhuma célula mudou'
  const cells = `${total} ${total === 1 ? 'célula alterada' : 'células alteradas'}`
  return shown < total ? `${cells} (mostrando ${shown})` : cells
}
// The action errors of the contract in words; anything else as main sent it.
const PROPOSAL_ERRORS: Record<string, string> = {
  file_destination_exists: 'já existe um arquivo com esse nome. Escolha outro nome',
  file_invalid_path: 'esse local foi recusado. Escolha uma pasta local, fora do original',
  file_format_mismatch: 'a extensão precisa ser a mesma do original',
  file_proposal_not_found: 'a proposta não existe mais',
  file_not_ready: 'a proposta ainda não está pronta',
  file_copy_failed: 'falha ao gravar a cópia',
  file_shell_failed: 'o aplicativo não abriu o arquivo'
}
export const proposalError = (message: string) => PROPOSAL_ERRORS[message.trim()] ?? message
export const proposalTitle =(proposal: Pick<ProposalView, 'author'>) => `Proposta de ${proposal.author}`
export const proposalOutdated = (proposal: ProposalView, current: FileState['revision']) =>
  proposal.outdated ?? (!!current && current.hash !== proposal.baseHash)
export const OUTDATED_TEXT = 'Baseada numa versão anterior: o original mudou depois que o agente começou. Confira antes de salvar.'
// What the preview shows: the original (null) or a proposal still pending; one that left (saved, discarded, replaced)
// falls back to the original.
export const shownProposal = (shown: string | null, proposals: readonly ProposalView[]) => shown && proposals.some(item => item.id === shown) ? shown : null

export type ProposalAction = 'save' | 'open' | 'discard'
export type ProposalResult = { ok: true; name?: string } | { ok: false; message: string }
const FAILED: Record<ProposalAction, string> = { save: 'Não foi possível salvar a cópia', open: 'Não foi possível abrir a proposta', discard: 'Não foi possível descartar a proposta' }
// The line after an action: success in a few words, a failure with main's own message (PDF without proposals, PPTX
// limited to text and the like come from main as they are).
export function proposalOutcome(action: ProposalAction, result: ProposalResult): { text: string; tone: Tone } {
  if (!result.ok) return { text: `${FAILED[action]}: ${result.message}`, tone: 'error' }
  if (action === 'save') return { text: result.name ? `Salvo como ${result.name}, ao lado do original.` : 'Cópia salva ao lado do original.', tone: 'ok' }
  if (action === 'open') return { text: 'Proposta aberta no aplicativo, numa cópia temporária só leitura.', tone: 'ok' }
  return { text: 'Proposta descartada.', tone: 'ok' }
}
