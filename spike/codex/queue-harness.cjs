const call=require('./harness-rpc.cjs');const fs=require('node:fs');const path=require('node:path');
const evidence=JSON.parse(fs.readFileSync(path.join(__dirname,'evidence/external-role-resume.json'),'utf8'));
const thread=evidence.resume;
if(!/^[0-9a-f-]{36}$/i.test(thread)||[process.env.CODEX_THREAD_ID,process.env.CODEX_SESSION_ID].includes(thread))throw Error('Refusing non-disposable thread');
const kind=process.argv[2]||'idle';if(!['idle','busy'].includes(kind))throw Error('mode');
const message=kind==='idle'?'M0_IDLE_QUEUE: Return IDLE_QUEUE_OK only.':'M0_BUSY_QUEUE: Return BUSY_QUEUE_OK only.';
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const js=path.join(process.env.APPDATA||'C:/Users/tadao/AppData/Roaming','npm/node_modules/@openai/codex/bin/codex.js');
const command='node '+quote(js)+' queue --thread '+quote(thread)+' --message '+quote(message);
call('spawn',{program:'pwsh',cwd:'codex-roles',args:['-Command',command],cols:120,rows:36}).then(r=>{
 fs.writeFileSync(path.join(__dirname,'evidence/queue-'+kind+'-process.json'),JSON.stringify({...r,target:thread,message},null,2));console.log(JSON.stringify({...r,target:thread}));
}).catch(e=>{console.error(e.message);process.exitCode=1});
