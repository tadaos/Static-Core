import type { DatabaseSync } from 'node:sqlite'
const fileCommentsSchema = `CREATE TABLE IF NOT EXISTS file_comments (
  workspace_id TEXT NOT NULL, node_id TEXT NOT NULL, id TEXT NOT NULL,
  author TEXT NOT NULL, revision TEXT NOT NULL, anchor TEXT NOT NULL, text TEXT NOT NULL,
  created_at INTEGER NOT NULL, request_id TEXT, input_hash TEXT NOT NULL,
  PRIMARY KEY(workspace_id,node_id,id),
  FOREIGN KEY(workspace_id,node_id) REFERENCES file_cards(workspace_id,node_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS file_comments_card_order ON file_comments(workspace_id,node_id,created_at,id);`
export function migrate(db: DatabaseSync) {
  const version = (db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version
  if(version>23) throw new Error('Banco de uma versão mais recente; use o aplicativo correspondente')
  db.exec('PRAGMA foreign_keys=ON')
  if(version<5) migrateV5(db)
  // v6 (A4): a closed workspace keeps its data, off the sidebar and the boot.
  if(version<6) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const columns=db.prepare('PRAGMA table_info(workspaces)').all() as {name:string}[]
      if(!columns.some(c=>c.name==='closed')) db.exec('ALTER TABLE workspaces ADD COLUMN closed INTEGER NOT NULL DEFAULT 0')
      db.exec('PRAGMA user_version=6; COMMIT;')
    } catch(error) {db.exec('ROLLBACK');throw error}
  }
  if (version < 7) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS component_decisions(component_id TEXT NOT NULL,manifest_hash TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,capability TEXT NOT NULL,allowed INTEGER NOT NULL,PRIMARY KEY(component_id,manifest_hash,workspace_id,capability));
        CREATE TABLE IF NOT EXISTS component_storage(component_id TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,key TEXT NOT NULL,value TEXT NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(component_id,workspace_id,key));
        CREATE TABLE IF NOT EXISTS component_credentials(ref TEXT PRIMARY KEY,label TEXT NOT NULL,origin TEXT NOT NULL,kind TEXT NOT NULL,secret BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS component_credential_profiles(component_id TEXT NOT NULL,manifest_hash TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,ref TEXT NOT NULL REFERENCES component_credentials(ref) ON DELETE CASCADE,PRIMARY KEY(component_id,manifest_hash,workspace_id));
        PRAGMA user_version=7; COMMIT;`)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // v8 (5.34): no capability grants; a connection between two cards is the whole permission (layout edges).
  if (version < 8) {
    db.exec('BEGIN IMMEDIATE')
    try { db.exec('DROP TABLE IF EXISTS capabilities; PRAGMA user_version=8; COMMIT;') } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v9 (5.44, D47): a request still queued when the app closed waits for its agent's resume (Requests.holdForRestart).
  if (version < 9) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const columns=db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]
      if(!columns.some(c=>c.name==='restart_hold')) db.exec('ALTER TABLE agent_requests ADD COLUMN restart_hold TEXT')
      db.exec('PRAGMA user_version=9; COMMIT;')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v10 (T1 do estúdio, §6.4 §9): a component's settings, one JSON row per (component, workspace), filled by the user.
  if (version < 10) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS component_settings(component_id TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,value TEXT NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(component_id,workspace_id));
        PRAGMA user_version=10; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v11 (T2 do estúdio, §6.4 §10): a component's secrets, one safeStorage-encrypted value per (component, workspace, key).
  if (version < 11) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS component_secrets(component_id TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,key TEXT NOT NULL,secret BLOB NOT NULL,PRIMARY KEY(component_id,workspace_id,key));
        PRAGMA user_version=11; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v12 (Trello v2 V3, §6.4 §22): the journal of component actions, written before anything is sent. Never a token
  // nor a text param: ids, the digest, the built path, the state and the http status only.
  if (version < 12) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS component_action_journal(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,component_id TEXT NOT NULL,node_id TEXT NOT NULL,actor TEXT NOT NULL,request_id TEXT NOT NULL,digest TEXT NOT NULL,action_key TEXT NOT NULL,method TEXT NOT NULL,origin TEXT NOT NULL,path TEXT NOT NULL,state TEXT NOT NULL,status INTEGER,code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(workspace_id,actor,request_id));
        PRAGMA user_version=12; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (version < 13) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const columns = db.prepare('PRAGMA table_xinfo(component_action_journal)').all()
      if (!columns.some(column => column.name === 'direct')) db.exec('ALTER TABLE component_action_journal ADD COLUMN direct INTEGER NOT NULL DEFAULT 0')
      if (!columns.some(column => column.name === 'actor_kind')) db.exec("ALTER TABLE component_action_journal ADD COLUMN actor_kind TEXT GENERATED ALWAYS AS (CASE WHEN actor LIKE 'agent:%' THEN 'agent' ELSE 'component' END) VIRTUAL")
      db.exec(`CREATE TABLE IF NOT EXISTS component_action_grants(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,node_id TEXT NOT NULL,component_id TEXT NOT NULL,manifest_hash TEXT NOT NULL,actor_kind TEXT NOT NULL,action_key TEXT NOT NULL,scope_hash TEXT NOT NULL,PRIMARY KEY(workspace_id,node_id,component_id,manifest_hash,actor_kind,action_key));
        CREATE INDEX IF NOT EXISTS component_direct_rate ON component_action_journal(workspace_id,created_at) WHERE direct=1;
        PRAGMA user_version=13; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v14 (Trello v3 W3): the factory preset's intent per node, action and actor: the permanent grant it will become the
  // first time that action's scope is ready. Ids only; consumed (deleted) when granted, never reapplied.
  if (version < 14) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS component_action_intents(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,node_id TEXT NOT NULL,component_id TEXT NOT NULL,manifest_hash TEXT NOT NULL,actor_kind TEXT NOT NULL,action_key TEXT NOT NULL,PRIMARY KEY(workspace_id,node_id,component_id,manifest_hash,actor_kind,action_key));
        PRAGMA user_version=14; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (version < 16) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const columns = `(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        source_path TEXT NOT NULL,
        format TEXT NOT NULL CHECK(format IN ('pdf','txt','docx','pptx')),
        revision TEXT,
        fingerprint TEXT,
        bytes INTEGER,
        verified INTEGER CHECK(verified IN (0,1)),
        CHECK((revision IS NULL AND fingerprint IS NULL AND bytes IS NULL AND verified IS NULL) OR
              (revision IS NOT NULL AND fingerprint IS NOT NULL AND bytes IS NOT NULL AND verified IS NOT NULL)),
        PRIMARY KEY(workspace_id,node_id)
      )`
      const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_cards'").get()
      if (!existing) db.exec(`CREATE TABLE IF NOT EXISTS file_cards${columns};`)
      else db.exec(`CREATE TABLE file_cards_v16${columns};
        INSERT INTO file_cards_v16(workspace_id,node_id,source_path,format,revision,fingerprint,bytes,verified)
          SELECT workspace_id,node_id,source_path,format,revision,fingerprint,bytes,verified FROM file_cards;
        DROP TABLE file_cards;
        ALTER TABLE file_cards_v16 RENAME TO file_cards;`)
      db.exec('PRAGMA user_version=16; COMMIT;')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (version < 17) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec("ALTER TABLE file_cards ADD COLUMN proposals TEXT NOT NULL DEFAULT '[]'; PRAGMA user_version=17; COMMIT;")
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (version < 18) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(fileCommentsSchema + 'PRAGMA user_version=18; COMMIT;')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (version < 19) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Copy the child rows before dropping the parent, keeping foreign keys enabled.
      db.exec(`CREATE TEMP TABLE file_comments_v19 AS SELECT * FROM file_comments;
      DROP TABLE file_comments;
      CREATE TABLE file_cards_v19 (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL, source_path TEXT NOT NULL,
        format TEXT NOT NULL CHECK(format IN ('pdf','txt','docx','pptx','xlsx')),
        revision TEXT, fingerprint TEXT, bytes INTEGER, verified INTEGER CHECK(verified IN (0,1)),
        proposals TEXT NOT NULL DEFAULT '[]',
        CHECK((revision IS NULL AND fingerprint IS NULL AND bytes IS NULL AND verified IS NULL) OR
              (revision IS NOT NULL AND fingerprint IS NOT NULL AND bytes IS NOT NULL AND verified IS NOT NULL)),
        PRIMARY KEY(workspace_id,node_id)
      );
      INSERT INTO file_cards_v19 SELECT workspace_id,node_id,source_path,format,revision,fingerprint,bytes,verified,proposals FROM file_cards;
      DROP TABLE file_cards;
      ALTER TABLE file_cards_v19 RENAME TO file_cards;
      ${fileCommentsSchema}
      INSERT INTO file_comments SELECT * FROM temp.file_comments_v19;
      DROP TABLE temp.file_comments_v19;
      PRAGMA user_version=19; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v20 (contrato 6.10): the conversations of the agent cards (main/conversations.ts fills it from the saved layouts).
  if (version < 20) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS agent_conversations(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,node_id TEXT,current INTEGER NOT NULL DEFAULT 0,engine_agent TEXT NOT NULL UNIQUE,settings TEXT NOT NULL,title TEXT,renamed INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,used_at INTEGER,deleted_at INTEGER);
        CREATE INDEX IF NOT EXISTS agent_conversations_card ON agent_conversations(workspace_id,node_id);
        PRAGMA user_version=20; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v21: what the agents in terminals and the credential profiles left behind, with no reader since their removal.
  if (version < 21) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('DROP TABLE IF EXISTS delivery_resolutions; DROP TABLE IF EXISTS role_preferences; DROP TABLE IF EXISTS component_credential_profiles; DROP TABLE IF EXISTS component_credentials;')
      if ((db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]).some(c=>c.name==='restart_hold')) db.exec('ALTER TABLE agent_requests DROP COLUMN restart_hold')
      db.exec('PRAGMA user_version=21; COMMIT;')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v22 (contrato 6.11): the items of the Vitrine cards (main/showcase/service.ts).
  if (version < 22) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS showcases(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,node_id TEXT NOT NULL,items TEXT NOT NULL,chosen TEXT,agent_id TEXT NOT NULL,PRIMARY KEY(workspace_id,node_id));
        PRAGMA user_version=22; COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  // v23: the columns of agent_requests only the delivery to agents in terminals wrote, with no reader since its removal.
  if (version < 23) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const columns = db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]
      for (const name of ['late_result', 'candidate', 'operator_resolved_at', 'client_deadline_at', 'attempt_id']) if (columns.some(c=>c.name===name)) db.exec(`ALTER TABLE agent_requests DROP COLUMN ${name}`)
      db.exec('PRAGMA user_version=23; COMMIT;')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
}
// delivery_phase of a row saved by v4, which knew only delivery_state.
export function migrateDelivery(state: string, outcome: string): string {
  if (state === 'submitted' || state === 'confirmed') return 'confirmed'
  if (state === 'injected_unconfirmed' || outcome === 'unknown') return 'unknown'
  if (state === 'queued' && outcome === 'failed') return 'failed'
  if (['queued', 'attempting', 'attempted', 'unknown', 'failed'].includes(state)) return state
  throw new Error('unknown_delivery_state')
}
function migrateV5(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(id TEXT NOT NULL,workspace_id TEXT NOT NULL REFERENCES workspaces(id),content TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(workspace_id,id));
      CREATE TABLE IF NOT EXISTS agent_requests(id TEXT PRIMARY KEY,origin TEXT NOT NULL,target TEXT NOT NULL,body TEXT NOT NULL,body_hash TEXT NOT NULL,delivery_state TEXT NOT NULL DEFAULT 'queued',outcome TEXT NOT NULL DEFAULT 'pending',reason TEXT,result TEXT,late_result TEXT,turn TEXT,candidate TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS role_preferences(workspace_id TEXT NOT NULL,provider TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(workspace_id,provider));
      CREATE INDEX IF NOT EXISTS requests_target ON agent_requests(target,outcome,created_at);`)
    const columns=db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]
    if(!columns.some(c=>c.name==='operator_resolved_at')) db.exec('ALTER TABLE agent_requests ADD COLUMN operator_resolved_at INTEGER')
    if(!columns.some(c=>c.name==='client_deadline_at')) db.exec('ALTER TABLE agent_requests ADD COLUMN client_deadline_at INTEGER')
    const deliveryColumns = [
      ['delivery_phase', "TEXT NOT NULL DEFAULT 'queued'"], ['target_binding', 'TEXT'],
      ['attempt_id', 'TEXT'], ['attempted_at', 'INTEGER'], ['confirmation', 'TEXT'],
      ['resolution', 'TEXT'], ['replacement_of', 'TEXT']
    ]
    for (const [name, type] of deliveryColumns) if (!columns.some(c=>c.name===name)) db.exec(`ALTER TABLE agent_requests ADD COLUMN ${name} ${type}`)
    // Keep the v4 transport projection until its adapters are replaced in A5(b).
    const rows = db.prepare('SELECT id,delivery_state,outcome FROM agent_requests').all() as {id:string;delivery_state:string;outcome:string}[]
    const updatePhase = db.prepare('UPDATE agent_requests SET delivery_phase=? WHERE id=?')
    for (const row of rows) updatePhase.run(migrateDelivery(row.delivery_state,row.outcome),row.id)
    db.exec(`CREATE TABLE delivery_resolutions(id TEXT PRIMARY KEY,request_id TEXT NOT NULL,payload TEXT NOT NULL,actor TEXT NOT NULL,result TEXT NOT NULL);
      CREATE INDEX requests_card_binding ON agent_requests(json_extract(target_binding,'$.workspaceId'),json_extract(target_binding,'$.nodeId'));
      PRAGMA user_version=5; COMMIT;`)
  } catch(error) {db.exec('ROLLBACK');throw error}
}
