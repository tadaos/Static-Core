import { COMPONENT_MESSAGE_SEEN_LIMIT, type ComponentCardNodeSummary, type ComponentCardSummary, type ComponentMessageSeen, type ComponentMessagesStatus } from '../../../packages/protocol/components'

// A1 (acabamentos, decision 2): the card's indicators, each its own label (tooltip and aria-label). None without an
// edge to a terminal; expose only with values published, messages only while the component listens.
export function cardIndicators(node: ComponentCardNodeSummary | undefined) {
  if (!node || !(node.readerCount > 0)) return { exposed: null, messages: null }
  return {
    exposed: node.keyCount > 0 ? `${node.keyCount} ${node.keyCount === 1 ? 'valor exposto' : 'valores expostos'} a ${node.readerCount} ${node.readerCount === 1 ? 'agente' : 'agentes'}` : null,
    messages: node.listening ? 'Recebe mensagens de agentes conectados' : null
  }
}
// The summary the renderer keeps (decision 1): only the active workspace's, replaced whole; one for another workspace
// (late, after a switch) is dropped, and a switch drops the kept one.
export function acceptSummary(current: ComponentCardSummary | null, incoming: ComponentCardSummary | null, active: string): ComponentCardSummary | null {
  if (incoming && incoming.workspaceId === active) return incoming
  return current?.workspaceId === active ? current : null
}
// A node's entry, own keys only.
export function nodeSummary(summary: ComponentCardSummary | null, workspaceId: string, nodeId: string) {
  return summary?.workspaceId === workspaceId && Object.hasOwn(summary.nodes, nodeId) ? summary.nodes[nodeId] : undefined
}

// Exposto (v1.2 §13, plan decision 8): the labels of the table the card's dialog and the studio's panel share.
export const NOT_LIVE = 'Instância não está ativa; nada exposto'
// v1.3 (plan decision 7), the Agentes tab: one edge reads and writes.
export const CONNECTED_NOTE = 'Os agentes ligados a este card por aresta (em terminais ou em cards de agente) leem o que ele expõe (stcore component read) e, quando ele aceita mensagens, enviam mensagens a ele (stcore component send): a mesma conexão permite ao agente influenciar o componente. Tire a aresta para cortar as duas.'
// What the instance says about messages, as one line.
export function messagesLabel(status: ComponentMessagesStatus | null) {
  if (!status) return 'Instância não está ativa; não recebe mensagens'
  if (!status.accepted) return 'Não aceita mensagens (o manifesto não declara messages)'
  return status.listening ? 'Aceita mensagens e está recebendo' : 'Aceita mensagens, mas não está recebendo agora (pode estar carregando)'
}
// Why a message was refused, in the user's words (the code itself is shown too).
const REFUSALS: Record<string, string> = {
  component_not_accepting: 'o componente não aceita mensagens',
  component_not_listening: 'o componente não estava recebendo',
  component_limit_exceeded: 'limite de mensagens ou de tamanho',
  component_invalid_value: 'conteúdo inválido',
  component_document_changed: 'a instância mudou (recarregou)'
}
export function messageStatusLabel(item: Pick<ComponentMessageSeen, 'status' | 'reason'>) {
  if (item.status === 'delivered') return 'entregue'
  return `recusado: ${(item.reason && REFUSALS[item.reason]) ?? 'falhou'}`
}
// Mensagens recebidas: the newest first, at most the last 20, only in the open dialog's state.
export function addSeen(current: readonly ComponentMessageSeen[], items: readonly ComponentMessageSeen[]): ComponentMessageSeen[] {
  return [...items].reverse().concat(current).slice(0, COMPONENT_MESSAGE_SEEN_LIMIT)
}
// "atualizado há": seconds, then minutes, then hours.
export function ago(at: number | null, now: number) {
  if (at === null) return '—'
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 5) return 'agora'
  if (seconds < 60) return `há ${seconds} s`
  if (seconds < 3600) return `há ${Math.floor(seconds / 60)} min`
  return `há ${Math.floor(seconds / 3600)} h`
}
export function bytesLabel(bytes: number | null) {
  if (bytes === null) return '—'
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KiB`
}
