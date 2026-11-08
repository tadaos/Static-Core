import {
  COMPONENT_EXPOSE_DEPTH, COMPONENT_EXPOSE_INSTANCE_BYTES, COMPONENT_EXPOSE_KEYS, COMPONENT_EXPOSE_RATE,
  COMPONENT_EXPOSE_VALUE_BYTES, COMPONENT_EXPOSE_WORKSPACE_BYTES, ComponentExposeKey, type ComponentBinding
} from '../../../packages/protocol/components'
import type { ComponentInstanceKind } from './bridge'

// v1.2 (§6.4 §13): what a live instance published with staticcore.expose, in memory only, per bridge instance. The
// publisher is only the authenticated connection (the router's); a state is opened on attach and dropped on detach,
// so a reload, navigation, destruction or package change starts empty and a late message of an old connection finds
// nothing to write into. Removing an edge does not touch it. Values are kept as the host's own JSON text (never the
// iframe's object) and never logged.
type Entry = { json: string, bytes: number, updatedAt: number, revision: number }
type Op = { kind: 'set', json: string, bytes: number } | { kind: 'remove' }
type State = {
  binding: ComponentBinding
  kind: ComponentInstanceKind
  entries: Map<string, Entry>
  bytes: number
  revision: number
  // Over COMPONENT_EXPOSE_RATE updates in the current second, an update is dropped (no error, no queue): the last
  // applied value stays. Nothing is ever retained beyond the applied entries, so the limits bound the memory.
  window: number
  count: number
}
export type ComponentExposedSnapshot = {
  binding: ComponentBinding
  kind: ComponentInstanceKind
  revision: number
  values: Record<string, { value: unknown, bytes: number, updatedAt: number, revision: number }>
}
export type ComponentExposeResult = { key: string, bytes: number, revision: number, dropped?: true }

function fail(code: 'component_invalid_key' | 'component_invalid_value' | 'component_limit_exceeded' | 'component_document_changed'): never {
  throw new Error(code)
}
// Only JSON data: null, booleans, strings, finite numbers, arrays and plain objects (any realm), no cycle, at most
// COMPONENT_EXPOSE_DEPTH nested containers. Returns the host's JSON text and its UTF-8 size (at most max: a message's
// payload has its own, smaller cap).
export function exposeJson(value: unknown, max = COMPONENT_EXPOSE_VALUE_BYTES) {
  const stack: object[] = []
  const walk = (item: unknown, depth: number) => {
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('component_invalid_value')
      return
    }
    if (typeof item !== 'object') fail('component_invalid_value')
    if (depth + 1 > COMPONENT_EXPOSE_DEPTH || stack.includes(item)) fail('component_invalid_value')
    if (!Array.isArray(item)) {
      const proto = Object.getPrototypeOf(item)
      if (Object.prototype.toString.call(item) !== '[object Object]' || proto !== null && Object.getPrototypeOf(proto) !== null) fail('component_invalid_value')
    }
    stack.push(item)
    for (const child of Array.isArray(item) ? item : Object.values(item)) walk(child, depth + 1)
    stack.pop()
  }
  if (value === undefined) fail('component_invalid_value')
  walk(value, 0)
  let json: string
  try {
    json = JSON.stringify(value)
  } catch {
    fail('component_invalid_value')
  }
  const bytes = Buffer.byteLength(json)
  if (bytes > max) fail('component_limit_exceeded')
  return { json, bytes }
}
export class ComponentExposed {
  private states = new Map<string, State>()
  constructor(private deps: {
    now?: () => number
    // An instance's exposed state changed (opened, applied update, removal or closed). Never carries values.
    changed?: (binding: ComponentBinding, kind: ComponentInstanceKind) => void
  } = {}) {}
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  // A new authenticated connection: always an empty state (a recreated card never inherits).
  open(binding: ComponentBinding, kind: ComponentInstanceKind) {
    this.close(binding.instance)
    this.states.set(binding.instance, { binding, kind, entries: new Map(), bytes: 0, revision: 0, window: this.now(), count: 0 })
    this.deps.changed?.(binding, kind)
  }
  close(instance: string) {
    const state = this.states.get(instance)
    if (!state) return
    this.states.delete(instance)
    this.deps.changed?.(state.binding, state.kind)
  }
  private state(binding: ComponentBinding) {
    const state = this.states.get(binding.instance)
    if (!state || state.binding.generation !== binding.generation || state.binding.nodeId !== binding.nodeId || state.binding.workspaceId !== binding.workspaceId) fail('component_document_changed')
    return state
  }
  private key(key: unknown) {
    if (!ComponentExposeKey.safeParse(key).success) fail('component_invalid_key')
    return key as string
  }
  // Every limit, against the current state; a rejected update leaves the whole state as it was.
  private fits(state: State, key: string, op: Op) {
    if (op.kind === 'remove') return
    const old = state.entries.get(key)
    if (!old && state.entries.size >= COMPONENT_EXPOSE_KEYS) fail('component_limit_exceeded')
    const delta = op.bytes - (old?.bytes ?? 0)
    if (state.bytes + delta > COMPONENT_EXPOSE_INSTANCE_BYTES) fail('component_limit_exceeded')
    let workspace = 0
    for (const value of this.states.values()) if (value.binding.workspaceId === state.binding.workspaceId) workspace += value.bytes
    if (workspace + delta > COMPONENT_EXPOSE_WORKSPACE_BYTES) fail('component_limit_exceeded')
  }
  // Limits first (an over-limit update is an error even when the rate would drop it), then the rate: past
  // COMPONENT_EXPOSE_RATE in this second the update is dropped and the state stays exactly as it was.
  private update(state: State, key: string, op: Op): { applied: boolean } {
    this.fits(state, key, op)
    if (this.now() - state.window >= 1000) {
      state.window = this.now()
      state.count = 0
    }
    if (state.count >= COMPONENT_EXPOSE_RATE) return { applied: false }
    state.count++
    const old = state.entries.get(key)
    if (op.kind === 'remove' && !old) return { applied: true }
    state.revision++
    state.bytes -= old?.bytes ?? 0
    if (op.kind === 'remove') state.entries.delete(key)
    else {
      state.entries.set(key, { json: op.json, bytes: op.bytes, updatedAt: this.now(), revision: state.revision })
      state.bytes += op.bytes
    }
    this.deps.changed?.(state.binding, state.kind)
    return { applied: true }
  }
  expose(binding: ComponentBinding, key: unknown, value: unknown): ComponentExposeResult {
    const state = this.state(binding)
    const name = this.key(key)
    const { json, bytes } = exposeJson(value)
    const { applied } = this.update(state, name, { kind: 'set', json, bytes })
    return { key: name, bytes, revision: state.revision, ...(applied ? {} : { dropped: true as const }) }
  }
  unexpose(binding: ComponentBinding, key: unknown) {
    const state = this.state(binding)
    const name = this.key(key)
    const { applied } = this.update(state, name, { kind: 'remove' })
    return { key: name, revision: state.revision, ...(applied ? {} : { dropped: true as const }) }
  }
  // Metadata only, never values (the component's own view).
  list(binding: ComponentBinding) {
    const state = this.state(binding)
    return [...state.entries].map(([key, entry]) => ({ key, bytes: entry.bytes, updatedAt: entry.updatedAt, revision: entry.revision }))
  }
  // One consistent copy of an instance's state (fresh values parsed from the host's JSON), or undefined once gone.
  snapshot(instance: string): ComponentExposedSnapshot | undefined {
    const state = this.states.get(instance)
    if (!state) return
    const values = Object.fromEntries([...state.entries].map(([key, entry]) => [key, { value: JSON.parse(entry.json) as unknown, bytes: entry.bytes, updatedAt: entry.updatedAt, revision: entry.revision }]))
    return { binding: state.binding, kind: state.kind, revision: state.revision, values }
  }
  // A1 (card indicator): how many values an instance publishes, without reading them.
  count(instance: string) {
    const state = this.states.get(instance)
    return state ? { binding: state.binding, kind: state.kind, keys: state.entries.size } : undefined
  }
  // The open instances (bindings only); readers filter by kind (agents never see a preview).
  instances(kind?: ComponentInstanceKind) {
    return [...this.states.values()].filter(state => kind === undefined || state.kind === kind).map(state => ({ binding: state.binding, kind: state.kind, revision: state.revision, keys: state.entries.size, bytes: state.bytes }))
  }
}
