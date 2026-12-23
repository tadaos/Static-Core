import { useSyncExternalStore } from 'react'

// The topbar's count of active agents (spec §3): each agent card says whether its agent runs. Renderer only.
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

// Attention (spec §8, idea): the workspaces, but the visible one, with an agent stopped to ask the person something (an
// agent card's approval or question). In memory only.
const asking = new Map<string, string>()
let visibleWorkspace = '', attention: Record<string, true> = {}
const recompute = () => {
  const next: Record<string, true> = {}
  for (const workspace of asking.values()) if (workspace !== visibleWorkspace) next[workspace] = true
  if (JSON.stringify(next) === JSON.stringify(attention)) return
  attention = next
  for (const listener of listeners) listener()
}
export function reportWaiting(workspace: string, card: string, waiting: boolean) {
  if (waiting) asking.set(card, workspace); else asking.delete(card)
  recompute()
}
export function setVisibleWorkspace(workspace: string) { visibleWorkspace = workspace; recompute() }
export function attentionOf(workspace: string) { return attention[workspace] === true }
export function useAttention() { return useSyncExternalStore(subscribe, () => attention) }
