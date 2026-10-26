// Run OUTSIDE the Codex sandbox. Starts only the packaged app + two disposable PowerShell terminals.
import { _electron as electron } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
const directory=mkdtempSync(resolve('.cache/t4-')),project=join(directory,'project');mkdirSync(project)
const dbPath=join(directory,'workspace.sqlite'),db=new DatabaseSync(dbPath),workspaceId=randomUUID()
db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,cwd TEXT NOT NULL,layout TEXT NOT NULL)')
db.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run(workspaceId,'T4 disposable',project,'{"nodes":[],"edges":[]}');db.close()
const cli=resolve('release/win-unpacked/resources/cli/index.cjs'),exe=resolve('release/win-unpacked/staticCore.exe')
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(ELECTRON_RUN_AS_NODE|CLAUDE|CODEX_|MAESTRI_|STCORE_)/i.test(key)))
const application=await electron.launch({executablePath:exe,args:[],env:{...env,STCORE_INSTANCE:`t4-${Date.now()}`,STCORE_DATA_DIR:directory}})
const quote=text=>"'"+text.replaceAll("'","''")+"'"
const until=async predicate=>{const deadline=Date.now()+20000;while(Date.now()<deadline){if(await predicate())return;await new Promise(r=>setTimeout(r,150))}throw new Error('T4 startup deadline')}
const manifest={directory,cli,workspaceId,providerId:randomUUID()}
try{
  const page=await application.firstWindow();await page.waitForFunction(()=>!!window.stcore)
  for(const name of ['a','b']){
    const terminal=await page.evaluate(workspaceId=>window.stcore.launch({workspaceId,program:'pwsh'}),workspaceId)
    await until(async()=>{const snapshot=await page.evaluate(id=>window.stcore.snapshot(id),terminal.id);return snapshot.data.includes('PS ')})
    const file=join(directory,`${name}.json`)
    const script=`[IO.File]::WriteAllText(${quote(file)},(@{pipe=$env:STCORE_PIPE;sessionId=$env:STCORE_SESSION;generation=[int]$env:STCORE_GENERATION;token=$env:STCORE_TOKEN;identity=[Security.Principal.WindowsIdentity]::GetCurrent().Name;sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))\r`
    await page.evaluate(({id,script})=>window.stcore.input(id,script),{id:terminal.id,script});await until(()=>existsSync(file));manifest[name]=terminal.id
  }
  // Controlled fixture (5.34: the edge between the two cards is the permission): shells do not execute agent deliveries, so no LLM is launched.
  const nodeOf=sessionId=>({id:randomUUID(),type:'terminal',schemaVersion:1,position:{x:0,y:0},data:{title:sessionId.slice(0,8),sessionId}})
  const nodeA=nodeOf(manifest.a),nodeB=nodeOf(manifest.b)
  await page.evaluate(({workspaceId,layout})=>window.stcore.saveLayout(workspaceId,layout),{workspaceId,layout:{nodes:[nodeA,nodeB],edges:[{id:randomUUID(),source:nodeA.id,target:nodeB.id}]}})
  const credentials=JSON.parse(readFileSync(join(directory,'a.json'),'utf8'))
  const cliEnv={...env,STCORE_PIPE:credentials.pipe,STCORE_SESSION:credentials.sessionId,STCORE_GENERATION:String(credentials.generation),STCORE_TOKEN:credentials.token}
  const hook=await new Promise((resolveHook,reject)=>{
    const child=spawn(process.execPath,[cli,'hook','SessionStart'],{env:cliEnv,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr=''
    child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.on('error',reject);child.on('close',code=>resolveHook({code,stdout,stderr}))
    child.stdin.end(JSON.stringify({hook_event_name:'SessionStart',session_id:manifest.providerId}))
  })
  const identity=await new Promise((resolveIdentity,reject)=>execFile(join(process.env.SystemRoot??'C:\\Windows','System32','whoami.exe'),['/user'],{windowsHide:true},(error,stdout)=>error?reject(error):resolveIdentity(stdout.trim())))
  writeFileSync(join(directory,'external-hook.json'),JSON.stringify({identity,terminalIdentity:credentials.identity,terminalSid:credentials.sid,hook},null,2))
  writeFileSync(resolve('.cache/t4-control.json'),JSON.stringify(manifest,null,2))
  console.log(`T4 READY ${directory}; token files remain local. Stop with ${join(directory,'stop')}`)
  const deadline=Date.now()+15*60000
  while(!existsSync(join(directory,'stop'))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,500))
}finally{await application.close()}
