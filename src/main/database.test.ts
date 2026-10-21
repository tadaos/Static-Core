import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { migrate } from './database'
it('migrates v1 without losing data; rejects future schema',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL); INSERT INTO workspaces VALUES('old','Old','cwd','{}'); PRAGMA user_version=1")
    migrate(db);migrate(db)
    expect(db.prepare('SELECT name FROM workspaces').get()).toMatchObject({name:'Old'})
    expect(db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:3})
    db.exec('PRAGMA user_version=99');expect(()=>migrate(db)).toThrow('mais recente')
  } finally {db.close()}
})
