import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { LayoutSchema, type Layout, type Workspace } from '../../packages/protocol'

export class Store {
  readonly db: DatabaseSync
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version.user_version > 1) { this.db.close(); throw new Error('Banco de uma versão mais recente; use o aplicativo correspondente') }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL, layout TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id), content TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(workspace_id,id));
      PRAGMA user_version=1;`)
  }
  list(): Workspace[] {
    return (this.db.prepare('SELECT * FROM workspaces ORDER BY rowid').all() as { id: string; name: string; cwd: string; layout: string }[]).map(row => {
      const layout = LayoutSchema.parse(JSON.parse(row.layout))
      for (const node of layout.nodes) {
        if (node.type !== 'note') continue
        const note = this.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(row.id, node.id)
        if (note) Object.assign(node.data, note)
      }
      return { ...row, layout }
    })
  }
  create(name: string, cwd: string): Workspace {
    const workspace = { id: randomUUID(), name, cwd, layout: { nodes: [], edges: [] } }
    this.db.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run(workspace.id, name, cwd, JSON.stringify(workspace.layout))
    return workspace
  }
  workspace(id: string): Workspace {
    const workspace = this.list().find(w => w.id === id)
    if (!workspace) throw new Error('Workspace inexistente')
    return workspace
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
    return { revision: revision + 1 }
  }
  close() { this.db.close() }
}
