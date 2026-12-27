import { useCallback, useSyncExternalStore } from 'react'
import type { AgentData } from './model'

// What the person typed in an agent card and is not sent yet, by conversation (its agent's name in the engine) and
// apart from the components: a card draws each conversation anew, so whatever lives in them goes when another is shown.
// In memory only. A secret is never kept here (AgentCard, Secret).
const kept = new Map<string, unknown>(), listeners = new Set<() => void>()
const empty = (value: unknown) => value === undefined || value === null || value === ''
export const typed = {
  get: <T>(key: string) => kept.get(key) as T | undefined,
  set(key: string, value: unknown) {
    if (empty(value)) { if (!kept.delete(key)) return } else if (Object.is(kept.get(key), value)) return; else kept.set(key, value)
    for (const listener of [...listeners]) listener()
  },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
}
// As useState, for a value that outlives the component; it can be set after the component is gone.
export function useTyped<T>(key: string, initial: T): [T, (change: T | ((current: T) => T)) => void] {
  const value = useSyncExternalStore(typed.subscribe, () => typed.get<T>(key)) ?? initial
  return [value, useCallback(change => typed.set(key, typeof change === 'function' ? (change as (current: T) => T)(typed.get<T>(key) ?? initial) : change), [key])]
}

export type Editing = { id: number; before: string; text: string }
export type Answering = { chosen: Record<string, string[]>; written: Record<string, string> }
export const NO_ANSWER: Answering = { chosen: {}, written: {} }
export const keys = {
  draft: (owner: string) => `draft ${owner}`,
  notice: (owner: string) => `notice ${owner}`,
  editing: (owner: string) => `editing ${owner}`,
  answer: (owner: string, request: number) => `answer ${owner} ${request}`,
  // A card whose conversation main is still preparing has no agent yet.
  preparing: (nodeId: string) => `card:${nodeId}`
}
// A text the engine did not take is never lost: it goes back to its conversation's field, before what was typed since.
export const before = (text: string, current = '') => current.trim() ? `${text}\n${current}` : text
export function giveBack(owner: string, text: string, why: string) {
  typed.set(keys.draft(owner), before(text, typed.get(keys.draft(owner))))
  typed.set(keys.notice(owner), why)
}
// A text put in a conversation's field for the person to send, after what they already typed there.
export function addDraft(owner: string, text: string) {
  const current = typed.get<string>(keys.draft(owner))?.trimEnd()
  typed.set(keys.draft(owner), current ? `${current}\n\n${text}` : text)
}
// What was typed while the card's conversation was being prepared goes to it.
export function carryDraft(nodeId: string, owner: string) {
  const from = keys.draft(keys.preparing(nodeId)), text = typed.get<string>(from)
  if (!text) return
  typed.set(from, undefined)
  typed.set(keys.draft(owner), before(text, typed.get(keys.draft(owner))))
}
// An edit of a queued message goes on while another conversation is shown, and the queue waits for it. Once its
// conversation is on no card nobody can end it: the message is let go as it was, and the edit becomes a draft.
export function endLostEdits(conversations: readonly { engineAgent: string; nodeId: string | null }[], release: (messageId: number) => void) {
  const prefix = keys.editing('')
  for (const [key, value] of [...kept]) {
    if (!key.startsWith(prefix)) continue
    const owner = key.slice(prefix.length), edit = value as Editing
    if (conversations.some(each => each.engineAgent === owner && each.nodeId)) continue
    typed.set(key, undefined)
    if (edit.text.trim() && edit.text !== edit.before) giveBack(owner, edit.text, 'A conversa saiu do card antes de a edição da mensagem na fila ser salva. A sua edição está no campo abaixo.')
    release(edit.id)
  }
}

// What the card's Opções change when they are closed with a field not left yet (Enter): only what is different.
export function settingsPatch(config: Pick<AgentData, 'model' | 'role'>, fields: { model: string; role: string }): { model?: string; role?: string } {
  const model = fields.model.trim(), role = fields.role.trim()
  return { ...(model === (config.model ?? '') ? {} : { model }), ...(role === (config.role ?? '') ? {} : { role }) }
}
