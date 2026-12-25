import { randomUUID } from 'node:crypto'
import { statSync, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { LIMIT_REACHED, inspectItem, openFile, readText } from './paths'
import { cleanName, nameError, nameKey, uniqueName, type CanvasNode, type Layout } from '../../../packages/protocol'
import { SHOWCASE_MAX_ITEMS, ShowcaseFeedbackInput, ShowcaseShowInput, type ShowcaseFeedbackResult, type ShowcaseItem, type ShowcaseItemChanged,
  type ShowcaseItemRef, type ShowcaseRef, type ShowcaseShowResult, type ShowcaseShownInput, type ShowcaseState, type ShowcaseTargets } from '../../../packages/protocol/showcase'
import type { Dispatcher } from '../dispatcher'
import type { Requests } from '../requests'
import type { ManagedSession, SessionRegistry } from '../session-registry'
import type { Store } from '../store'

const WIDTH = 720, HEIGHT = 560, CHECK_MS = 2000
type Row = { items: ShowcaseItem[]; chosen: string | null; agent: string }
type Dependencies = {
  store: Store
  registry: Pick<SessionRegistry, 'get' | 'engineSession'>
  requests: Pick<Requests, 'connected' | 'get' | 'linkActivity'>
  dispatcher: Pick<Dispatcher, 'showcaseDispatch' | 'componentDispatchState'>
  // The folder the conversation works in: its worktree, else the project's.
  folder(session: ManagedSession): string
  changed(state: ShowcaseState): void
  itemChanged(change: ShowcaseItemChanged): void
  // The items of a card changed or it is gone (keep: the ids that stay): a view of another item ends.
  prune(ref: ShowcaseRef, keep: string[]): void
}
export const showcaseKey = (ref: ShowcaseRef) => `${ref.workspaceId}:${ref.nodeId}`
const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim()
const titleOf = (layout: Layout, nodeId: string) => String(layout.nodes.find(node => node.id === nodeId)?.data.title ?? '')

// Contrato 6.11: the Vitrine cards. Only an agent makes one (showcase.show), the edge to its card is the permission, and
// the items live in their own table, so a layout save never changes them.
export class Showcases {
  private seq = 0
  private lastShown = new Map<string, string>()
  private watched = new Map<string, { ref: ShowcaseItemRef; path: string; signature: string | undefined }>()
  private timer?: NodeJS.Timeout
  private checking = false
  private stop: () => void
  constructor(private deps: Dependencies) {
    // A card that left the layout (the person removed it) leaves nothing behind.
    this.stop = deps.store.onLayoutSaved(id => { try { this.follow(id) } catch (error) { console.error('staticCore: showcases not pruned', error) } })
  }
  close() { this.stop(); clearInterval(this.timer); this.watched.clear() }

  private read(ref: ShowcaseRef): Row | undefined {
    const row = this.deps.store.db.prepare('SELECT items,chosen,agent_id FROM showcases WHERE workspace_id=? AND node_id=?').get(ref.workspaceId, ref.nodeId) as { items: string; chosen: string | null; agent_id: string } | undefined
    return row && { items: JSON.parse(row.items) as ShowcaseItem[], chosen: row.chosen, agent: row.agent_id }
  }
  private write(ref: ShowcaseRef, row: Row) {
    this.deps.store.db.prepare('INSERT INTO showcases(workspace_id,node_id,items,chosen,agent_id) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,node_id) DO UPDATE SET items=excluded.items,chosen=excluded.chosen,agent_id=excluded.agent_id')
      .run(ref.workspaceId, ref.nodeId, JSON.stringify(row.items), row.chosen, row.agent)
  }
  private layout(workspaceId: string): Layout | undefined {
    try { const { closed, layout } = this.deps.store.workspace(workspaceId); return closed ? undefined : layout } catch { return undefined }
  }
  // Of a card in an open project; undefined for anything else.
  private card(ref: ShowcaseRef) {
    const layout = this.layout(ref.workspaceId), row = layout?.nodes.some(node => node.id === ref.nodeId && node.type === 'showcase') ? this.read(ref) : undefined
    return row && { layout: layout!, row }
  }
  state({ workspaceId, nodeId }: ShowcaseRef): ShowcaseState | null {
    const row = this.card({ workspaceId, nodeId })?.row
    if (!row) return null
    const shown = this.lastShown.get(showcaseKey({ workspaceId, nodeId }))
    return { workspaceId, nodeId, seq: ++this.seq, items: row.items, chosen: row.chosen, shown: row.items.some(item => item.id === shown) ? shown! : null }
  }
  item(ref: ShowcaseItemRef): ShowcaseItem | undefined { return this.card(ref)?.row.items.find(item => item.id === ref.itemId) }
  private required(ref: ShowcaseItemRef): ShowcaseItem {
    const item = this.item(ref)
    if (!item) throw new Error('showcase_not_found')
    return item
  }
  private publish(ref: ShowcaseRef) { const state = this.state(ref); if (state) this.deps.changed(state) }

  // The showcases linked to an agent's card, for its list tool.
  private linked(session: ManagedSession) {
    return (this.layout(session.workspaceId)?.nodes ?? []).filter(node => node.type === 'showcase' && this.deps.requests.connected(session.id, node.id))
  }
  summary(session: ManagedSession) {
    return this.linked(session).flatMap(({ id, data: { title } }) => {
      const row = this.read({ workspaceId: session.workspaceId, nodeId: id }), chosen = row?.items.find(item => item.id === row.chosen)
      return row ? [{ id, nodeId: id, title, type: 'showcase', state: 'available', items: row.items.length, chosen: chosen ? { title: chosen.title, path: chosen.path } : null }] : []
    })
  }

  async show(session: ManagedSession, input: unknown): Promise<ShowcaseShowResult> {
    const wanted = ShowcaseShowInput.parse(input), { workspaceId } = session, { store, requests } = this.deps
    const folder = this.deps.folder(session), roots = [folder, store.workspace(workspaceId).cwd]
    const found = await Promise.all(wanted.items.map(async item => {
      try { return { item, file: await inspectItem(item.path, folder, roots) } } catch (error) { return { item, error: error instanceof Error ? error.message : 'Not readable' } }
    }))
    // From here on nothing waits: the card, its edges and the items are read and written together.
    const layout = this.layout(workspaceId), caller = layout?.nodes.find(node => node.type === 'agent' && node.id === session.engineNode)
    if (!session.active || !layout || !caller) throw new Error('Your card is not on the canvas')
    const key = nameKey(wanted.name ?? ''), known = wanted.name === undefined ? undefined : this.linked(session).find(node => node.id === wanted.name || nameKey(String(node.data.title)) === key)
    const before = known && this.read({ workspaceId, nodeId: known.id }), byPath = new Map(before?.items.map(item => [item.path, item]))
    const items = wanted.mode === 'append' ? [...before?.items ?? []] : []
    const results = found.map(({ item, file, error }): ShowcaseShowResult['items'][number] => {
      if (!file) return { path: item.path, error: error! }
      const at = items.findIndex(each => each.path === file.path), old = byPath.get(file.path)
      if (at < 0 && items.length >= SHOWCASE_MAX_ITEMS) return { path: item.path, error: LIMIT_REACHED }
      const note = item.note?.replace(/[^\P{Cc}\n]+/gu, ' ').trim()
      const shown: ShowcaseItem = { id: items[at]?.id ?? old?.id ?? randomUUID(), title: oneLine(item.title ?? '') || old?.title || file.name.slice(0, 200), kind: file.kind, path: file.path, ...(note ? { note } : {}) }
      if (at < 0) items.push(shown); else items[at] = shown
      return { path: file.path, id: shown.id, title: shown.title, kind: shown.kind }
    })
    if (results.every(result => 'error' in result)) throw new Error(`Nothing was shown. ${results.map(result => 'error' in result ? `${JSON.stringify(result.path)}: ${result.error}` : '').join('; ')}`)
    const row: Row = { items, chosen: items.some(item => item.id === before?.chosen) ? before!.chosen : null, agent: session.id }
    const node = known ?? this.create(layout, caller, workspaceId, wanted.name, row), ref = { workspaceId, nodeId: node.id }
    if (known) {
      this.write(ref, row)
      this.deps.prune(ref, items.map(item => item.id))
      this.publish(ref)
      // The item on screen may be the same file with other content, or a page whose own files changed.
      const watched = this.watched.get(showcaseKey(ref))
      if (watched && !items.some(item => item.id === watched.ref.itemId)) this.unwatch(ref)
      else if (watched) {
        // The view reloads now: the next check must not find the same change and reload it again.
        watched.signature = signatureNow(watched.path)
        this.deps.itemChanged({ ...watched.ref, missing: watched.signature === 'missing' })
      }
    }
    requests.linkActivity?.(session.id, node.id)
    return { name: String(node.data.title), nodeId: node.id, created: !known, total: items.length, items: results }
  }
  // Beside the agent's card and linked to it, as a note it creates; node and items in one transaction.
  private create(layout: Layout, caller: CanvasNode, workspaceId: string, name: string | undefined, row: Row): CanvasNode {
    const { store } = this.deps
    if (layout.nodes.length >= 100) throw new Error('Workspace has too many cards')
    const asked = [...cleanName(name ?? '')].slice(0, 80).join('').trim()
    const title = uniqueName(nameError(asked) ? 'Vitrine' : asked, layout.nodes.map(node => String(node.data.title)))
    const node: CanvasNode = { id: randomUUID(), type: 'showcase', schemaVersion: 1, position: { x: caller.position.x + (caller.width ?? 480) + 40, y: caller.position.y }, width: WIDTH, height: HEIGHT, data: { title } }
    const edges = [{ id: randomUUID(), source: caller.id, target: node.id }]
    this.transaction(() => {
      this.write({ workspaceId, nodeId: node.id }, row)
      store.saveLayout(workspaceId, { ...layout, nodes: [...layout.nodes, node], edges: [...layout.edges, ...edges] }, false)
    })
    store.publishLayout(workspaceId)
    store.announceCard({ workspaceId, added: { node, edges } })
    return node
  }
  private transaction(work: () => void) {
    this.deps.store.db.exec('BEGIN IMMEDIATE')
    try { work(); this.deps.store.db.exec('COMMIT') } catch (error) { this.deps.store.db.exec('ROLLBACK'); throw error }
  }

  // The conversation a card would answer for: the one that filled the showcase last, while it is on that card, else the
  // one the card shows.
  private answering({ layout, row }: { layout: Layout; row: Row }, ref: ShowcaseRef) {
    let caller: ManagedSession | undefined
    try { const session = this.deps.registry.get(row.agent); if (session.active && session.workspaceId === ref.workspaceId) caller = session } catch { /* Not in this run. */ }
    return layout.nodes.flatMap(node => {
      const session = node.type !== 'agent' ? undefined : caller?.engineNode === node.id ? caller : this.deps.registry.engineSession(ref.workspaceId, node.id)
      return session && this.deps.requests.connected(ref.nodeId, session.id) ? [{ nodeId: node.id, name: String(node.data.title), session, last: session === caller }] : []
    })
  }
  targets(ref: ShowcaseRef): ShowcaseTargets {
    const card = this.card(ref)
    if (!card) throw new Error('showcase_not_found')
    const targets = this.answering(card, ref)
    const preferred = targets.find(target => target.last) ?? (targets.length === 1 ? targets[0] : undefined)
    return { targets: targets.map(({ nodeId, name }) => ({ nodeId, name })), preferred: preferred?.nodeId ?? null }
  }
  async feedback(raw: unknown): Promise<ShowcaseFeedbackResult> {
    const { workspaceId, nodeId, itemId, choose, comment, target: picked } = ShowcaseFeedbackInput.parse(raw), ref = { workspaceId, nodeId }
    const card = this.card(ref), index = card?.row.items.findIndex(item => item.id === itemId) ?? -1
    if (!card || index < 0) throw new Error('showcase_not_found')
    const all = this.answering(card, ref), to = picked ?? this.targets(ref).preferred, target = all.find(each => each.nodeId === to)
    if (!target) throw new Error(all.length && !picked ? 'showcase_target_required' : 'showcase_no_agent')
    const body = feedbackText(titleOf(card.layout, nodeId), card.row.items, index, choose, comment)
    const { requestId, done } = this.deps.dispatcher.showcaseDispatch(workspaceId, nodeId, target.session.id, body)
    if (choose) { this.write(ref, { ...card.row, chosen: itemId }); this.publish(ref) }
    await done
    const state = this.deps.dispatcher.componentDispatchState(requestId)
    return { status: state === 'pending' ? 'uncertain' : state, reason: state === 'delivered' ? null : this.deps.requests.get(requestId).reason }
  }

  async readText(ref: ShowcaseItemRef): Promise<string> {
    const item = this.required(ref)
    if (item.kind !== 'markdown' && item.kind !== 'text') throw new Error('showcase_not_text')
    return readText(item.path)
  }
  // The item's path for the system's file manager, checked as when it is read.
  async revealPath(ref: ShowcaseItemRef): Promise<string> {
    const { path } = this.required(ref)
    await (await openFile(path, Infinity)).handle.close()
    return path
  }

  // Which item is on screen: its file is looked at every 2 s, and no other.
  async shown({ workspaceId, nodeId, itemId }: ShowcaseShownInput): Promise<void> {
    const ref = { workspaceId, nodeId }, key = showcaseKey(ref)
    if (!itemId) return this.unwatch(ref)
    const { path } = this.required({ ...ref, itemId }), entry = { ref: { ...ref, itemId }, path, signature: undefined as string | undefined }
    this.lastShown.set(key, itemId)
    this.watched.set(key, entry)
    this.timer ??= setInterval(() => void this.check(), CHECK_MS).unref()
    const first = await signature(path)
    entry.signature ??= first
  }
  private unwatch(ref: ShowcaseRef) {
    this.watched.delete(showcaseKey(ref))
    if (!this.watched.size) { clearInterval(this.timer); this.timer = undefined }
  }
  // A reloaded window shows nothing yet.
  unwatchAll() { for (const { ref } of [...this.watched.values()]) this.unwatch(ref) }
  async check(): Promise<void> {
    if (this.checking) return
    this.checking = true
    try {
      for (const [key, entry] of [...this.watched]) {
        const before = entry.signature, now = await signature(entry.path)
        // Another signature than before: show() told of the change while the file was looked at.
        if (this.watched.get(key) !== entry || before === undefined || entry.signature !== before || before === now) continue
        entry.signature = now
        this.deps.itemChanged({ ...entry.ref, missing: now === 'missing' })
      }
    } finally { this.checking = false }
  }

  remove(ref: ShowcaseRef): void {
    const card = this.card(ref)
    if (!card) throw new Error('showcase_not_found')
    const { workspaceId, nodeId } = ref, { layout } = card
    // The row goes with the node, once the saved layout has no such card (follow).
    this.deps.store.saveLayout(workspaceId, { ...layout, nodes: layout.nodes.filter(node => node.id !== nodeId), edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) })
    this.deps.store.announceCard({ workspaceId, removed: nodeId })
  }
  // A project closed or about to be removed: nothing of it is on screen. Its items stay until its removal (the table's cascade).
  closeWorkspace(workspaceId: string): void { for (const nodeId of this.ids(workspaceId)) this.drop({ workspaceId, nodeId }) }
  private ids(workspaceId: string) { return (this.deps.store.db.prepare('SELECT node_id FROM showcases WHERE workspace_id=?').all(workspaceId) as { node_id: string }[]).map(row => row.node_id) }
  private drop(ref: ShowcaseRef) { this.unwatch(ref); this.lastShown.delete(showcaseKey(ref)); this.deps.prune(ref, []) }
  private follow(workspaceId: string) {
    const ids = this.ids(workspaceId)
    if (!ids.length) return
    const present = new Set(this.deps.store.workspace(workspaceId).layout.nodes.filter(node => node.type === 'showcase').map(node => node.id))
    for (const nodeId of ids) {
      if (present.has(nodeId)) continue
      this.deps.store.db.prepare('DELETE FROM showcases WHERE workspace_id=? AND node_id=?').run(workspaceId, nodeId)
      this.drop({ workspaceId, nodeId })
    }
  }
}

const signed = (info: Stats) => `${info.size}:${info.mtimeMs}`
const signature = (path: string) => stat(path).then(signed, () => 'missing')
const signatureNow = (path: string) => { try { return signed(statSync(path)) } catch { return 'missing' } }

// What the agent reads; written here, never by the renderer. Names and titles are quoted: an agent gave them.
export function feedbackText(showcase: string, items: ShowcaseItem[], index: number, choose: boolean, comment: string): string {
  const item = items[index]
  return [
    `Resposta da pessoa no card de Vitrine ${JSON.stringify(oneLine(showcase))}.`,
    `Item ${index + 1} de ${items.length}: ${JSON.stringify(item.title)}`,
    `Caminho: ${item.path}`,
    ...(choose ? ['A pessoa escolheu este item.'] : []),
    ...(comment ? ['', 'Comentário da pessoa sobre este item:', comment.replace(/\r\n?/g, '\n')] : [])
  ].join('\n')
}

// A layout save (contrato 6.11): a showcase is made only by showcase.show, so one main does not have is left out, and the
// data of one it has is the saved one. Leaving one out of a save removes it, as a note.
export function reconcileShowcases(saved: Layout, incoming: Layout): Layout {
  const known = new Map(saved.nodes.filter(node => node.type === 'showcase').map(node => [node.id, node]))
  const nodes = incoming.nodes.flatMap(node => {
    const showcase = known.get(node.id)
    return showcase ? [{ ...node, type: showcase.type, data: showcase.data }] : node.type === 'showcase' ? [] : [node]
  })
  const kept = new Set(nodes.map(node => node.id))
  return nodes.length === incoming.nodes.length ? { ...incoming, nodes } : { ...incoming, nodes, edges: incoming.edges.filter(edge => kept.has(edge.source) && kept.has(edge.target)) }
}
