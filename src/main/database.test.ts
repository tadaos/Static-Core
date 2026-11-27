import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { migrate } from './database'
it('migrates v1 without losing data; rejects future schema',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL); INSERT INTO workspaces VALUES('old','Old','cwd','{}'); PRAGMA user_version=1")
    migrate(db);migrate(db)
    expect(db.prepare('SELECT name,closed FROM workspaces').get()).toMatchObject({name:'Old',closed:0})
    expect(db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:15})
    // A v5 database gains the closed column (A4) and loses the capability grants (5.34).
    db.exec("DROP TABLE file_cards; ALTER TABLE workspaces DROP COLUMN closed; CREATE TABLE capabilities(origin TEXT,target TEXT,capability TEXT); INSERT INTO capabilities VALUES('a','b','ask'); PRAGMA user_version=5");migrate(db)
    expect(db.prepare('SELECT name,closed FROM workspaces').get()).toMatchObject({name:'Old',closed:0})
    expect(db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:15})
    expect(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='capabilities'").get()).toMatchObject({n:0})
    expect((db.prepare('PRAGMA table_info(agent_requests)').all() as {name:string}[]).some(c=>c.name==='restart_hold')).toBe(true)
    db.exec('PRAGMA user_version=99');expect(()=>migrate(db)).toThrow('mais recente')
  } finally {db.close()}
})
