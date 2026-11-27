import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { LayoutSchema, reconcile, sameGrid, uniqueName, type CanvasNode, type Layout, type NoteCardChanged, type NoteChanged, type Workspace } from '../../packages/protocol'
import { migrate } from './database'

type Row = { id: string; name: string; cwd: string; layout: string; closed: number }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// A card name as the renderer keeps it (card-title.tsx): one line, at most 80 characters, never an id.
// Cut by code points (never half a surrogate pair), as card-names counts the 80.
const noteName = (value: string) => { const title = [...value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('').trim(); return UUID.test(title) ? '' : title }

export class Store {
  private noteListeners = new Set<(change: NoteChanged) => void>()
  onNoteChanged(listener: (change: NoteChanged) => void) {
    this.noteListeners.add(listener)
    return () => { this.noteListeners.delete(listener) }
  }
  private cardListeners = new Set<(change: NoteCardChanged) => void>()
  onNoteCard(listener: (change: NoteCardChanged) => void) {
    this.cardListeners.add(listener)
    return () => { this.cardListeners.delete(listener) }
  }
  // A workspace's layout was written (any writer: the canvas, notes, Portals, card sync). Only the id; listeners read it.
  private layoutListeners = new Set<(workspaceId: string) => void>()
  onLayoutSaved(listener: (workspaceId: string) => void) {
    this.layoutListeners.add(listener)
    return () => { this.layoutListeners.delete(listener) }
  }
  readonly db: DatabaseSync
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    try { this.db.exec('PRAGMA journal_mode=WAL'); migrate(this.db) } catch(error) {this.db.close();throw error}
  }
  list(): Workspace[] {
    return (this.db.prepare('SELECT * FROM workspaces ORDER BY rowid').all() as Row[]).map(row => {
      const layout = LayoutSchema.parse(JSON.parse(row.layout))
      for (const node of layout.nodes) {
        if (node.type !== 'note') continue
        const note = this.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(row.id, node.id)
        if (note) Object.assign(node.data, note)
      }
      return { ...row, closed: row.closed === 1, layout }
    })
  }
  create(name: string, cwd: string): Workspace {
    const workspace = { id: randomUUID(), name, cwd, closed: false, layout: { nodes: [], edges: [] } }
    this.db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(workspace.id, name, cwd, JSON.stringify(workspace.layout))
    return workspace
  }
  workspace(id: string): Workspace {
    const row=this.db.prepare('SELECT * FROM workspaces WHERE id=?').get(id) as Row|undefined
    if (!row) throw new Error('Workspace inexistente')
    const layout=LayoutSchema.parse(JSON.parse(row.layout))
    for(const node of layout.nodes) if(node.type==='note') {const note=this.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(id,node.id);if(note)Object.assign(node.data,note)}
    return {...row,closed:row.closed===1,layout}
  }
  // A4: the workspace's name and cwd (new terminals start there), and closed: kept with all its data, off the sidebar
  // and the boot.
  rename(id: string, name: string) { this.update('UPDATE workspaces SET name=? WHERE id=?', name, id) }
  setCwd(id: string, cwd: string) { this.update('UPDATE workspaces SET cwd=? WHERE id=?', cwd, id) }
  setClosed(id: string, closed: boolean) { this.update('UPDATE workspaces SET closed=? WHERE id=?', closed ? 1 : 0, id) }
  private update(sql: string, value: string | number, id: string) { if (!this.db.prepare(sql).run(value, id).changes) throw new Error('Workspace inexistente') }
  // Only a closed workspace: its layout, notes, role preferences and the requests to its cards go, in one transaction.
  remove(id: string) {
    const workspace = this.workspace(id)
    if (!workspace.closed) throw new Error('Feche o projeto antes de removê-lo')
    // A card id another workspace also has (a layout copied with its ids) is that one's too: its rows stay.
    const cardIds = (layout: Layout) => layout.nodes.flatMap(node => [node.id, ...(typeof node.data.sessionId === 'string' ? [node.data.sessionId] : [])])
    const others = new Set(this.list().filter(other => other.id !== id).flatMap(other => cardIds(other.layout)))
    const ids = [...new Set(cardIds(workspace.layout))].filter(card => !others.has(card))
    const mine = `json_extract(target_binding,'$.workspaceId')=?`
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`DELETE FROM delivery_resolutions WHERE request_id IN (SELECT id FROM agent_requests WHERE ${mine})`).run(id)
      this.db.prepare(`DELETE FROM agent_requests WHERE ${mine}`).run(id)
      for (const card of ids) {
        this.db.prepare('DELETE FROM delivery_resolutions WHERE request_id IN (SELECT id FROM agent_requests WHERE origin=? OR target=?)').run(card, card)
        this.db.prepare('DELETE FROM agent_requests WHERE origin=? OR target=?').run(card, card)
      }
      this.db.prepare('DELETE FROM notes WHERE workspace_id=?').run(id)
      this.db.prepare('DELETE FROM role_preferences WHERE workspace_id=?').run(id)
      this.db.prepare('DELETE FROM workspaces WHERE id=?').run(id)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  // Every writer goes through here: the grid (plano-modo-grade G1) is validated by the schema and reconciled with the
  // cards that are saved. Its rev guards it: a save without a grid (an older writer) or with another rev than the saved
  // one (a stale snapshot) keeps the saved grid (reconciled with the cards received) and is not `accepted`; an accepted
  // change of the grid takes rev + 1. The canonical layout is returned (the renderer settles its grid on it).
  saveLayout(id: string, input: Layout, publish = true): Layout & { gridAccepted: boolean } {
    const parsed = LayoutSchema.parse(input)
    const row = this.db.prepare('SELECT layout FROM workspaces WHERE id=?').get(id) as { layout: string } | undefined
    const stored = row ? LayoutSchema.safeParse(JSON.parse(row.layout)) : undefined, saved = stored?.success ? stored.data.grid : undefined
    const accepted = !saved || (!!parsed.grid && parsed.grid.rev === saved.rev)
    if (!accepted) parsed.grid = saved
    const reconciled = reconcile(parsed)
    const layout = saved && reconciled.grid && !sameGrid(saved, reconciled.grid) ? { ...reconciled, grid: { ...reconciled.grid, rev: saved.rev + 1 } } : reconciled
    // Notes live in their own CAS records; layout saves never overwrite text.
    for (const node of layout.nodes) if (node.type === 'note') { delete node.data.content; delete node.data.revision }
    if (!this.db.prepare('UPDATE workspaces SET layout=? WHERE id=?').run(JSON.stringify(layout), id).changes) throw new Error('Workspace inexistente')
    if (publish) this.publishLayout(id)
    return { ...layout, gridAccepted: accepted }
  }
  publishLayout(id: string): void {
    for (const listener of this.layoutListeners) {
      try { listener(id) } catch { /* A saved layout must not appear to fail because a view closed. */ }
    }
  }
  saveNote(workspace: string, id: string, content: string, revision: number) {
    if (content.length > 65_536) throw new Error('A nota excede o limite de 65.536 unidades UTF-16')
    this.workspace(workspace)
    this.db.prepare('INSERT OR IGNORE INTO notes VALUES(?,?,?,0)').run(id, workspace, '')
    const result = this.db.prepare('UPDATE notes SET content=?,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?').run(content, workspace, id, revision)
    if (!result.changes) throw new Error('Conflito de revisão: releia a nota antes de salvar')
    for (const listener of this.noteListeners) {
      try { listener({workspaceId:workspace,nodeId:id,content,revision:revision+1}) } catch { /* A committed CAS must not appear to fail because a view closed. */ }
    }
    return { revision: revision + 1 }
  }
  // 5.62 (as the Maestri's `note create`): a note card to the left of the caller's card, linked to it by an edge (the
  // edge is the permission). The name is the one asked, else the content's first line, else "Nota"; a name another
  // card has gets " 2", " 3"… so the caller can address it. Layout and text are written in one transaction.
  createNote(workspaceId: string, nextTo: string, content: string, name?: string): { node: CanvasNode; edges: Layout['edges'] } {
    const layout = this.workspace(workspaceId).layout, card = layout.nodes.find(node => node.id === nextTo)
    if (!card) throw new Error('Card not in workspace')
    if (layout.nodes.length >= 100) throw new Error('Workspace has too many cards')
    const base = noteName(name ?? (content.split('\n').find(line => line.trim()) ?? '').replace(/^\s*#+\s*/, '')) || 'Nota'
    const title = uniqueName(base, layout.nodes.map(node => typeof node.data.title === 'string' ? node.data.title : ''))
    const width = 320, height = 240
    const node: CanvasNode = { id: randomUUID(), type: 'note', schemaVersion: 1, position: { x: card.position.x - width - 40, y: card.position.y }, width, height, data: { title } }
    const edges = [{ id: randomUUID(), source: node.id, target: card.id }]
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.saveLayout(workspaceId, { ...layout, nodes: [...layout.nodes, node], edges: [...layout.edges, ...edges] })
      this.db.prepare('INSERT INTO notes VALUES(?,?,?,0)').run(node.id, workspaceId, content)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    const added = { node: { ...node, data: { ...node.data, content, revision: 0 } }, edges }
    this.announce({ workspaceId, added })
    return added
  }
  // `note delete`: the card, its edges and its text.
  deleteNote(workspaceId: string, nodeId: string) {
    const layout = this.workspace(workspaceId).layout
    if (!layout.nodes.some(node => node.id === nodeId && node.type === 'note')) throw new Error('Note not in workspace')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.saveLayout(workspaceId, { ...layout, nodes: layout.nodes.filter(node => node.id !== nodeId), edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) })
      this.db.prepare('DELETE FROM notes WHERE workspace_id=? AND id=?').run(workspaceId, nodeId)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    this.announce({ workspaceId, removed: nodeId })
  }
  // A card main saved outside the renderer (plano-migracao T: an agent's Terminal), told as a note's is.
  announceCard(change: NoteCardChanged) { this.announce(change) }
  private announce(change: NoteCardChanged) {
    for (const listener of this.cardListeners) {
      try { listener(change) } catch { /* Committed: a closed view must not make it look failed. */ }
    }
  }
  close() { this.noteListeners.clear(); this.cardListeners.clear(); this.db.close() }
}
