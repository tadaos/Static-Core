import { useSyncExternalStore } from 'react'
import type { Workspace } from '../../../packages/protocol'
import type { Conversation } from '../../../packages/protocol/conversations'
import { api } from '../api'
import { engine } from '../engine/client'
import { addNotice, inboxCards, inboxItems, terminalSignal, type InboxCard, type InboxItem, type Saved, type Signal } from './model'

// The inbox (plano de usabilidade D1): the cards of every open project that need the person. It listens to the states
// by itself, so a card does not have to be mounted or on screen; only the queue's own wait comes from the Terminal card.
const KEY = 'stcore.inbox'
const load = (): Saved => {
  try { const saved = JSON.parse(localStorage.getItem(KEY) ?? '') as Saved; if (saved.since && saved.cleared && saved.notices) return saved } catch { /* First run. */ }
  return { since: Date.now(), cleared: {}, notices: [] }
}
let saved = load(), cards: InboxCard[] = [], items: InboxItem[] = []
const save = (change: Partial<Saved>) => { saved = { ...saved, ...change }; try { localStorage.setItem(KEY, JSON.stringify(saved)) } catch { /* kept for this run */ } }
save({})
const signals = new Map<string, Signal>(), waits = new Map<string, { text: string; at: number }>(), known = new Set<string>(), listeners = new Set<() => void>()

const cardAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined
// Finished work of the card the person is in is seen: when they go to it, and as it comes while they are there.
function update(entered = document.hasFocus() ? cardAt(document.activeElement) : undefined) {
  const read = () => inboxItems({ cards, engine: engine.view().state, signals, waits, notices: saved.notices }, saved)
  let next = read()
  const seen = entered ? next.find(item => item.node === entered && item.reason === 'done' && item.conversation?.shown !== false) : undefined
  if (seen) { save({ cleared: { ...saved.cleared, [seen.key]: seen.at } }); next = read() }
  if (JSON.stringify(next) === JSON.stringify(items)) return
  items = next
  for (const listener of listeners) listener()
}
engine.subscribe(() => update())
document.addEventListener('focusin', event => update(cardAt(event.target)))
document.addEventListener('pointerdown', event => update(cardAt(event.target)), true)
window.addEventListener('focus', () => update())
api.onInboxNotice(notice => { save({ notices: addNotice(saved.notices, { ...notice, id: crypto.randomUUID() }) }); update() })
api.onTerminal(event => {
  if ('data' in event) return
  known.add(event.sessionId)
  report(event.sessionId, 'reported' in event ? event.reported : null)
})
function report(session: string, reported: Parameters<typeof terminalSignal>[1]) {
  const next = terminalSignal(signals.get(session), reported)
  if (next) signals.set(session, next); else signals.delete(session)
  update()
}

export function setInboxCards(workspaces: Workspace[], conversations: Conversation[]) {
  cards = inboxCards(workspaces, conversations)
  // A terminal that was already running (the interface reloaded): what its program last reported.
  for (const { session } of cards) if (session && !known.has(session)) {
    known.add(session)
    void api.snapshot(session).then(snapshot => { if (snapshot.reported && !signals.has(session)) report(session, snapshot.reported) }, () => { /* A session of an earlier run. */ })
  }
  update()
}
// The Terminal card's own "aguardando você" (queue.tsx): a delivery to resolve or a menu that holds its queue.
export function reportQueueWait(node: string, text: string | null, at = 0) {
  if (text === null) waits.delete(node); else waits.set(node, { text, at })
  update()
}
export function clearItem(item: InboxItem) {
  save(item.reason === 'notice' ? { notices: saved.notices.filter(notice => notice.id !== item.id) } : { cleared: { ...saved.cleared, [item.key]: item.at } })
  update()
}
export const useInbox = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => items)
