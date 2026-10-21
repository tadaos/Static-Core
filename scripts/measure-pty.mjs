import { _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
const directory=mkdtempSync(resolve('.cache/pty-memory-'))
const db=new DatabaseSync(resolve(directory,'workspace.sqlite'))
db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL)')
db.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run(randomUUID(),'Medição',directory,JSON.stringify({nodes:[],edges:[]}));db.close()
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(ELECTRON_RUN_AS_NODE|CLAUDE|CODEX_|MAESTRI_|STCORE_)/.test(name)))
const app=await electron.launch({args:['.'],env:{...env,STCORE_INSTANCE:`measure-${Date.now()}`,STCORE_DATA_DIR:directory}})
try {
  const page=await app.firstWindow();await page.getByRole('button',{name:'+ pwsh',exact:true}).waitFor()
  const samples=[]
  const sample=async count=>{
    await page.waitForTimeout(2500)
    const processes=await app.evaluate(({app})=>app.getAppMetrics().map(p=>({pid:p.pid,type:p.type,memory:p.memory})))
    const snapshots=await page.evaluate(async()=>{const ws=(await window.stcore.workspaces())[0];return Promise.all(ws.layout.nodes.filter(n=>n.type==='terminal').map(async n=>{const s=await window.stcore.snapshot(n.data.sessionId);return {bytes:new TextEncoder().encode(s.data).length,jsonBytes:new TextEncoder().encode(JSON.stringify(s)).length,cols:s.cols,rows:s.rows}}))})
    samples.push({count,processes,snapshots})
  }
  await sample(0)
  for(let n=1;n<=3;n++){await page.getByRole('button',{name:'+ pwsh',exact:true}).click();await sample(n)}
  const evidence={date:new Date().toISOString(),units:'Electron workingSetSize/peakWorkingSetSize in KiB; snapshot UTF-8 bytes',samples}
  writeFileSync(resolve(directory,'measurement.json'),JSON.stringify(evidence,null,2));console.log(`MEASUREMENT ${directory}`)
}finally{await app.close()}
