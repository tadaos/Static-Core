import { useSyncExternalStore } from 'react'
import type { Workspace } from '../../../packages/protocol'
import type { Conversation } from '../../../packages/protocol/conversations'
import { api } from '../api'
import { engine } from '../engine/client'
import type { WorktreeInfo } from '../../../packages/protocol/worktrees'
import { addNotice, inboxCards, inboxItems, nextRequest, placeOf, type InboxCard, type InboxItem, type Saved } from './model'

// The inbox (plano de usabilidade D1): the cards of every open project that need the person. It listens to the states
// by itself, so a card does not have to be mounted or on screen.
const KEY = 'stcore.inbox'
const load = (): Saved => {
  try { const saved = JSON.parse(localStorage.getItem(KEY) ?? '') as Saved; if (saved.since && saved.cleared && saved.notices) return saved } catch { /* First run. */ }
  return { since: Date.now(), cleared: {}, notices: [] }
}
// place: the folder and branch it works in, as shown.
export type ListedItem = InboxItem & { place: string }
let saved = load(), cards: InboxCard[] = [], items: ListedItem[] = []
const save = (change: Partial<Saved>) => { saved = { ...saved, ...change }; try { localStorage.setItem(KEY, JSON.stringify(saved)) } catch { /* kept for this run */ } }
save({})
const listeners = new Set<() => void>()

// The branch of each listed folder, read when an item comes and when the window gets the focus back (an agent may have
// changed it), never while drawing.
const folders = new Map<string, WorktreeInfo | null>(), reading = new Set<string>()
const folderKey = ({ workspace, cwd }: InboxItem) => `${workspace}\n${cwd}`
function inspect(listed: InboxItem[]) {
  // A folder with no item left (a removed worktree, a finished conversation) is forgotten.
  const live = new Set([...items, ...listed].map(folderKey))
  for (const key of folders.keys()) if (!live.has(key)) folders.delete(key)
  for (const item of listed) {
    const key = folderKey(item)
    if (!item.cwd || reading.has(key)) continue
    reading.add(key)
    void api.worktreeInspect(item.workspace, item.cwd).catch(() => null).then(info => { reading.delete(key); folders.set(key, info); update() })
  }
}

const cardAt =(target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined
// Finished work of the card the person is in is seen: when they go to it, and as it comes while they are there.
function update(entered = document.hasFocus() ? cardAt(document.activeElement) : undefined) {
  const read = () => inboxItems({ cards, engine: engine.view().state, notices: saved.notices }, saved).map((item): ListedItem => ({ ...item, place: placeOf(item, folders.get(folderKey(item))) }))
  let next = read()
  const seen = entered ? next.find(item => item.node === entered && item.reason === 'done' && item.conversation?.shown !== false) : undefined
  if (seen) { save({ cleared: { ...saved.cleared, [seen.key]: seen.at } }); next = read() }
  if (JSON.stringify(next) === JSON.stringify(items)) return
  const known = new Set(items.map(item => item.id))
  items = next
  inspect(items.filter(item => !known.has(item.id)))
  for (const listener of listeners) listener()
}
engine.subscribe(() => update())
document.addEventListener('focusin', event => update(cardAt(event.target)))
document.addEventListener('pointerdown', event => update(cardAt(event.target)), true)
window.addEventListener('focus', () => { update(); inspect(items) })
api.onInboxNotice(notice => { save({ notices: addNotice(saved.notices, { ...notice, id: crypto.randomUUID() }) }); update() })
export function setInboxCards(workspaces: Workspace[], conversations: Conversation[]) {
  cards = inboxCards(workspaces, conversations)
  update()
}
export function clearItem(item: InboxItem) {
  save(item.reason === 'notice' ? { notices: saved.notices.filter(notice => notice.id !== item.id) } : { cleared: { ...saved.cleared, [item.key]: item.at } })
  update()
}
export const nextWaiting = () => nextRequest(cards, engine.view().state)
export const useInbox =() => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => items)
