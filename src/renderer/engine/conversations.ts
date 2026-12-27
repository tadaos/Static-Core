import { useSyncExternalStore } from 'react'
import type { CardArea } from '../../../packages/protocol'
import type { Conversation, ConversationPatch } from '../../../packages/protocol/conversations'
import { api } from '../api'
import { ipcMessage } from '../card-title'
import { engine } from './client'
import { conversationStates, type ConversationState } from './model'
import { stillRunning, terminalsInUse } from './terminal-text'
import { keys, typed } from './typed'

// Contrato 6.10: the conversations as the interface uses them. The records are main's (api.conversations and what it
// sends on each change); what each one is doing comes from the engine's state (engine/client).
export type ConversationView = Conversation & { state: ConversationState }
let rows: Conversation[] = []
const listeners = new Set<() => void>()
const take = (next: Conversation[]) => { rows = next; for (const listener of listeners) listener() }

const find = (id: string) => { const row = rows.find(row => row.id === id); if (!row) throw new Error('Conversa inexistente'); return row }
const onCard = (nodeId: string) => rows.filter(row => row.nodeId === nodeId)
const current = (nodeId: string) => rows.find(row => row.nodeId === nodeId && row.current)
// Main's refusals, without Electron's own words around them.
const asked = <T>(call: Promise<T>) => call.catch(error => { throw new Error(ipcMessage(error)) })
const views = (rows: Conversation[]): ConversationView[] => {
  const { state, phase } = engine.view(), states = conversationStates(state, new Set(rows.map(row => row.engineAgent)), phase === 'ready')
  return rows.map(row => ({ ...row, state: states.get(row.engineAgent)! })).sort((a, b) => (b.usedAt ?? b.createdAt) - (a.usedAt ?? a.createdAt))
}
// Stops the turn and what it and the turns before delegated, and holds the queue: nothing starts by itself afterwards.
async function interrupt(id: string) {
  const { engineAgent: agent } = find(id)
  if (!['working', 'waiting'].includes(views([find(id)])[0].state)) return
  const stop = () => engine.command({ type: 'turn.interrupt', agent, hold: true, tasks: true }), left = stillRunning(terminalsInUse(engine.view().state, agent))
  await stop()
  if (left) typed.set(keys.notice(agent), left)
  const tasks = [...engine.view().state.tasks.values()].filter(task => task.from === agent && task.status === 'running')
  // One that ended meanwhile is refused. The end of a task wakes who asked for it: that turn is stopped too.
  if (tasks.length) { await Promise.allSettled(tasks.map(task => engine.command({ type: 'task.cancel', taskId: task.id }))); await stop() }
}

export const conversations = {
  // Once, before the first engine.want: without the records every agent would leave the engine.
  async load() {
    api.onConversations(({ workspaceId, conversations }) => take([...rows.filter(row => row.workspaceId !== workspaceId), ...conversations]))
    take(await api.conversations())
  },
  // Called when a record or what any of them is doing may have changed.
  subscribe(listener: () => void) { listeners.add(listener); const stop = engine.subscribe(listener); return () => { listeners.delete(listener); stop() } },
  // The records of every project (the same array until one changes).
  all: () => rows,
  // With their states, last used first: a project's (nodeId null among them: on no card), a card's.
  ofWorkspace: (workspaceId: string) => views(rows.filter(row => row.workspaceId === workspaceId)),
  ofCard: (nodeId: string) => views(onCard(nodeId)),
  current,
  // What closing a card would leave going on.
  counts(nodeId: string) {
    const all = views(onCard(nodeId)), of = (state: ConversationState) => all.filter(each => each.state === state).length
    return { total: all.length, working: of('working'), waiting: of('waiting') }
  },
  create: (workspaceId: string, nodeId: string, patch?: ConversationPatch) => asked(api.conversationCreate(workspaceId, nodeId, patch)),
  show: (id: string) => asked(api.conversationCurrent(id)),
  rename: (id: string, title: string) => asked(api.conversationRename(id, title)),
  // Another CLI cannot go on with a conversation already begun: it gets a new one on the card, set the same way.
  configure(id: string, patch: ConversationPatch) {
    const row = find(id), begun = row.usedAt !== null || !!engine.view().state.agents.get(row.engineAgent)?.sessionId || [...engine.view().state.messages.values()].some(message => message.to === row.engineAgent)
    return patch.adapter && patch.adapter !== row.adapter && begun && row.nodeId ? conversations.create(row.workspaceId, row.nodeId, patch) : asked(api.conversationConfigure(id, patch))
  },
  move: (id: string, nodeId: string) => asked(api.conversationMove(id, nodeId)),
  detach: (id: string) => asked(api.conversationMove(id, null)),
  openInNewCard: (id: string, area: CardArea) => asked(api.conversationOpen(id, area)),
  remove: (id: string) => asked(api.conversationDelete(id)),
  interrupt,
  async interruptCard(nodeId: string) { await Promise.all(onCard(nodeId).map(row => interrupt(row.id))) }
}

// Something read from a card's conversations and what they are doing, read again only when one of its records or the
// engine's view of one of its agents (engine.viewOf: also what its children do) is another: the engine speaks at every
// step of every agent, and each reading goes through all it knows.
export function cardReader<T>(nodeId: string, read: () => T): () => T {
  let seen: unknown[] | undefined, value: T
  return () => {
    const own = onCard(nodeId), now = [...own, ...own.map(row => engine.viewOf(row.engineAgent))]
    if (!seen || seen.length !== now.length || now.some((each, index) => each !== seen![index])) { seen = now; value = read() }
    return value
  }
}
// A list is the same array until something in it changes.
const kept = new Map<string, { list: ConversationView[]; text: string }>()
function stable(key: string, list: ConversationView[]) {
  const text = JSON.stringify(list), known = kept.get(key)
  if (known?.text === text) return known.list
  kept.set(key, { list, text })
  return list
}
export const useWorkspaceConversations = (workspaceId: string) => useSyncExternalStore(conversations.subscribe, () => stable(workspaceId, conversations.ofWorkspace(workspaceId)))
export const useCardConversations = (nodeId: string) => useSyncExternalStore(conversations.subscribe, () => stable(nodeId, conversations.ofCard(nodeId)))
export const useCurrentConversation = (nodeId: string) => useSyncExternalStore(conversations.subscribe, () => current(nodeId))
export const useConversationRecords = () => useSyncExternalStore(conversations.subscribe, conversations.all)
