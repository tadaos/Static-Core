import type { ConversationView } from '../engine/conversations'
import { cardAgent, type ConversationState, type EngineState } from '../engine/model'
import { ago } from '../inbox/model'

// What the conversations panel, the closing dialog and Recursos say (contrato 6.10), without React nor IPC.
export const CONVERSATION_STATES: Record<ConversationState, [tone: string, label: string]> = { offline: ['muted', 'Motor parado'], starting: ['muted', 'Preparando'], idle: ['ok', 'Parada'], working: ['progress', 'Trabalhando'], waiting: ['warn', 'Esperando você'] }
export const ADAPTER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }
export const conversationTitle = (title: string | null | undefined) => title ?? 'Conversa sem título'
export const atWork = (state: ConversationState | undefined) => state === 'working' || state === 'waiting'

const RANK: Partial<Record<ConversationState, number>> = { working: 0, waiting: 1 }
const rank = ({ state }: ConversationView) => RANK[state] ?? 2
const used = ({ usedAt, createdAt }: ConversationView) => usedAt ?? createdAt
// One never used, named nor at work has nothing to go back to: a closed card's empty conversation is not history.
const worthKeeping = ({ usedAt, title, state }: ConversationView) => usedAt !== null || title !== null || atWork(state)
// Working first, then waiting for the person, then by last use; the ones on no card apart from the ones on a card.
export function historyOf(list: ConversationView[]): { cardless: ConversationView[]; attached: ConversationView[] } {
  const sorted = [...list].sort((a, b) => rank(a) - rank(b) || used(b) - used(a))
  return { cardless: sorted.filter(each => each.nodeId === null && worthKeeping(each)), attached: sorted.filter(each => each.nodeId !== null) }
}

export const invokedText = (count: number) => count === 1 ? '1 agente invocado' : `${count} agentes invocados`
export const conversationDetail = ({ state, adapter, usedAt }: ConversationView, invoked: number, now: number) =>
  [CONVERSATION_STATES[state][1], ADAPTER_NAMES[adapter], usedAt === null ? 'nunca usada' : `usada ${ago(now - usedAt)}`, ...(invoked ? [invokedText(invoked)] : [])].join(' · ')

// How many agents each conversation invoked or delegated to, with theirs, also the ones already removed.
export function invokedCounts(state: EngineState, names: ReadonlySet<string>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const name of state.agents.keys()) {
    const owner = names.has(name) ? undefined : cardAgent(state, name, names)
    if (owner) counts[owner] = (counts[owner] ?? 0) + 1
  }
  return counts
}

// What closing a card leaves going on, for its dialog. An empty conversation is not counted: the history hides it.
export function closingText(list: ConversationView[]): string {
  const kept = list.filter(worthKeeping).length, of = (state: ConversationState) => list.filter(each => each.state === state).length
  const working = of('working'), waiting = of('waiting')
  const going = [...(working ? [`${working} ${working === 1 ? 'está' : 'estão'} trabalhando`] : []), ...(waiting ? [`${waiting} ${waiting === 1 ? 'pede' : 'pedem'} aprovação`] : [])]
  return `${kept === 1 ? 'A conversa deste card vai' : `As ${kept} conversas deste card vão`} para o histórico do workspace.${going.length ? ` ${going.join(' e ')}.` : ''}`
}
