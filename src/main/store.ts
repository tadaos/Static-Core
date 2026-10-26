import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { LayoutSchema, type Layout, type NoteChanged, type Workspace } from '../../packages/protocol'
import { migrate } from './database'

type Row = { id: string; name: string; cwd: string; layout: string; closed: number }

export class Store {
  private noteListeners = new Set<(change: NoteChanged) => void>()
  onNoteChanged(listener: (change: NoteChanged) => void) {
    this.noteListeners.add(listener)
    return () => { this.noteListeners.delete(listener) }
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
  // Only a closed workspace: its layout, notes, role preferences, the requests to its cards and the grants of its
  // cards' sessions go, in one transaction.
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
        this.db.prepare('DELETE FROM capabilities WHERE origin=? OR target=?').run(card, card)
      }
      this.db.prepare('DELETE FROM notes WHERE workspace_id=?').run(id)
      this.db.prepare('DELETE FROM role_preferences WHERE workspace_id=?').run(id)
      this.db.prepare('DELETE FROM workspaces WHERE id=?').run(id)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  saveLayout(id: string, input: Layout) {
    const layout = LayoutSchema.parse(input)
    // Notes live in their own CAS records; layout saves never overwrite text.
    for (const node of layout.nodes) if (node.type === 'note') { delete node.data.content; delete node.data.revision }
    if (!this.db.prepare('UPDATE workspaces SET layout=? WHERE id=?').run(JSON.stringify(layout), id).changes) throw new Error('Workspace inexistente')
  }
  saveNote(workspace: string, id: string, content: string, revision: number) {
    this.workspace(workspace)
    this.db.prepare('INSERT OR IGNORE INTO notes VALUES(?,?,?,0)').run(id, workspace, '')
    const result = this.db.prepare('UPDATE notes SET content=?,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?').run(content, workspace, id, revision)
    if (!result.changes) throw new Error('Conflito de revisão: releia a nota antes de salvar')
    for (const listener of this.noteListeners) {
      try { listener({workspaceId:workspace,nodeId:id,content,revision:revision+1}) } catch { /* A committed CAS must not appear to fail because a view closed. */ }
    }
    return { revision: revision + 1 }
  }
  close() { this.noteListeners.clear(); this.db.close() }
}
