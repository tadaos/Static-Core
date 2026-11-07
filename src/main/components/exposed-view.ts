import { COMPONENT_EXPOSED_VIEW_BYTES, type ComponentBinding, type ComponentExpose, type ComponentExposedKey, type ComponentExposedView } from '../../../packages/protocol/components'
import type { Layout } from '../../../packages/protocol'
import type { ComponentInstanceKind } from './bridge'
import type { ComponentExposedSnapshot } from './exposed'

// v1.2 §13, the user's view of what an instance exposes (plan decision 8): the card's dialog and the studio's preview
// panel. Never logged, never sent to anyone but the open dialog or the studio (components.ts).

// A value's pretty JSON, cut at COMPONENT_EXPOSED_VIEW_BYTES of UTF-8 on a character boundary.
export function exposedText(value: unknown) {
  const text = JSON.stringify(value, null, 2)
  const bytes = Buffer.from(text)
  if (bytes.length <= COMPONENT_EXPOSED_VIEW_BYTES) return { text, truncated: false }
  let end = COMPONENT_EXPOSED_VIEW_BYTES
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true }
}
// The declared keys first (in the manifest's order, a declared one without a value shows as not set), then the
// undeclared ones the instance published.
export function exposedKeys(exposes: readonly ComponentExpose[], snapshot: Pick<ComponentExposedSnapshot, 'values'>): ComponentExposedKey[] {
  const declared = new Map(exposes.map(expose => [expose.key, expose]))
  return [...new Set([...declared.keys(), ...Object.keys(snapshot.values)])].map(key => {
    const doc = declared.get(key), value = Object.hasOwn(snapshot.values, key) ? snapshot.values[key] : undefined
    const shown = value ? exposedText(value.value) : undefined
    return {
      key, label: doc?.label ?? null, description: doc?.description ?? null, declared: !!doc,
      bytes: value?.bytes ?? null, updatedAt: value?.updatedAt ?? null, value: shown?.text ?? null, truncated: shown?.truncated ?? false
    }
  })
}
// Quem lê: the terminal cards linked to the component's node by an edge of the layout (the agents in them read it,
// decision 5), with their current names.
export function exposedReaders(layout: Pick<Layout, 'nodes' | 'edges'>, nodeId: string) {
  const linked = new Set(layout.edges.flatMap(edge => edge.source === nodeId ? [edge.target] : edge.target === nodeId ? [edge.source] : []))
  return layout.nodes.filter(each => each.type === 'terminal' && linked.has(each.id)).map(each => ({ nodeId: each.id, title: typeof each.data.title === 'string' ? each.data.title : '' }))
}
type Target = { workspaceId: string, nodeId: string }
type Timers = Parameters<typeof throttled>[2]
// The card dialog's Exposto (decision 8): one watched node at a time (the open dialog's), set by get and cleared by
// unwatch. Its new view is sent at most twice a second when its instance's exposed state changes or when its
// workspace's layout is saved (an edge added or removed, a terminal renamed: Quem lê), never for another node and
// never while nothing is watched. No polling: the view is rebuilt only when it is sent.
export class ExposedCardWatch {
  private watching?: Target
  private push: ReturnType<typeof throttled>
  constructor(private deps: { view(target: Target): ComponentExposedView, send(view: ComponentExposedView): void, timers?: Timers }) {
    this.push = throttled(() => {
      if (!this.watching) return
      let view: ComponentExposedView
      try { view = this.deps.view(this.watching) } catch { return }
      this.deps.send(view)
    }, 500, deps.timers)
  }
  get(target: Target) {
    const view = this.deps.view(target)
    this.watching = { workspaceId: view.workspaceId, nodeId: view.nodeId }
    return view
  }
  unwatch() {
    this.watching = undefined
    this.push.cancel()
  }
  exposedChanged(binding: Pick<ComponentBinding, 'workspaceId' | 'nodeId'>, kind: ComponentInstanceKind) {
    if (kind === 'card' && this.watching?.workspaceId === binding.workspaceId && this.watching.nodeId === binding.nodeId) this.push.trigger()
  }
  layoutSaved(workspaceId: string) {
    if (this.watching?.workspaceId === workspaceId) this.push.trigger()
  }
}
// At most one run per interval (2/s by default), the last change always delivered: the first change runs at once, the
// ones within the interval run once at its end. run reads the state when it runs, so what goes out is the newest.
export function throttled(run: () => void, interval = 500, deps: { now?: () => number, setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout } = {}) {
  const now = deps.now ?? Date.now, set = deps.setTimeout ?? setTimeout, clear = deps.clearTimeout ?? clearTimeout
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  const fire = () => { timer = undefined; last = now(); run() }
  return {
    trigger() {
      if (timer !== undefined) return
      const wait = last + interval - now()
      if (wait <= 0) fire()
      else timer = set(fire, wait)
    },
    cancel() {
      if (timer !== undefined) clear(timer)
      timer = undefined
    }
  }
}
