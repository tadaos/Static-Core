const fs=require('node:fs');const path=require('node:path');const {spawn}=require('node:child_process');
const {call}=require('./rpc.cjs');const {cleanEnv}=require('./env.cjs');
const claudeReadiness=require('./claude-readiness.cjs');
function run(file,args,{timeoutMs=5000,env=cleanEnv()}={}) {
  return new Promise((resolve,reject)=>{
    let output='';let error='';let settled=false;
    const child=spawn(file,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const timer=setTimeout(()=>{child.kill();finish(Object.assign(Error('Delivery command deadline'),{code:'DELIVERY_TIMEOUT'}));},timeoutMs);
    function finish(err,result){if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(result)}
    child.stdout.on('data',d=>{output=(output+d).slice(-65536)});child.stderr.on('data',d=>{error=(error+d).slice(-2048)});
    child.on('error',e=>finish(e));child.on('close',code=>finish(null,{code,stdout:output,stderr:error}));
  });
}
async function harness(method,params={}) {
  const connection=JSON.parse(fs.readFileSync(path.join(__dirname,'../harness/connection.json'),'utf8'));
  return call(connection.pipe,method,{...params,token:connection.token});
}
async function liveSession(session) {
  const epoch=await harness('ping');
  if(epoch.pid!==session.harness_epoch)throw Object.assign(Error('Harness restarted; refusing reused session id'),{code:'TARGET_NOT_ATTACHED'});
  const sessions=await harness('list');const target=sessions.find(s=>s.id===session.harness_id);
  if(!target||target.exit||target.program!==session.provider)throw Object.assign(Error('Target exited or mismatched'),{code:'TARGET_EXITED'});
  return target;
}
async function deliverToCodex(session,text,onAttempt) {
  await liveSession(session);
  if(session.bootstrap_state!=='ready'||!session.provider_id)return {deferred:true,reason:'awaiting_bootstrap'};
  if(!onAttempt())return {skipped:true};
  const js=path.join(process.env.APPDATA,'npm/node_modules/@openai/codex/bin/codex.js');
  const result=await run(process.execPath,[js,'queue','--thread',session.provider_id,'--message',text]);
  if(result.code!==0)throw Object.assign(Error('codex queue nonzero; effect unknown'),{code:'QUEUE_NONZERO'});
  return {queuedNative:true};
}
async function deliverToClaude(session,text,onAttempt) {
  await liveSession(session);
  const before=await harness('screen',{id:session.harness_id});
  const ready=await claudeReadiness(session,before,{phase:'before-paste',text});
  if(!ready?.ready)return {deferred:true,reason:ready?.reason||'claude_not_ready'};
  if(!onAttempt())return {skipped:true};
  await harness('write',{id:session.harness_id,data:'\x1b[200~'+text+'\x1b[201~'});
  // The detector must wait for the parsed emulator state, verify the exact
  // pasted body and retain input ownership; a fixed delay is NOT readiness.
  const after=await harness('screen',{id:session.harness_id});
  const confirm=await claudeReadiness(session,after,{phase:'before-enter',text});
  if(!confirm?.ready)throw Object.assign(Error('Paste submitted status unknown; Enter withheld'),{code:'PASTE_UNCONFIRMED'});
  await harness('write',{id:session.harness_id,data:'\r'});
  return {injected:true};
}
module.exports={run,harness,liveSession,deliverToCodex,deliverToClaude};
