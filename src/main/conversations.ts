import { randomUUID } from 'node:crypto'
import type { ConversationRecord } from 'staticrelay/protocol'
import { uniqueName, type CanvasNode, type CardArea } from '../../packages/protocol'
import { ConversationPatch, ConversationTitle, MAX_CARD_CONVERSATIONS, MAX_WORKSPACE_CONVERSATIONS, agentData, agentName, type Conversation } from '../../packages/protocol/conversations'
import type { Store } from './store'

type Row = { id: string; workspace_id: string; node_id: string | null; current: number; engine_agent: string; settings: string; title: string | null; renamed: number; created_at: number; used_at: number | null; shown: number }
type Settings = Record<string, unknown>
const CLI_NAMES = { claude: 'Claude', codex: 'Codex' }
// What a card's node data says of its agent, without the card's own fields.
const SEED = ['adapter', 'model', 'role', 'cwd', 'effort', 'permissionMode', 'sandbox', 'approvalPolicy']
const pick = (data: Settings): Settings => Object.fromEntries(SEED.flatMap(key => typeof data[key] === 'string' && data[key] ? [[key, data[key]]] : []))
// A model belongs to its CLI: it does not follow a change of it.
const merged = (settings: Settings, patch: ConversationPatch): Settings => pick({ ...settings, ...(patch.adapter && patch.adapter !== (settings.adapter ?? 'claude') ? { model: '' } : {}), ...patch })

// Contrato 6.10: the conversations of every workspace, in the app's database, so they outlive their cards. Every question
// (which card a conversation is on, which one a card shows) reads the table: a move holds from the next call on.
// They follow the saved layouts: a card that left leaves its conversations without one, and a card without any (a new
// one, or one of a layout from before 6.10) gets its first from its node's data.
export class Conversations {
  private listeners = new Set<(workspaceId: string) => void>()
  private stop: () => void
  constructor(private store: Store) {
    for (const { id } of store.list()) this.follow(id)
    this.stop = store.onLayoutSaved(id => { try { this.follow(id) } catch (error) { console.error('staticCore: conversations not saved', error) } })
  }
  close() { this.stop(); this.listeners.clear() }
  onChange(listener: (workspaceId: string) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private changed(workspaceId: string) {
    for (const listener of this.listeners) try { listener(workspaceId) } catch { /* Saved: a closed view must not make it look failed. */ }
  }

  private rows(where: string, ...values: (string | number)[]) {
    // shown: the card shows this one: the one chosen, else (it left the card) the last used.
    return this.store.db.prepare(`SELECT c.*,c.id IS (SELECT id FROM agent_conversations s WHERE s.deleted_at IS NULL AND s.workspace_id=c.workspace_id AND s.node_id=c.node_id
      ORDER BY s.current DESC,coalesce(s.used_at,s.created_at) DESC,s.rowid DESC LIMIT 1) AS shown FROM agent_conversations c WHERE c.deleted_at IS NULL AND ${where}`).all(...values) as unknown as Row[]
  }
  private view(row: Row): Conversation {
    return { ...agentData({ ...JSON.parse(row.settings) as Settings, engineAgent: row.engine_agent })!, id: row.id, workspaceId: row.workspace_id, nodeId: row.node_id, current: !!row.shown, title: row.title, createdAt: row.created_at, usedAt: row.used_at }
  }
  private shown = (workspaceId: string, nodeId: string): Row | undefined => this.rows('c.workspace_id=? AND c.node_id=?', workspaceId, nodeId).find(row => row.shown)
  private row(id: string): Row {
    const row = this.rows('id=?', id)[0]
    if (!row) throw new Error('Conversa inexistente')
    return row
  }
  // Of every workspace, closed ones too; one workspace's; oldest first.
  list(workspaceId?: string): Conversation[] { return (workspaceId ? this.rows('c.workspace_id=? ORDER BY c.rowid', workspaceId) : this.rows('1 ORDER BY c.rowid')).map(row => this.view(row)) }
  get(id: string): Conversation { return this.view(this.row(id)) }
  // Those whose agents the engine may run: of the open workspaces.
  live() { return this.rows('workspace_id IN (SELECT id FROM workspaces WHERE closed=0) ORDER BY c.rowid').map(row => ({ id: row.id, workspaceId: row.workspace_id, engineAgent: row.engine_agent })) }
  nodeOf(id: string): string | undefined { return this.rows('id=?', id)[0]?.node_id ?? undefined }
  current(workspaceId: string, nodeId: string): Conversation | undefined { const row = this.shown(workspaceId, nodeId); return row && this.view(row) }

  private node(workspaceId: string, nodeId: string): CanvasNode {
    const node = this.store.workspace(workspaceId).layout.nodes.find(node => node.id === nodeId && node.type === 'agent')
    if (!node) throw new Error('Card de agente inexistente neste projeto')
    return node
  }
  private insert(workspaceId: string, node: CanvasNode, settings: Settings, engineAgent?: string): string {
    const id = randomUUID(), taken = (name: string) => !!this.store.db.prepare('SELECT 1 FROM agent_conversations WHERE engine_agent=?').get(name)
    // Deleted ones keep their names: an agent added under an old name would go on with its conversation.
    let name = engineAgent ?? agentName(node.data.title, id, 8)
    while (taken(name)) name = agentName(node.data.title, randomUUID(), 8)
    this.store.db.prepare('INSERT INTO agent_conversations(id,workspace_id,node_id,engine_agent,settings,created_at) VALUES(?,?,?,?,?,?)').run(id, workspaceId, node.id, name, JSON.stringify(settings), Date.now())
    this.show(workspaceId, node.id, id)
    return id
  }
  private show(workspaceId: string, nodeId: string, id: string) { this.store.db.prepare('UPDATE agent_conversations SET current=(id=?) WHERE workspace_id=? AND node_id=?').run(id, workspaceId, nodeId) }
  private room(workspaceId: string, nodeId: string) {
    if (this.rows('workspace_id=? AND node_id=?', workspaceId, nodeId).length >= MAX_CARD_CONVERSATIONS) throw new Error(`Este card já tem ${MAX_CARD_CONVERSATIONS} conversas, o máximo`)
  }
  private full(workspaceId: string) {
    if (this.rows('workspace_id=?', workspaceId).length >= MAX_WORKSPACE_CONVERSATIONS) throw new Error(`Este projeto já tem ${MAX_WORKSPACE_CONVERSATIONS} conversas, o máximo: apague em Histórico as que não usa mais (as nunca usadas saem de uma vez)`)
  }
  // Several writes that hold together, also inside a transaction of the store's (a layout saved in one).
  private atomic<T>(work: () => T): T {
    this.store.db.exec('SAVEPOINT conversations')
    try { const result = work(); this.store.db.exec('RELEASE conversations'); return result }
    catch (error) { this.store.db.exec('ROLLBACK TO conversations; RELEASE conversations'); throw error }
  }

  private follow(workspaceId: string) { if (this.settle(workspaceId)) this.changed(workspaceId) }
  // The saved layout is what says which cards exist. In a full project a new card stays without a conversation, and gets
  // its first here once there is room: a saved card is never refused nor lost, and nothing is deleted to make room.
  private settle(workspaceId: string): boolean {
    const nodes = this.store.workspace(workspaceId).layout.nodes.filter(node => node.type === 'agent'), ids = new Set(nodes.map(node => node.id))
    return this.atomic(() => {
      let changed = false
      const held = new Set<string>(), rows = this.rows('workspace_id=?', workspaceId)
      let room = MAX_WORKSPACE_CONVERSATIONS - rows.length
      for (const row of rows) {
        if (!row.node_id) continue
        if (ids.has(row.node_id)) { held.add(row.node_id); continue }
        this.store.db.prepare('UPDATE agent_conversations SET node_id=NULL,current=0 WHERE id=?').run(row.id)
        changed = true
      }
      for (const node of nodes) {
        if (held.has(node.id)) continue
        const seed = agentData(node.data)?.engineAgent, name = seed && seed.length <= 64 && !seed.includes('--') ? seed : undefined
        // The card came back (an older save of the layout): so does its first conversation.
        const known = name ? this.rows('engine_agent=? AND workspace_id=? AND node_id IS NULL', name, workspaceId)[0] : undefined
        if (known) { this.store.db.prepare('UPDATE agent_conversations SET node_id=? WHERE id=?').run(node.id, known.id); this.show(workspaceId, node.id, known.id) }
        else if (room > 0) { this.insert(workspaceId, node, pick(node.data), name); room-- }
        else continue
        changed = true
      }
      return changed
    })
  }

  // A conversation leaves its card, for another one or for none. A card is never without: the last one to leave leaves a
  // new one, set as it was, within the project's limit. A deleted one gives its own place, so deleting is never refused.
  private leave(row: Row, nodeId: string | null, deleted = false) {
    this.store.db.prepare('UPDATE agent_conversations SET node_id=?,current=0 WHERE id=?').run(nodeId, row.id)
    if (!row.node_id || this.shown(row.workspace_id, row.node_id)) return
    if (!deleted) this.full(row.workspace_id)
    this.insert(row.workspace_id, this.node(row.workspace_id, row.node_id), JSON.parse(row.settings) as Settings)
  }

  // A new conversation on the card, set as the one it shows but for the patch; it becomes the one shown.
  create(workspaceId: string, nodeId: string, input: unknown = {}): Conversation {
    const patch = ConversationPatch.parse(input), node = this.node(workspaceId, nodeId), from = this.shown(workspaceId, nodeId)
    this.room(workspaceId, nodeId)
    this.full(workspaceId)
    const id = this.atomic(() => this.insert(workspaceId, node, merged(from ? JSON.parse(from.settings) as Settings : pick(node.data), patch)))
    this.changed(workspaceId)
    return this.get(id)
  }
  setCurrent(id: string): Conversation {
    const row = this.row(id)
    if (!row.node_id) throw new Error('Esta conversa não está em nenhum card')
    this.show(row.workspace_id, row.node_id, id)
    this.changed(row.workspace_id)
    return this.get(id)
  }
  // Empty: the title goes back to the one the first message gives.
  rename(id: string, input: unknown): Conversation {
    const row = this.row(id), title = ConversationTitle.parse(input)
    this.store.db.prepare('UPDATE agent_conversations SET title=?,renamed=? WHERE id=?').run(title || null, title ? 1 : 0, id)
    this.changed(row.workspace_id)
    return this.get(id)
  }
  configure(id: string, input: unknown): Conversation {
    const row = this.row(id), patch = ConversationPatch.parse(input), settings = JSON.parse(row.settings) as Settings
    if (patch.adapter && row.used_at !== null && patch.adapter !== (settings.adapter ?? 'claude')) throw new Error('Outro CLI não continua esta conversa: crie outra com ele')
    this.store.db.prepare('UPDATE agent_conversations SET settings=? WHERE id=?').run(JSON.stringify(merged(settings, patch)), id)
    this.changed(row.workspace_id)
    return this.get(id)
  }
  // To another card of its workspace, which then shows it, or (null) to none.
  move(id: string, nodeId: string | null): Conversation {
    const row = this.row(id)
    if (nodeId) this.node(row.workspace_id, nodeId)
    if (nodeId !== row.node_id) {
      if (nodeId) this.room(row.workspace_id, nodeId)
      this.atomic(() => { this.leave(row, nodeId); if (nodeId) this.show(row.workspace_id, nodeId, id) })
      this.changed(row.workspace_id)
    }
    return this.get(id)
  }
  // To a new agent card, drawn at the area; the renderer learns the card from main (canvas:card).
  openInNewCard(id: string, area: CardArea): Conversation {
    const row = this.row(id), { layout } = this.store.workspace(row.workspace_id), { adapter } = this.view(row)
    if (layout.nodes.length >= 100) throw new Error('Este projeto já tem 100 cards, o máximo')
    const node: CanvasNode = { id: randomUUID(), type: 'agent', schemaVersion: 1, position: { x: area.x, y: area.y }, width: area.width, height: area.height,
      data: { title: uniqueName(CLI_NAMES[adapter], layout.nodes.map(node => node.data.title)), engineAgent: row.engine_agent, ...JSON.parse(row.settings) as Settings } }
    this.atomic(() => {
      this.leave(row, node.id); this.show(row.workspace_id, node.id, id)
      this.store.saveLayout(row.workspace_id, { ...layout, nodes: [...layout.nodes, node] })
    })
    this.store.announceCard({ workspaceId: row.workspace_id, added: { node, edges: [] } })
    this.changed(row.workspace_id)
    return this.get(id)
  }
  // Gone from the app for good. The row stays, so that its name is never used again. The room it leaves goes to a card
  // that waits for its first conversation.
  remove(id: string): Conversation {
    const row = this.row(id), before = this.view(row)
    this.atomic(() => { this.store.db.prepare('UPDATE agent_conversations SET deleted_at=? WHERE id=?').run(Date.now(), id); this.leave(row, null, true); this.settle(row.workspace_id) })
    this.changed(row.workspace_id)
    return before
  }

  // What the engine recorded of the conversations: when a message last reached each and, unless the person named it, its
  // title (the start of their first message).
  observe(records: Iterable<ConversationRecord>) {
    const workspaces = new Set<string>()
    for (const record of records) {
      const row = this.rows('engine_agent=?', record.agent)[0]
      if (!row) continue
      const title = row.renamed ? row.title : ConversationTitle.parse((record.title ?? '').slice(0, 1000)) || row.title, used = Math.max(row.used_at ?? 0, record.lastUsedAt)
      if (title === row.title && used === row.used_at) continue
      this.store.db.prepare('UPDATE agent_conversations SET title=?,used_at=? WHERE id=?').run(title, used, row.id)
      workspaces.add(row.workspace_id)
    }
    for (const workspaceId of workspaces) this.changed(workspaceId)
  }
}
