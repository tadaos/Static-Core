import { useSyncExternalStore } from 'react'

// The topbar's count of active agents (spec §3): each Terminal card says whether an agent holds it, from the queue
// snapshot it already reads. Renderer only.
const holding = new Map<string, Set<string>>(), listeners = new Set<() => void>()
const counts = new Map<string, number>()
export function reportAgent(workspace: string, card: string, active: boolean) {
  const cards = holding.get(workspace) ?? new Set<string>()
  if (cards.has(card) === active) return
  if (active) cards.add(card); else cards.delete(card)
  holding.set(workspace, cards); counts.set(workspace, cards.size)
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export function useAgentCount(workspace: string | undefined) {
  return useSyncExternalStore(subscribe, () => workspace ? counts.get(workspace) ?? 0 : 0)
}
