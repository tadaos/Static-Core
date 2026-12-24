import { api } from './api'

// Unloaded cards (F1): their page is unmounted, so its process ends; the card, its URL and what it saved stay. In this
// run's memory only. 'return': loads again when it comes back on screen; 'click': only when the person asks.
export type Unloaded = 'return' | 'click'
const UNLOADABLE = new Set(['portal', 'component', 'file', 'showcase'])
export const canUnload = (type: string | undefined) => type !== undefined && UNLOADABLE.has(type)
let cards: ReadonlyMap<string, Unloaded> = new Map()
const listeners = new Set<() => void>()
const change = (edit: (next: Map<string, Unloaded>) => void) => { const next = new Map(cards); edit(next); cards = next; void api.cardsUnloaded([...next.keys()]); for (const listener of listeners) listener() }
export const unloaded = {
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  all: () => cards,
  set: (nodeId: string, until: Unloaded) => change(next => next.set(nodeId, until)),
  load: (nodeId: string) => { if (cards.has(nodeId)) change(next => next.delete(nodeId)) }
}

// Why the card must stay loaded now, or null: what main knows of its work, and a text typed in it and not sent.
export async function unloadBlock(workspace: string, nodeId: string, idle: boolean): Promise<string | null> {
  const typed = [...document.querySelectorAll<HTMLTextAreaElement>(`.react-flow__node[data-id="${CSS.escape(nodeId)}"] textarea`)].some(field => field.value.trim())
  return typed ? 'há um texto digitado e não enviado' : api.cardUnloadBlock(workspace, nodeId, idle)
}
// The person's Descarregar: the reason it was refused, or null once done.
export async function unloadCard(workspace: string, nodeId: string, until: Unloaded): Promise<string | null> {
  const reason = await unloadBlock(workspace, nodeId, false)
  if (reason === null) unloaded.set(nodeId, until)
  return reason
}
