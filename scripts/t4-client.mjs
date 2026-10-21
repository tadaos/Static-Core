// Run INSIDE the default Codex sandbox, after t4-external.mjs reports READY. No agent, hook trust or global config.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import assert from 'node:assert/strict'
const manifest=JSON.parse(readFileSync(resolve('.cache/t4-control.json'),'utf8')),a=JSON.parse(readFileSync(join(manifest.directory,'a.json'),'utf8')),b=JSON.parse(readFileSync(join(manifest.directory,'b.json'),'utf8'))
const clean=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(CLAUDE|CODEX_|MAESTRI_|STCORE_|ELECTRON_|NODE_OPTIONS$)/i.test(key)))
const call=(credentials,args,stdin='')=>new Promise((resolveCall,reject)=>{
  const started=Date.now(),env={...clean,PSExecutionPolicyPreference:'Restricted',STCORE_PIPE:credentials.pipe,STCORE_SESSION:credentials.sessionId,STCORE_GENERATION:String(credentials.generation),STCORE_TOKEN:credentials.token}
  const child=spawn(process.execPath,[manifest.cli,...args],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr=''
  const timer=setTimeout(()=>{child.kill();reject(new Error('T4 CLI deadline'))},10000)
  child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.on('error',reject)
  child.on('close',code=>{clearTimeout(timer);resolveCall({code,stdout,stderr,ms:Date.now()-started})});child.stdin.end(stdin)
})
const direct=await new Promise(resolveDirect=>{const socket=createConnection(a.pipe);socket.on('connect',()=>{socket.destroy();resolveDirect('connected')});socket.on('error',error=>resolveDirect(error.code))})
const identity=await new Promise((resolveIdentity,reject)=>execFile(join(process.env.SystemRoot??'C:\\Windows','System32','whoami.exe'),['/user'],{windowsHide:true},(error,stdout)=>error?reject(error):resolveIdentity(stdout.trim())))
assert.match(a.pipe,/^\\\\\.\\pipe\\stcore-[\w-]+$/)
const leaf=a.pipe.split(String.fromCharCode(92)).at(-1),probe=`try { $p=[System.IO.Pipes.NamedPipeServerStream]::new('${leaf}',[System.IO.Pipes.PipeDirection]::InOut,-1); $p.Dispose(); [Console]::Write('CREATED') } catch { [Console]::Write('DENIED:'+$_.Exception.GetBaseException().GetType().FullName) }`
const squatting=await new Promise((resolveProbe,reject)=>execFile('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',probe],{windowsHide:true,timeout:5000},(error,stdout)=>error?reject(error):resolveProbe(stdout.trim())))
writeFileSync(join(manifest.directory,'sandbox-squatting.json'),JSON.stringify({identity,squatting},null,2))
assert.equal(squatting,'DENIED:System.UnauthorizedAccessException','Sandbox must not create a second instance of the app pipe')
const timings={};const list=await call(a,['list']);timings.list=list.ms;assert.equal(list.code,0,list.stderr);assert(!list.stdout.includes(a.token));assert(!list.stdout.includes(b.token));assert(JSON.parse(list.stdout).some(s=>s.id===b.sessionId))
const requestId=randomUUID(),body='T4 ação 🙂\nsegunda linha',answer='Resposta íntegra: 391; Camberra 🙂'
const sent=await call(a,['send',b.sessionId,'--request-id',requestId,'-'],body);timings.send=sent.ms;assert.equal(sent.code,0,sent.stderr);assert.equal(JSON.parse(sent.stdout).delivery_state,'queued')
const pending=await call(a,['status',requestId]);assert.equal(JSON.parse(pending.stdout).outcome,'pending')
const replied=await call(b,['reply',requestId,'-'],answer);timings.reply=replied.ms;assert.equal(replied.code,0,replied.stderr)
const status=await call(a,['status',requestId]);assert.equal(JSON.parse(status.stdout).outcome,'replied');assert.equal(JSON.parse(status.stdout).result,answer)
const invalid=await call({...a,token:'0'.repeat(64)},['list']);assert.notEqual(invalid.code,0)
const hook=await call(a,['hook','SessionStart'],JSON.stringify({hook_event_name:'SessionStart',session_id:manifest.providerId}));assert.equal(hook.code,0);assert.equal(hook.stdout,'{}\n')
const evidence={transportPassed:true,requestContractPassed:true,squattingBlocked:true,squatting,directNodeConnection:direct,identity,externalHook:JSON.parse(readFileSync(join(manifest.directory,'external-hook.json'),'utf8')),sandboxSyntheticHook:{...hook,hookDelivered:hook.stderr===''},requestId,timings,scope:'packaged CLI -> packaged app; two shell identities + explicit SQL capability fixture; synthetic hook delivery is separate and does not determine transportPassed; no real Codex/Claude hook context proved'}
writeFileSync(join(manifest.directory,'sandbox-result.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2))
// The external harness owns shutdown. No credentials are printed.

