// Deliberately targets ONLY the disposable thread created by probe.cjs hooks.
const fs=require('node:fs');const path=require('node:path');const {spawn}=require('node:child_process');
const lines=fs.readFileSync(path.join(__dirname,'evidence/hooks.stdout.txt'),'utf8').split(/\r?\n/);
const created=lines.filter(Boolean).map(x=>JSON.parse(x)).find(x=>x.type==='thread.started');
if(!created || !/^[0-9a-f-]{36}$/i.test(created.thread_id)) throw Error('No disposable thread evidence');
if([process.env.CODEX_THREAD_ID,process.env.CODEX_SESSION_ID].includes(created.thread_id)) throw Error('REFUSING active thread');
const env={...process.env,CODEX_HOME:path.join(__dirname,'isolated-home')};
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TOOL_CALL_ID']) delete env[key];
const exe=path.join(process.env.APPDATA||'C:/Users/tadao/AppData/Roaming','npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
console.log(JSON.stringify({targetDisposableThread:created.thread_id}));
const child=spawn(exe,['queue','--thread',created.thread_id,'--message','M0_QUEUE_PROBE: reply OK only.'],{env,cwd:path.join(__dirname,'role-fixture'),windowsHide:true,stdio:['ignore','pipe','pipe']});
let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
const timer=setTimeout(()=>child.kill(),5000);
child.on('close',code=>{clearTimeout(timer);const result={target:created.thread_id,exitCode:code,stdout,stderr};fs.writeFileSync(path.join(__dirname,'evidence/queue-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=code??2;});
