import {
  COMPONENT_EXPOSED_VIEW_BYTES, COMPONENT_MESSAGE_SEEN_BYTES, COMPONENT_MESSAGE_SEEN_LIMIT, type ComponentBinding, type ComponentCardNodeSummary, type ComponentCardSummary, type ComponentExpose, type ComponentExposedKey,
  type ComponentExposedView, type ComponentMessageSeen, type ComponentMessageSender, type ComponentMessagesSeen
} from '../../../packages/protocol/components'
import type { Layout } from '../../../packages/protocol'
import { createHash } from 'node:crypto'
import type { ComponentInstanceKind } from './bridge'
import type { ComponentExposedSnapshot } from './exposed'

// v1.2 §13, the user's view of what an instance exposes (plan decision 8): the card's dialog and the studio's preview
// panel. Never logged, never sent to anyone but the open dialog or the studio (components.ts).

// A value's pretty JSON, cut at COMPONENT_EXPOSED_VIEW_BYTES of UTF-8 on a character boundary.
export function exposedText(value: unknown) {
  return cutText(JSON.stringify(value, null, 2), COMPONENT_EXPOSED_VIEW_BYTES)
}
// text cut at limit bytes of UTF-8 on a character boundary.
export function cutText(text: string, limit: number) {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return { text, truncated: false }
  let end = limit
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
// The cards of the given types linked to a node by an edge of the layout, with their current names.
function linkedCards(layout: Pick<Layout, 'nodes' | 'edges'>, nodeId: string, types: readonly string[]) {
  const linked = new Set(layout.edges.flatMap(edge => edge.source === nodeId ? [edge.target] : edge.target === nodeId ? [edge.source] : []))
  return layout.nodes.filter(each => types.includes(each.type) && linked.has(each.id)).map(each => ({ nodeId: each.id, title: typeof each.data.title === 'string' ? each.data.title : '' }))
}
// Quem lê: the terminal and agent cards linked to the component's node (the agents in them read it, decision 5;
// contrato 6.7 for the agent cards).
export function exposedReaders(layout: Pick<Layout, 'nodes' | 'edges'>, nodeId: string) { return linkedCards(layout, nodeId, ['terminal', 'agent']) }
const linkedTerminals = (layout: Pick<Layout, 'nodes' | 'edges'>, nodeId: string) => linkedCards(layout, nodeId, ['terminal'])
// v2 V5 (§6.4 §23): the dispatch targets of a card instance: terminal cards linked to its node with a live agent
// (status answers that card's agent or throws), each with an id opaque to the component (bound to the instance).
export function dispatchTargets(layout: Pick<Layout, 'nodes' | 'edges'>, binding: Pick<ComponentBinding, 'instance' | 'nodeId'>, status: (sessionId: string) => { state: string, agent: { id: string } | null }) {
  return linkedTerminals(layout, binding.nodeId).flatMap(reader => {
    const sessionId = layout.nodes.find(node => node.id === reader.nodeId)?.data.sessionId
    if (typeof sessionId !== 'string') return []
    let current: ReturnType<typeof status>
    try { current = status(sessionId) } catch { return [] }
    if (!current.agent) return []
    const id = createHash('sha256').update(`${binding.instance}:${reader.nodeId}`).digest('hex').slice(0, 24)
    const state: 'idle' | 'busy' | 'unknown' = current.state === 'idle' || current.state === 'busy' ? current.state : 'unknown'
    return [{ id, nodeId: reader.nodeId, label: (reader.title || 'Terminal').slice(0, 80), agentId: current.agent.id, state }]
  })
}
// GT2 (§6.4 §25.12): the terminal cards linked to the node by an edge (any terminal, with or without an agent) and the
// agent cards (their worktree, contrato 6.8), and the cwd each one starts in: effective(data.cwd, workspace cwd) is presets.effectiveCwd (the card's main-owned
// cwd when it is an existing absolute folder, else the workspace's). Never the shell's later `cd`.
export function gitTerminals(layout: Pick<Layout, 'nodes' | 'edges'>, nodeId: string, workspaceCwd: string, effective: (cwd: unknown, workspaceCwd: string) => string) {
  return exposedReaders(layout, nodeId).map(reader => {
    const node = layout.nodes.find(each => each.id === reader.nodeId)
    return { nodeId: reader.nodeId, label: (reader.title || 'Terminal').slice(0, 80), cwd: effective(node?.data.cwd, workspaceCwd) }
  })
}
// v2 V6 (§6.4 §24): the notes linked to a card instance's node by an edge, with an opaque id bound to the instance.
export function linkedNotes(layout: Pick<Layout, 'nodes' | 'edges'>, binding: Pick<ComponentBinding, 'instance' | 'nodeId'>) {
  const linked = new Set(layout.edges.flatMap(edge => edge.source === binding.nodeId ? [edge.target] : edge.target === binding.nodeId ? [edge.source] : []))
  return layout.nodes.filter(node => node.type === 'note' && linked.has(node.id)).map(node => ({
    id: createHash('sha256').update(`note:${binding.instance}:${node.id}`).digest('hex').slice(0, 24),
    nodeId: node.id, label: (typeof node.data.title === 'string' && node.data.title ? node.data.title : 'Nota').slice(0, 80)
  }))
}
// The note's text with the appended block at its end (a blank line before it when the note has text); never a
// replacement. undefined when the result would pass the note limit.
export const NOTE_LIMIT = 65536
export function appendedNote(content: string, text: string) {
  const joined = !content ? text : content + (content.endsWith('\n') ? '\n' : '\n\n') + text
  return joined.length > NOTE_LIMIT ? undefined : joined
}
// Appends under the note's revision CAS: read, join, save at that revision; a save that lost the race (the user's
// editor saved meanwhile) re-reads and joins again, up to 3 times. The existing content is always kept.
export function appendToNote(note: { read(): { content: string, revision: number } | undefined, save(content: string, revision: number): void }, text: string): 'appended' | 'full' | 'gone' {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = note.read()
    if (!current) return 'gone'
    const joined = appendedNote(current.content, text)
    if (joined === undefined) return 'full'
    try { note.save(joined, current.revision); return 'appended' } catch (error) { if (!/Conflito de revisão/.test(String((error as Error)?.message))) throw error }
  }
  throw new Error('component_note_busy')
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
// A1 (acabamentos, decision 1): the card indicator's summary of one workspace, every component node of its layout.
// live says what the node's current live card instance has (undefined: none): counts and a boolean, nothing else.
export function cardSummary(workspaceId: string, layout: Pick<Layout, 'nodes' | 'edges'>, live: (nodeId: string) => { keyCount: number, listening: boolean } | undefined): ComponentCardSummary {
  const nodes: Record<string, ComponentCardNodeSummary> = {}
  for (const each of layout.nodes) {
    if (each.type !== 'component') continue
    const now = live(each.id)
    nodes[each.id] = { keyCount: now?.keyCount ?? 0, readerCount: exposedReaders(layout, each.id).length, listening: now?.listening ?? false }
  }
  return { workspaceId, nodes }
}
// A1 (decision 1): a broadcast for the active workspace only, not a watch per card. activate sets it (the renderer's
// active workspace; null: none) and answers its full snapshot; then, at most twice a second, the whole map goes out
// again when that workspace's layout is saved (an edge, a card removed) or one of its card instances' exposed state or
// listener changes (opened, published, closed: a removed instance reads as none). Never for another workspace.
export class ComponentCardSummaries {
  private active?: string
  private push: ReturnType<typeof throttled>
  constructor(private deps: { summary(workspaceId: string): ComponentCardSummary, send(summary: ComponentCardSummary): void, timers?: Timers }) {
    this.push = throttled(() => {
      if (!this.active) return
      let summary: ComponentCardSummary
      try { summary = this.deps.summary(this.active) } catch { return }
      this.deps.send(summary)
    }, 500, deps.timers)
  }
  activate(workspaceId: string | null) {
    this.active = undefined
    this.push.cancel()
    if (workspaceId === null) return null
    const summary = this.deps.summary(workspaceId)
    this.active = workspaceId
    return summary
  }
  changed(workspaceId: string) {
    if (this.active === workspaceId) this.push.trigger()
  }
  instanceChanged(binding: Pick<ComponentBinding, 'workspaceId'>, kind: ComponentInstanceKind) {
    if (kind === 'card') this.changed(binding.workspaceId)
  }
  close() {
    this.active = undefined
    this.push.cancel()
  }
}
// v1.3 (plan decision 7), Mensagens recebidas: one watched node at a time (the open card dialog's, for as long as it is
// open). record runs for every message an agent's component.send passed the edge check with (delivered or refused);
// for the watched node only, its payload text is cut at 1 KiB right here, before anything keeps it, and the pending
// ones (at most the last 20) go out at most twice a second. Nothing is kept or sent while nothing is watched, and
// unwatch drops what was pending. Never logged.
export class ComponentMessageFeed {
  private watching?: Target
  private pending: ComponentMessageSeen[] = []
  private push: ReturnType<typeof throttled>
  constructor(private deps: { send(seen: ComponentMessagesSeen): void, now?: () => number, timers?: Timers }) {
    this.push = throttled(() => {
      if (!this.watching || !this.pending.length) return
      const items = this.pending
      this.pending = []
      this.deps.send({ ...this.watching, items })
    }, 500, deps.timers)
  }
  watch(target: Target) {
    if (this.watching?.workspaceId !== target.workspaceId || this.watching.nodeId !== target.nodeId) this.drop()
    this.watching = { workspaceId: target.workspaceId, nodeId: target.nodeId }
  }
  // Only the watch it names: a dialog closing late never ends the next one's.
  unwatch(target?: Target) {
    if (target && (this.watching?.workspaceId !== target.workspaceId || this.watching.nodeId !== target.nodeId)) return
    this.watching = undefined
    this.drop()
  }
  private drop() {
    this.pending = []
    this.push.cancel()
  }
  record(binding: Pick<ComponentBinding, 'workspaceId' | 'nodeId'>, from: ComponentMessageSender, input: { kind: 'text' | 'json', data: string }, outcome: { status: 'delivered' } | { status: 'refused', reason: string }) {
    if (this.watching?.workspaceId !== binding.workspaceId || this.watching.nodeId !== binding.nodeId) return
    const kind = input?.kind === 'json' ? 'json' : 'text'
    const shown = cutText(typeof input?.data === 'string' ? input.data : '', COMPONENT_MESSAGE_SEEN_BYTES)
    this.pending.push({
      agent: { name: String(from.name).slice(0, 128), provider: String(from.provider).slice(0, 32) }, at: (this.deps.now ?? Date.now)(), kind,
      payload: shown.text, truncated: shown.truncated, status: outcome.status, ...(outcome.status === 'refused' ? { reason: outcome.reason } : {})
    })
    if (this.pending.length > COMPONENT_MESSAGE_SEEN_LIMIT) this.pending.splice(0, this.pending.length - COMPONENT_MESSAGE_SEEN_LIMIT)
    this.push.trigger()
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
