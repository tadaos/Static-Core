import type { DeliveryQueueSnapshot, ProgramStatus, Workspace } from '../../../packages/protocol'
import { FAILURES, agentData, cardAgent, pendingRequests, requestSummary, type EngineState } from '../engine/model'

// The inbox's logic, without React nor IPC: what each card with an agent asks of the person, from the states the app
// already has (the engine's records, a terminal program's OSC 7501 reports, the card's queue, `stcore notify`).
export type Reason = 'waiting' | 'failed' | 'notice' | 'done'
export type InboxCard = { workspace: string; workspaceName: string; node: string; title: string; session?: string; agent?: string }
// key: what Concluir clears, together with at. trello: the title of the Trello card whose hand-off started the work.
export type InboxItem = { id: string; key: string; workspace: string; workspaceName: string; node: string | null; title: string; reason: Reason; text: string; at: number; trello?: string }
export type Notice = { id: string; workspace: string; node: string | null; text: string; at: number }
// What survives a reload: up to when each card and reason was cleared, the notices not cleared yet, and since when a
// finished or failed work counts (the first run of the inbox: the engine's older history is not news).
export type Saved = { since: number; cleared: Record<string, number>; notices: Notice[] }

export function inboxCards(workspaces: Pick<Workspace, 'id' | 'name' | 'closed' | 'layout'>[]): InboxCard[] {
  return workspaces.filter(workspace => !workspace.closed).flatMap(({ id, name, layout }) => layout.nodes.flatMap((node): InboxCard[] => {
    const card = { workspace: id, workspaceName: name, node: node.id, title: String(node.data.title) }
    if (node.type === 'terminal') return typeof node.data.sessionId === 'string' ? [{ ...card, session: node.data.sessionId }] : []
    const agent = node.type === 'agent' ? agentData(node.data)?.engineAgent : undefined
    return agent ? [{ ...card, agent }] : []
  }))
}

// A terminal's state for the inbox, from each report of its program. Idle is the end of a work only after one was seen
// (an agent that just opened is idle too). A program that exits stops waiting; what it finished stays to be seen.
export type Signal = { reason: 'working' | 'waiting' | 'failed' | 'done'; text: string; at: number }
const BLOCKED = { permission: 'Pede permissão', question: 'Fez uma pergunta', auth: 'Pede login' } as const
export function terminalSignal(previous: Signal | undefined, reported: ProgramStatus | null): Signal | undefined {
  const ended = previous?.reason === 'done' || previous?.reason === 'failed' ? previous : undefined
  if (!reported) return ended
  const { state, kind, message, at } = reported
  if (state === 'working') return { reason: 'working', text: '', at }
  if (state === 'idle' && (!previous || ended)) return ended
  const reason = state === 'blocked' ? 'waiting' : state === 'error' ? 'failed' : 'done'
  const text = [state === 'blocked' && (kind ? BLOCKED[kind] : 'Espera a sua resposta'), message].filter(Boolean).join(': ')
  // The same report again is not another event.
  return previous?.reason === reason && (previous.text === text || reason === 'done') ? previous : { reason, text, at }
}

// When the wait of a card's queue began: its newest request to resolve or, for a menu that holds the queue, the newest
// still queued. The request's own time, so a wait already cleared stays so after a reload.
export function queueWaitAt(requests: Pick<DeliveryQueueSnapshot['requests'][number], 'deliveryState' | 'resolution' | 'outcome' | 'createdAt'>[]): number {
  const open = requests.filter(request => request.deliveryState === 'unknown' && !request.resolution && request.outcome !== 'replied' && request.outcome !== 'cancelled')
  return Math.max(0, ...(open.length ? open : requests.filter(request => request.deliveryState === 'queued' && request.outcome === 'pending')).map(request => request.createdAt))
}

// A card repeating the same notice has one item, with its latest time.
export function addNotice(notices: Notice[], notice: Notice): Notice[] {
  return [...notices.filter(other => other.workspace !== notice.workspace || other.node !== notice.node || other.text !== notice.text), notice].slice(-100)
}

const short = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 200)
// The hand-off a Trello card sends to an agent card (components/trello/model.js handoffText, framed by main's
// engineFrame) is the message that started the turn: the only recorded link between a work and its Trello card.
const HANDOFF = /^\[stcore (?:from=.* )?kind=component\].*\nTarefa Trello \S+ (.+): leia a chave task\./
function trelloCard(state: EngineState, turn: number): string | undefined {
  return HANDOFF.exec(state.messages.get(state.turns.get(turn)?.messageId ?? -1)?.text ?? '')?.[1]
}

type Sources = { cards: InboxCard[]; engine: EngineState; signals: ReadonlyMap<string, Signal>; waits: ReadonlyMap<string, { text: string; at: number }>; notices: Notice[] }
const ORDER: Reason[] = ['waiting', 'failed', 'notice', 'done']
export function inboxItems({ cards, engine, signals, waits, notices }: Sources, { since, cleared }: Pick<Saved, 'since' | 'cleared'>): InboxItem[] {
  const items: InboxItem[] = []
  const add = (card: InboxCard, reason: Reason, text: string, at: number, trello?: string) => {
    const key = `${card.node}/${reason}`
    if (at <= (cleared[key] ?? (reason === 'waiting' ? 0 : since))) return
    items.push({ id: `${key}/${at}`, key, workspace: card.workspace, workspaceName: card.workspaceName, node: card.node, title: card.title, reason, text, at, ...(trello ? { trello } : {}) })
  }
  const agents = new Map(cards.flatMap(card => card.agent ? [[card.agent, card] as const] : [])), names = new Set(agents.keys())
  for (const request of pendingRequests(engine)) {
    const owner = cardAgent(engine, request.agent, names)
    if (owner) add(agents.get(owner)!, 'waiting', owner === request.agent ? requestSummary(request) : `Subagente ${request.agent}: ${requestSummary(request)}`, request.ts, trelloCard(engine, request.turn))
  }
  // An agent's last turn, once it is free: a new turn replaces what the one before said.
  const last = new Map<string, NonNullable<ReturnType<EngineState['turns']['get']>>>()
  for (const turn of engine.turns.values()) if (agents.has(turn.agent) && !turn.command && turn.id > (last.get(turn.agent)?.id ?? -1)) last.set(turn.agent, turn)
  for (const [name, turn] of last) {
    if (engine.agents.get(name)?.busy || turn.endedAt === undefined) continue
    if (turn.status === 'completed') add(agents.get(name)!, 'done', short(turn.text ?? ''), turn.endedAt, trelloCard(engine, turn.id))
    else if (turn.status === 'failed') add(agents.get(name)!, 'failed', short([FAILURES[turn.failure?.kind ?? 'unknown'], turn.text].filter(Boolean).join(': ')), turn.endedAt, trelloCard(engine, turn.id))
  }
  for (const card of cards) {
    const signal = card.session ? signals.get(card.session) : undefined, wait = waits.get(card.node)
    if (signal && signal.reason !== 'working') add(card, signal.reason, short(signal.text), signal.at)
    if (wait) add(card, 'waiting', wait.text, wait.at)
  }
  items.sort((a, b) => a.at - b.at)
  // One item per card and reason, the oldest: clearing it shows the next one.
  const shown = items.filter((item, at) => items.findIndex(other => other.key === item.key) === at)
  for (const notice of notices) {
    const card = cards.find(card => card.node === notice.node), workspaceName = card?.workspaceName ?? cards.find(card => card.workspace === notice.workspace)?.workspaceName
    if (workspaceName !== undefined) shown.push({ id: notice.id, key: notice.id, workspace: notice.workspace, workspaceName, node: card?.node ?? null, title: card?.title ?? 'Agente', reason: 'notice', text: notice.text, at: notice.at })
  }
  return shown.sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || a.at - b.at)
}

export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 1 ? 'agora' : minutes < 60 ? `há ${minutes} min` : minutes < 1440 ? `há ${Math.floor(minutes / 60)} h` : `há ${Math.floor(minutes / 1440)} d`
}
