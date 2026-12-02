// What the File card says about its state (contrato 6.6, Estado): a short word for the header, the sentence with the
// human action for the hint, and which buttons that action is. Pure, so tested without a card.
import type { FileState, FileStatus, FileViewEvent } from '../../../packages/protocol/file'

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
  legacy_format: { word: 'formato antigo', tone: 'warn', hint: 'Formato antigo do Office (.doc ou .ppt): a prévia e os agentes não o leem. Abra no aplicativo; para ver aqui, salve como .docx ou .pptx e use Localizar….', actions: ['openExternal', 'locate'] },
  active_content: { word: 'com macros', tone: 'warn', hint: 'Arquivo com macros: a prévia e os agentes não o abrem. Abra no aplicativo.', actions: ['openExternal', 'refresh', 'locate'] },
  password_required: { word: 'com senha', tone: 'warn', hint: 'Arquivo protegido por senha: a prévia não abre. Abra no aplicativo para informar a senha.', actions: ['openExternal', 'refresh', 'locate'] },
  protected_document: { word: 'protegido', tone: 'warn', hint: 'Documento com proteção do Office (edição restrita ou permissões): a prévia não abre. Abra no aplicativo.', actions: ['openExternal', 'refresh', 'locate'] },
  invalid_document: { word: 'arquivo inválido', tone: 'error', hint: 'O conteúdo não corresponde a um documento Office válido para esta extensão.', actions: ['openExternal', 'refresh', 'locate'] },
  archive_limit: { word: 'grande demais', tone: 'error', hint: 'O conteúdo compactado passou dos limites da prévia.', actions: ['openExternal', 'locate'] },
  error: { word: 'erro', tone: 'error', hint: 'Falha ao ler ou guardar o arquivo.', actions: ['refresh', 'openExternal'] }
}
export const ACTION_LABEL: Record<FileAction, string> = { refresh: 'Atualizar', locate: 'Localizar…', openExternal: 'Abrir no aplicativo', showInFolder: 'Mostrar na pasta' }

// The viewer's own failures (the preview, not the file): what to say and what to offer.
export type PreviewError = Extract<FileViewEvent, { type: 'error' }>['code']
const FORMAT_NAME: Record<FileState['format'], string> = { pdf: 'PDF', txt: 'texto', docx: 'documento do Word', pptx: 'apresentação do PowerPoint' }
export function previewProblem(code: PreviewError, format: FileState['format']): { text: string; action: 'openExternal' | 'reload' } {
  if (code === 'password_required') return { text: `Este ${format === 'pdf' ? 'PDF' : 'arquivo'} está protegido por senha: a prévia não abre. Abra no aplicativo.`, action: 'openExternal' }
  if (code === 'invalid_document') return { text: `O arquivo não pôde ser lido como ${FORMAT_NAME[format]}: pode estar corrompido. Abra no aplicativo.`, action: 'openExternal' }
  if (code === 'limit_exceeded') return { text: 'O conteúdo compactado do arquivo passa dos limites da prévia. Abra no aplicativo.', action: 'openExternal' }
  return { text: 'A prévia parou de responder.', action: 'reload' }
}
// The fixed notice of a format whose preview is not the application's (F3): DOCX is an approximate layout, PPTX
// only the text; PPTX's notice carries the primary Abrir no PowerPoint.
export function formatNotice(format: FileState['format']): { text: string; open?: string } | null {
  if (format === 'docx') return { text: 'Visualização aproximada: a paginação pode diferir do Word' }
  if (format === 'pptx') return { text: 'Somente texto e notas dos slides', open: 'Abrir no PowerPoint' }
  return null
}
// The statuses where main kept no preview of the file (Office checks, F3): the card shows the hint and its actions.
export const BLOCKED: ReadonlySet<FileStatus> = new Set(['legacy_format', 'active_content', 'password_required', 'protected_document', 'invalid_document', 'archive_limit'])
// A stored node's format, read defensively (an older layout or a damaged one falls back to PDF).
export const nodeFormat = (value: unknown): FileState['format'] => value === 'txt' || value === 'docx' || value === 'pptx' ? value : 'pdf'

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
export const previewKey = (hash: string | null, format: FileState['format']) => hash ? `${format}:${hash}` : null
// The next hit from `current` when going through the list with Enter (Shift+Enter goes back), wrapping around.
export const stepMatch = (current: number, count: number, direction: 1 | -1) => count ? (current < 0 ? (direction > 0 ? 0 : count - 1) : (current + direction + count) % count) : -1
// What a unit is called in the bar: a PDF has pages, a TXT lines, a DOCX paragraphs (p:N of the CLI), a PPTX slides;
// with the gender the previous/next buttons need.
const UNITS: Record<FileState['format'], { one: string; many: string; previous: string; next: string }> = {
  pdf: { one: 'Página', many: 'páginas', previous: 'Página anterior', next: 'Próxima página' },
  txt: { one: 'Linha', many: 'linhas', previous: 'Linha anterior', next: 'Próxima linha' },
  docx: { one: 'Parágrafo', many: 'parágrafos', previous: 'Parágrafo anterior', next: 'Próximo parágrafo' },
  pptx: { one: 'Slide', many: 'slides', previous: 'Slide anterior', next: 'Próximo slide' }
}
export const unitName = (format: FileState['format'], plural = false) => plural ? UNITS[format].many : UNITS[format].one
export const unitStep = (format: FileState['format'], direction: 1 | -1) => direction > 0 ? UNITS[format].next : UNITS[format].previous
