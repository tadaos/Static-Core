import { useSyncExternalStore } from 'react'

// The topbar's count of active agents (spec §3): each Terminal card says whether an agent holds it, from the queue
// snapshot it already reads. Renderer only.
const holding = new Map<string, Set<string>>(), listeners = new Set<() => void>()
let counts: Record<string, number> = {}
export function reportAgent(workspace: string, card: string, active: boolean) {
  const cards = holding.get(workspace) ?? new Set<string>()
  if (cards.has(card) === active) return
  if (active) cards.add(card); else cards.delete(card)
  holding.set(workspace, cards); counts = { ...counts, [workspace]: cards.size }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export function useAgentCount(workspace: string | undefined) {
  return useSyncExternalStore(subscribe, () => workspace ? counts[workspace] ?? 0 : 0)
}
// Every workspace's count, for the sidebar (a new object only when one changes).
export function useAgentCounts() { return useSyncExternalStore(subscribe, () => counts) }

// Attention (spec §8, idea): per workspace, whether a request to one of its agents is pending and whether a reply
// arrived since the workspace was last visible. In memory only: a reply counts as seen once its workspace is the
// visible one (while visible, every reply is seen as it comes). waiting: an agent of the workspace stopped to ask the
// person something (an agent card's approval or question); it comes before the others.
export type Attention = 'waiting' | 'reply' | 'pending' | null
const cardState = new Map<string, { workspace: string; pending: boolean; waiting: boolean; replies: string[] }>(), seen = new Set<string>()
let visibleWorkspace = '', attention: Record<string, Attention> = {}
const recompute = () => {
  const next: Record<string, Attention> = {}
  for (const { workspace, pending, waiting, replies } of cardState.values()) {
    if (workspace === visibleWorkspace || next[workspace] === 'waiting') continue
    if (waiting) next[workspace] = 'waiting'
    else if (replies.some(id => !seen.has(id))) next[workspace] = 'reply'
    else if (pending && !next[workspace]) next[workspace] = 'pending'
  }
  if (JSON.stringify(next) === JSON.stringify(attention)) return
  attention = next
  for (const listener of listeners) listener()
}
const markSeen = () => { for (const state of cardState.values()) if (state.workspace === visibleWorkspace) for (const id of state.replies) seen.add(id) }
export function reportRequests(workspace: string, card: string, requests: readonly { id: string; outcome: string }[] | null) {
  if (requests === null) cardState.delete(card)
  else cardState.set(card, { workspace, pending: requests.some(request => request.outcome === 'pending'), waiting: requests.some(request => request.outcome === 'waiting'), replies: requests.filter(request => request.outcome === 'replied').map(request => request.id) })
  markSeen(); recompute()
}
export function setVisibleWorkspace(workspace: string) { visibleWorkspace = workspace; markSeen(); recompute() }
export function attentionOf(workspace: string) { return attention[workspace] ?? null }
export function useAttention() { return useSyncExternalStore(subscribe, () => attention) }
