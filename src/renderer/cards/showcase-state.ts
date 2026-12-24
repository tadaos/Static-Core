import type { ShowcaseFeedbackResult, ShowcaseItem, ShowcaseKind, ShowcaseTargets } from '../../../packages/protocol/showcase'

// What a Vitrine card says and picks (contrato 6.11), apart from its component.
export const KIND: Record<ShowcaseKind, { glyph: string; name: string }> = {
  html: { glyph: '◧', name: 'Página HTML' }, image: { glyph: '▣', name: 'Imagem' }, media: { glyph: '▶', name: 'Vídeo ou áudio' },
  markdown: { glyph: '≡', name: 'Markdown' }, text: { glyph: '¶', name: 'Texto' }
}
// An item shown as a page, in a <webview>; the others come as text.
export const isPage = (kind: ShowcaseKind) => kind === 'html' || kind === 'image' || kind === 'media'

// The item on screen once the list changes: the same one while it is there, else the last one shown, else the first.
export function keptItem(items: ShowcaseItem[], current: string | null, shown: string | null): string | null {
  return [current, shown].find(id => id !== null && items.some(item => item.id === id)) ?? items[0]?.id ?? null
}
// The neighbour of an item, or null at an end.
export function neighborItem(items: ShowcaseItem[], current: string | null, step: -1 | 1): string | null {
  const at = items.findIndex(item => item.id === current)
  return at < 0 ? null : items[at + step]?.id ?? null
}
// Who gets the answer: the person's pick while it is linked, else main's; null: nobody, or they must pick.
export function answerTarget(all: ShowcaseTargets, picked: string | null) {
  const id = all.targets.some(target => target.nodeId === picked) ? picked : all.preferred
  return all.targets.find(target => target.nodeId === id) ?? null
}
// Only what main takes in a comment: no control characters but line breaks and tabs.
export const cleanComment = (text: string) => text.replace(/[^\P{Cc}\n\r\t]/gu, '').trim()

const ERRORS: Record<string, string> = {
  showcase_not_found: 'Este item não está mais na vitrine.',
  showcase_file_missing: 'O arquivo não está mais no lugar em que o agente o deixou.',
  showcase_file_too_large: 'O arquivo ficou grande demais para a vitrine.',
  showcase_not_text: 'O arquivo não é mais um texto que a vitrine mostra.',
  showcase_no_agent: 'Nenhum agente ligado a esta vitrine recebe a resposta. Confira a conexão e envie de novo.',
  showcase_target_required: 'Escolha qual agente recebe a resposta.'
}
export const errorCode = (error: unknown) => /\bshowcase_[a-z_]+/.exec(String(error))?.[0] ?? null
export const errorText = (error: unknown, otherwise: string) => ERRORS[errorCode(error) ?? ''] ?? otherwise

const REASONS: Record<string, string> = {
  engine_unavailable: 'o motor de agentes não está rodando', engine_agent_missing: 'a conversa do agente não está mais disponível',
  edge_revoked: 'a conexão com o agente foi removida', engine_refused: 'o agente recusou a mensagem'
}
// What became of an answer. The choice is saved even when its message did not get there.
export function answerLine({ status, reason }: ShowcaseFeedbackResult, choose: boolean, item: string, agent: string): { tone: 'ok' | 'warn' | 'error'; text: string } {
  const what = `${choose ? 'Escolha' : 'Comentário'} de “${item}”`
  if (status === 'delivered') return { tone: 'ok', text: `${what}: entregue a ${agent}.` }
  if (status === 'uncertain') return { tone: 'warn', text: `${what}: não deu para confirmar se ${agent} recebeu. Veja a conversa antes de enviar de novo.` }
  return { tone: 'error', text: `${what}: não chegou a ${agent}${reason && REASONS[reason] ? ` (${REASONS[reason]})` : ''}.${choose ? ' A escolha ficou marcada aqui.' : ''} Envie de novo.` }
}
