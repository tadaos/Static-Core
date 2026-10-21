// Two short queue messages to the disposable hook-probe TUI only.
const fs=require('node:fs');const path=require('node:path');const call=require('./harness-rpc.cjs');
const session=JSON.parse(fs.readFileSync(path.join(__dirname,'evidence/external-hooks-session.json'),'utf8'));
const eventFile=path.join(__dirname,'hooks-out/events.jsonl');
const events=()=>fs.readFileSync(eventFile,'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x));
const start=events().find(x=>x.probe==='external-hooks-v1'&&x.payload.hook_event_name==='SessionStart');
const thread=start?.payload.session_id;
if(!thread||[process.env.CODEX_THREAD_ID,process.env.CODEX_SESSION_ID].includes(thread))throw Error('Refusing thread');
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const js=path.join(process.env.APPDATA||'C:/Users/tadao/AppData/Roaming','npm/node_modules/@openai/codex/bin/codex.js');
const messages={idle:'STCORE_REQUEST {"requestId":"m0-queue-idle-001","body":"Return QUEUE_IDLE_OK only."}',busy:'STCORE_REQUEST {"requestId":"m0-queue-busy-002","body":"Return QUEUE_BUSY_OK only."}'};
const report={thread,tui:session.id,startedAt:new Date().toISOString(),eventsBefore:events().length,processes:[]};
async function queue(kind){
 const command='node '+quote(js)+' queue --thread '+quote(thread)+' --message '+quote(messages[kind]);
 const child=await call('spawn',{program:'pwsh',cwd:'codex-hooks',args:['-Command',command],cols:120,rows:36});
 report.processes.push({kind,at:new Date().toISOString(),...child});
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const idle=await call('screen',{id:session.id});
 if(idle.exit||!idle.lines.some(x=>x.includes('Ask Codex to do anything'))||idle.lines.some(x=>/Working \(/.test(x)))throw Error('Not positively idle');
 report.idleScreen=idle;
 await queue('idle');
 const deadline=Date.now()+25000;let busyQueued=false;
 while(Date.now()<deadline){
  const screen=await call('screen',{id:session.id});
  if(!busyQueued&&screen.lines.some(x=>/Working \(/.test(x))){report.busyObservedAt=new Date().toISOString();report.busyScreen=screen;await queue('busy');busyQueued=true;}
  const fresh=events().slice(report.eventsBefore).filter(x=>x.payload.session_id===thread);
  if(busyQueued&&fresh.filter(x=>x.payload.hook_event_name==='Stop').length>=2){report.events=fresh;report.finalScreen=screen;break;}
  await wait(120);
 }
 report.busyQueued=busyQueued;
 report.events=report.events||events().slice(report.eventsBefore);
 report.completedAt=new Date().toISOString();
 fs.writeFileSync(path.join(__dirname,'evidence/queue-live-result.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({thread,busyQueued,processes:report.processes,events:report.events.map(x=>({at:x.observedAt,event:x.payload.hook_event_name,turn:x.payload.turn_id,prompt:x.payload.prompt,result:x.payload.last_assistant_message}))},null,2));
})().catch(e=>{fs.writeFileSync(path.join(__dirname,'evidence/queue-live-result.json'),JSON.stringify({...report,error:e.message},null,2));console.error(e.message);process.exitCode=1});
