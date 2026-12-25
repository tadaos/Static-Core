import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { migrate } from './database'
it('migrates v1 without losing data; rejects future schema',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL); INSERT INTO workspaces VALUES('old','Old','cwd','{}'); PRAGMA user_version=1")
    migrate(db);migrate(db)
    expect(db.prepare('SELECT name,closed FROM workspaces').get()).toMatchObject({name:'Old',closed:0})
    expect(db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:23})
    // A v5 database gains the closed column (A4) and loses the capability grants (5.34).
    db.exec("DROP TABLE file_cards; ALTER TABLE workspaces DROP COLUMN closed; CREATE TABLE capabilities(origin TEXT,target TEXT,capability TEXT); INSERT INTO capabilities VALUES('a','b','ask'); PRAGMA user_version=5");migrate(db)
    expect(db.prepare('SELECT name,closed FROM workspaces').get()).toMatchObject({name:'Old',closed:0})
    expect(db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:23})
    expect(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='capabilities'").get()).toMatchObject({n:0})
    expect((db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]).some(c=>c.name==='restart_hold')).toBe(false)
    db.exec('PRAGMA user_version=99');expect(()=>migrate(db)).toThrow('mais recente')
  } finally {db.close()}
})

it('v23 drops the columns of agent_requests with no reader and keeps the rows and their indexes', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrate(db)
    const dead = ['late_result', 'candidate', 'operator_resolved_at', 'client_deadline_at', 'attempt_id']
    for (const name of dead) db.exec(`ALTER TABLE agent_requests ADD COLUMN ${name} TEXT`)
    db.exec("INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at,result,late_result) VALUES('r','a','b','x','h',1,'answer','late'); PRAGMA user_version=22")
    migrate(db)
    const row = db.prepare('SELECT * FROM agent_requests').get()!
    expect(row).toMatchObject({ id: 'r', body: 'x', result: 'answer', outcome: 'pending', delivery_phase: 'queued' })
    expect(Object.keys(row).filter(name => dead.includes(name))).toEqual([])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('requests_target','requests_card_binding') ORDER BY name").all()).toEqual([{ name: 'requests_card_binding' }, { name: 'requests_target' }])
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 23 })
  } finally { db.close() }
})

it('widens the v15 file card constraint and preserves published revisions', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrate(db)
    db.exec(`INSERT INTO workspaces(id,name,cwd,layout) VALUES('w','P','cwd','{}');
      DROP TABLE file_cards;
      CREATE TABLE file_cards(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL, source_path TEXT NOT NULL, format TEXT NOT NULL CHECK(format IN ('pdf','txt')),
        revision TEXT, fingerprint TEXT, bytes INTEGER, verified INTEGER, PRIMARY KEY(workspace_id,node_id));
      INSERT INTO file_cards VALUES('w','old','original.pdf','pdf','rev','fp',42,1);
      PRAGMA user_version=15;`)
    migrate(db)
    expect(db.prepare('SELECT * FROM file_cards').get()).toEqual({
      workspace_id: 'w', node_id: 'old', source_path: 'original.pdf', format: 'pdf',
      revision: 'rev', fingerprint: 'fp', bytes: 42, verified: 1, proposals: '[]'
    })
    const insert = db.prepare('INSERT INTO file_cards(workspace_id,node_id,source_path,format) VALUES(?,?,?,?)')
    for (const format of ['docx', 'pptx']) insert.run('w', format, 'original.' + format, format)
    expect(() => insert.run('w', 'xls', 'original.xls', 'xls')).toThrow()
    db.exec('PRAGMA user_version=9')
    migrate(db)
    insert.run('w', 'xlsx', 'original.xlsx', 'xlsx')
    expect(db.prepare('SELECT format FROM file_cards ORDER BY format').all()).toEqual([{ format: 'docx' }, { format: 'pdf' }, { format: 'pptx' }, { format: 'xlsx' }])
    db.exec("DELETE FROM workspaces WHERE id='w'")
    expect(db.prepare('SELECT * FROM file_cards').all()).toEqual([])
  } finally { db.close() }
})

it('migrates v18 with foreign keys enabled and keeps proposals and observations', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrate(db)
    const original = String((db.prepare("SELECT sql FROM sqlite_master WHERE name='file_cards'").get() as { sql: string }).sql)
    db.exec('DROP TABLE file_cards; ' + original.replace(",'xlsx'", '') + '; PRAGMA user_version=18;')
    db.exec("INSERT INTO workspaces(id,name,cwd,layout) VALUES('w','P','cwd','{}')")
    db.exec("INSERT INTO file_cards VALUES ('w','card','original.docx','docx','rev','fp',42,1,'[{}]')")
    db.exec("INSERT INTO file_comments VALUES ('w','card','comment','person','rev','{}','observação',3,NULL,'hash')")
    expect(() => db.exec("INSERT INTO file_cards(workspace_id,node_id,source_path,format) VALUES('w','sheet','test.xlsx','xlsx')")).toThrow()
    migrate(db)
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 23 })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT proposals FROM file_cards').get()).toEqual({ proposals: '[{}]' })
    expect(db.prepare('SELECT id,text FROM file_comments').get()).toEqual({ id: 'comment', text: 'observação' })
    db.exec("INSERT INTO file_cards(workspace_id,node_id,source_path,format) VALUES('w','sheet','test.xlsx','xlsx')")
    db.exec("DELETE FROM file_cards WHERE node_id='card'")
    expect(db.prepare('SELECT * FROM file_comments').all()).toEqual([])
  } finally { db.close() }
})
