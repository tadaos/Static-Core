import type { Workspace } from '../../../packages/protocol'
import type { Conversation } from '../../../packages/protocol/conversations'
import type { WorktreeInfo } from '../../../packages/protocol/worktrees'
import { FAILURES, cardAgent, conversationStates, pendingRequests, requestSummary, type EngineState } from '../engine/model'

// The inbox's logic, without React nor IPC: what each card with an agent asks of the person, from the states the app
// already has (the engine's records, the notify tool).
export type Reason = 'waiting' | 'failed' | 'notice' | 'done'
// conversation (contrato 6.10): one entry per conversation of the engine's agents, with its agent, its own title and
// whether its card shows it now; node is null while it is on none. cwd: the folder it works in.
export type InboxCard = { workspace: string; workspaceName: string; node: string | null; title: string; agent: string; cwd: string; conversation: { id: string; title: string | null; shown: boolean } }
// key: what Concluir clears, together with at. trello: the title of the Trello card whose hand-off started the work.
export type InboxItem = { id: string; key: string; workspace: string; workspaceName: string; node: string | null; title: string; reason: Reason; text: string; at: number; trello?: string; cwd?: string; conversation?: InboxCard['conversation'] }
export type Notice = { id: string; workspace: string; node: string | null; conversation?: string; text: string; at: number }
// What survives a reload: up to when each card and reason was cleared, the notices not cleared yet, and since when a
// finished or failed work counts (the first run of the inbox: the engine's older history is not news).
export type Saved = { since: number; cleared: Record<string, number>; notices: Notice[] }

export function inboxCards(workspaces: Pick<Workspace, 'id' | 'name' | 'cwd' | 'closed' | 'layout'>[], conversations: Conversation[]): InboxCard[] {
  return workspaces.filter(workspace => !workspace.closed).flatMap(({ id, name, cwd, layout }) => {
    const card = { workspace: id, workspaceName: name }
    return conversations.filter(each => each.workspaceId === id).map((each): InboxCard => ({ ...card, node: each.nodeId, title: String(layout.nodes.find(node => node.id === each.nodeId)?.data.title ?? each.title ?? 'Conversa sem card'), agent: each.engineAgent, cwd: each.cwd ?? cwd, conversation: { id: each.id, title: each.title, shown: each.current } }))
  })
}

// A card repeating the same notice has one item, with its latest time.
export function addNotice(notices: Notice[], notice: Notice): Notice[] {
  return [...notices.filter(other => other.workspace !== notice.workspace || other.node !== notice.node || other.conversation !== notice.conversation || other.text !== notice.text), notice].slice(-100)
}

const short = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 200)
// The hand-off a Trello card sends to an agent card (components/trello/model.js handoffText, framed by main's
// engineFrame) is the message that started the turn: the only recorded link between a work and its Trello card.
const HANDOFF = /^\[stcore (?:from=.* )?kind=component\].*\nTarefa Trello \S+ (.+): leia a chave task\./
function trelloCard(state: EngineState, turn: number): string | undefined {
  return HANDOFF.exec(state.messages.get(state.turns.get(turn)?.messageId ?? -1)?.text ?? '')?.[1]
}

type Sources = { cards: InboxCard[]; engine: EngineState; notices: Notice[] }
const ORDER: Reason[] = ['waiting', 'failed', 'notice', 'done']
export function inboxItems({ cards, engine, notices }: Sources, { since, cleared }: Pick<Saved, 'since' | 'cleared'>): InboxItem[] {
  const items: InboxItem[] = []
  const add = (card: InboxCard, reason: Reason, text: string, at: number, trello?: string) => {
    // Before 6.10 what was cleared of an agent card was by its node.
    const key = `${card.conversation.id}/${reason}`
    if (at <= (cleared[key] ?? cleared[`${card.node}/${reason}`] ?? (reason === 'waiting' ? 0 : since))) return
    items.push({ id: `${key}/${at}`, key, workspace: card.workspace, workspaceName: card.workspaceName, node: card.node, title: card.title, reason, text, at, ...(trello ? { trello } : {}), cwd: card.cwd, conversation: card.conversation })
  }
  const agents = new Map(cards.map(card => [card.agent, card])), names = new Set(agents.keys())
  for (const request of pendingRequests(engine)) {
    const owner = cardAgent(engine, request.agent, names)
    if (owner) add(agents.get(owner)!, 'waiting', owner === request.agent ? requestSummary(request) : `Subagente ${request.agent}: ${requestSummary(request)}`, request.ts, trelloCard(engine, request.turn))
  }
  // An agent's last turn, once it is free: a new turn replaces what the one before said. It is done only when nothing
  // it started still runs or waits for the person, as its card says; a failure is told right away.
  const states = conversationStates(engine, names, true)
  const last = new Map<string, NonNullable<ReturnType<EngineState['turns']['get']>>>()
  for (const turn of engine.turns.values()) if (agents.has(turn.agent) && !turn.command && turn.id > (last.get(turn.agent)?.id ?? -1)) last.set(turn.agent, turn)
  for (const [name, turn] of last) {
    if (engine.agents.get(name)?.busy || turn.endedAt === undefined) continue
    if (turn.status === 'completed') { if (!['working', 'waiting'].includes(states.get(name)!)) add(agents.get(name)!, 'done', short(turn.text ?? ''), turn.endedAt, trelloCard(engine, turn.id)) }
    else if (turn.status === 'failed') add(agents.get(name)!, 'failed', short([FAILURES[turn.failure?.kind ?? 'unknown'], turn.text].filter(Boolean).join(': ')), turn.endedAt, trelloCard(engine, turn.id))
  }
  items.sort((a, b) => a.at - b.at)
  // One item per card and reason, the oldest: clearing it shows the next one.
  const shown = items.filter((item, at) => items.findIndex(other => other.key === item.key) === at)
  for (const notice of notices) {
    // A conversation may have changed cards since.
    const card = cards.find(card => notice.conversation ? card.conversation.id === notice.conversation : card.node === notice.node && card.node !== null), workspaceName = card?.workspaceName ?? cards.find(card => card.workspace === notice.workspace)?.workspaceName
    if (workspaceName !== undefined) shown.push({ id: notice.id, key: notice.id, workspace: notice.workspace, workspaceName, node: card?.node ?? null, title: card?.title ?? 'Agente', reason: 'notice', text: notice.text, at: notice.at, ...(card ? { cwd: card.cwd, conversation: card.conversation } : {}) })
  }
  return shown.sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || a.at - b.at)
}

// The card of the oldest request still pending, approvals before questions and secrets. One taken out of the list with
// Concluir still holds its agent, so it counts.
export function nextRequest(cards: InboxCard[], engine: EngineState): InboxCard | undefined {
  const agents = new Map(cards.map(card => [card.agent, card])), names = new Set(agents.keys())
  const asked = pendingRequests(engine).flatMap(({ kind, agent }) => { const card = agents.get(cardAgent(engine, agent, names) ?? ''); return card ? [{ kind, card }] : [] })
  return (asked.find(each => each.kind === 'approval') ?? asked[0])?.card
}

// Where an item's conversation works, in one line: the folder (a separate worktree's own name, since the project may be
// a subfolder of it) unless it only repeats the project's name, and the branch once it is known.
export function placeOf({ cwd, workspaceName }: Pick<InboxItem, 'cwd' | 'workspaceName'>, info?: WorktreeInfo | null): string {
  if (!cwd) return ''
  const folder = info?.linked ? info.name : cwd.split(/[\\/]+/).filter(Boolean).at(-1) ?? cwd
  return [...(folder === workspaceName ? [] : [folder]), ...(info?.branch ? [`⎇ ${info.branch}`] : [])].join(' ')
}

// Where going to an item leads: the conversation's card as it is now (show: another one is in front there), or a new
// card for one on none (open). An item without a conversation goes to its card, or only to its project (null).
export type Destination = { node: string; show?: string } | { open: string } | null
export function destination(node: string | null, conversation: string | undefined, records: Pick<Conversation, 'id' | 'nodeId' | 'current'>[]): Destination {
  const record = records.find(each => each.id === conversation)
  if (!record) return node ? { node } : null
  return record.nodeId ? { node: record.nodeId, ...(record.current ? {} : { show: record.id }) } : { open: record.id }
}

export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 1 ? 'agora' : minutes < 60 ? `há ${minutes} min` : minutes < 1440 ? `há ${Math.floor(minutes / 60)} h` : `há ${Math.floor(minutes / 1440)} d`
}
