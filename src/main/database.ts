import type { DatabaseSync } from 'node:sqlite'
export function migrate(db: DatabaseSync) {
  const version = (db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version
  if(version>4) throw new Error('Banco de uma versão mais recente; use o aplicativo correspondente')
  db.exec('PRAGMA foreign_keys=ON')
  if(version===4) return
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(id TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id),content TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(workspace_id,id));
      CREATE TABLE IF NOT EXISTS agent_requests(id TEXT PRIMARY KEY,origin TEXT NOT NULL,target TEXT NOT NULL,body TEXT NOT NULL,body_hash TEXT NOT NULL,delivery_state TEXT NOT NULL DEFAULT 'queued',outcome TEXT NOT NULL DEFAULT 'pending',reason TEXT,result TEXT,late_result TEXT,turn TEXT,candidate TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS capabilities(origin TEXT NOT NULL,target TEXT NOT NULL,capability TEXT NOT NULL,PRIMARY KEY(origin,target,capability));
      CREATE TABLE IF NOT EXISTS role_preferences(workspace_id TEXT NOT NULL,provider TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(workspace_id,provider));
      CREATE INDEX IF NOT EXISTS requests_target ON agent_requests(target,outcome,created_at);`)
    const columns=db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]
    if(!columns.some(c=>c.name==='operator_resolved_at')) db.exec('ALTER TABLE agent_requests ADD COLUMN operator_resolved_at INTEGER')
    if(!columns.some(c=>c.name==='client_deadline_at')) db.exec('ALTER TABLE agent_requests ADD COLUMN client_deadline_at INTEGER')
    db.exec('PRAGMA user_version=4; COMMIT;')
  } catch(error) {db.exec('ROLLBACK');throw error}
}
