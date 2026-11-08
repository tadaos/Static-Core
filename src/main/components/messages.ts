import { randomUUID } from 'node:crypto'
import {
  COMPONENT_EXPOSE_DEPTH, COMPONENT_MESSAGE_AGENT_RATE, COMPONENT_MESSAGE_DEPTH, COMPONENT_MESSAGE_INSTANCE_RATE,
  COMPONENT_MESSAGE_PAIR_RATE, COMPONENT_MESSAGE_PAYLOAD_BYTES, COMPONENT_MESSAGE_RAW_BYTES,
  type ComponentBinding, type ComponentManifest, type ComponentMessageEnvelope, type ComponentMessageSender, type ComponentMessagesStatus
} from '../../../packages/protocol/components'
import type { ComponentInstanceKind } from './bridge'
import { exposeJson } from './exposed'

// v1.3 (plan decisions 1, 3 and 4): messages to a live instance, fire and forget. delivered means the host posted the
// envelope to the instance's authenticated connection, never that the component processed it. The caller (the
// dispatcher's component.send, after authorizing the agent; the studio's preview route) passes the exact binding and the
// kind it may reach; everything from that check to the post is synchronous here, so no await sits between them. The
// payload is never logged, never in an error's text, never retained: no queue, no replay, no history.

// The router's live connection for an instance (undefined once detached or no longer alive).
export type ComponentMessageTarget = {
  binding: ComponentBinding
  kind: ComponentInstanceKind
  manifest: ComponentManifest
  // on('message') registered by this connection (the router's subscriptions).
  listening: () => boolean
  // Posts the event over this connection; throws component_limit_exceeded past the envelope cap.
  post: (envelope: ComponentMessageEnvelope) => void
}
export type ComponentMessageInput = { kind: 'text' | 'json', data: string }
type Window = { start: number, count: number }
// Counters with bounded cardinality: one per live instance, per agent and per (agent, instance). A counter is created
// only for an admitted message (a refusal never adds one); expired windows are swept at most once a second (and at once
// when a map is full); a full map refuses a new agent or pair instead of evicting a live budget (which would let a
// sender reset its own window); an instance's counters go at detach (forget).
export const COMPONENT_MESSAGE_COUNTERS = 1024

// The depth check is the expose walker's (the same 32): keep the constants tied.
if (COMPONENT_MESSAGE_DEPTH !== COMPONENT_EXPOSE_DEPTH) throw new Error('component message depth must match the expose walker')

function fail(code: 'component_document_changed' | 'component_not_accepting' | 'component_not_listening' | 'component_invalid_value' | 'component_limit_exceeded'): never {
  throw new Error(code)
}
// The payload's JSON text: the raw cap before any parse, then JSON data only (finite numbers, plain objects, no cycle,
// depth ≤32) and ≤16 KiB UTF-8 as the host's own JSON. text: the payload is the string itself.
export function messagePayload(input: ComponentMessageInput) {
  if (typeof input?.data !== 'string' || (input.kind !== 'text' && input.kind !== 'json')) fail('component_invalid_value')
  if (Buffer.byteLength(input.data) > COMPONENT_MESSAGE_RAW_BYTES) fail('component_limit_exceeded')
  let value: unknown = input.data
  if (input.kind === 'json') {
    try {
      value = JSON.parse(input.data)
    } catch {
      fail('component_invalid_value')
    }
  }
  return exposeJson(value, COMPONENT_MESSAGE_PAYLOAD_BYTES)
}
// Labels only (identity is agentId), cut so the envelope stays bounded; never trusted for anything.
function sender(from: ComponentMessageSender): ComponentMessageSender {
  if (typeof from?.agentId !== 'string' || !from.agentId || typeof from.name !== 'string' || typeof from.provider !== 'string') fail('component_invalid_value')
  return { agentId: from.agentId.slice(0, 64), name: from.name.slice(0, 128), provider: from.provider.slice(0, 32) }
}
export class ComponentInbox {
  private instances = new Map<string, Window>()
  private agents = new Map<string, Window>()
  private pairs = new Map<string, Window>()
  constructor(private deps: {
    target: (instance: string) => ComponentMessageTarget | undefined
    now?: () => number
    id?: () => string
  }) {}
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  // The live connection with exactly this identity and kind; a reloaded card is a new instance (never redirected).
  private target(binding: ComponentBinding, kind: ComponentInstanceKind) {
    const target = this.deps.target(binding.instance)
    const same = target && target.kind === kind && target.binding.workspaceId === binding.workspaceId && target.binding.nodeId === binding.nodeId &&
      target.binding.componentId === binding.componentId && target.binding.manifestHash === binding.manifestHash && target.binding.generation === binding.generation
    if (!same) fail('component_document_changed')
    return target
  }
  status(binding: ComponentBinding, kind: ComponentInstanceKind = 'card'): ComponentMessagesStatus {
    const target = this.target(binding, kind), declared = target.manifest.messages
    return { accepted: !!declared, listening: target.listening(), ...(declared?.description ? { description: declared.description } : {}) }
  }
  private swept = -Infinity
  private prune(map: Map<string, Window>, now: number) {
    for (const [key, value] of map) if (now - value.start >= 1000) map.delete(key)
  }
  private sweep(now: number) {
    if (now - this.swept < 1000) return
    this.swept = now
    for (const map of [this.pairs, this.instances, this.agents]) this.prune(map, now)
  }
  // The count in the current window, without creating anything.
  private used(map: Map<string, Window>, key: string, now: number) {
    const value = map.get(key)
    return value && now - value.start < 1000 ? value.count : 0
  }
  // Room for a new key: an existing one (even expired) is reused; a full map is pruned once, then refuses.
  private room(map: Map<string, Window>, key: string, now: number) {
    if (map.has(key) || map.size < COMPONENT_MESSAGE_COUNTERS) return true
    this.prune(map, now)
    return map.size < COMPONENT_MESSAGE_COUNTERS
  }
  private bump(map: Map<string, Window>, key: string, now: number) {
    const value = map.get(key)
    if (!value || now - value.start >= 1000) map.set(key, { start: now, count: 1 })
    else value.count++
  }
  // All three counters are checked (read only) before any is created or counted: a refused message costs nothing.
  private admit(agentId: string, instance: string) {
    const now = this.now()
    this.sweep(now)
    const pair = `${agentId}\u0000${instance}`
    if (this.used(this.pairs, pair, now) >= COMPONENT_MESSAGE_PAIR_RATE || this.used(this.instances, instance, now) >= COMPONENT_MESSAGE_INSTANCE_RATE ||
      this.used(this.agents, agentId, now) >= COMPONENT_MESSAGE_AGENT_RATE) fail('component_limit_exceeded')
    if (!this.room(this.pairs, pair, now) || !this.room(this.agents, agentId, now) || !this.room(this.instances, instance, now)) fail('component_limit_exceeded')
    this.bump(this.pairs, pair, now)
    this.bump(this.instances, instance, now)
    this.bump(this.agents, agentId, now)
  }
  send(binding: ComponentBinding, kind: ComponentInstanceKind, from: ComponentMessageSender, input: ComponentMessageInput): { delivered: true, id: string } {
    const target = this.target(binding, kind)
    if (!target.manifest.messages) fail('component_not_accepting')
    if (!target.listening()) fail('component_not_listening')
    const label = sender(from)
    const { json } = messagePayload(input)
    this.admit(label.agentId, binding.instance)
    // The host's own copy (parsed from its JSON), nested under payload: nothing of it reaches the envelope's fields.
    const envelope: ComponentMessageEnvelope = { id: (this.deps.id ?? randomUUID)(), from: label, at: this.now(), payload: JSON.parse(json) as unknown }
    target.post(envelope)
    return { delivered: true, id: envelope.id }
  }
  // The instance's connection ended (detach): its counters go; an agent's own window expires by itself.
  forget(instance: string) {
    this.instances.delete(instance)
    for (const key of this.pairs.keys()) if (key.endsWith(`\u0000${instance}`)) this.pairs.delete(key)
  }
  // For tests and diagnostics: how many counters are held (never their keys' payloads, which are never kept).
  size() {
    return { instances: this.instances.size, agents: this.agents.size, pairs: this.pairs.size }
  }
}
