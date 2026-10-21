const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const admin=require('./admin.cjs');const {call}=require('./rpc.cjs');const {parse,normalizePrompt}=require('./protocol.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const operatorFile=path.join(__dirname,'runtime/operator.json');const operator=JSON.parse(fs.readFileSync(operatorFile,'utf8'));
 const codex=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/codex-worker.json'),'utf8'));
 const invoke=(method,params)=>call(operator.pipe,method,{...params,sessionId:operator.id,generation:operator.generation,token:operator.token});
 await admin('edge.connect',{origin:operator.id,target:codex.id});
 const requestId=crypto.randomUUID();const answer='LATE_OK_'+crypto.randomBytes(4).toString('hex');
 const body='Reply exactly '+answer+' using stcore reply for this request. This is a deadline/late-reply test. Do not send or ask another peer.';
 const before=Date.now();let stdout='',stderr='';
 const processResult=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[path.join(__dirname,'cli.cjs'),'--session-file',operatorFile,'ask',codex.id,body,'--request-id',requestId,'--timeout-ms','1'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const timer=setTimeout(()=>{child.kill();reject(Error('ask child exceeded 5s'))},5000);
  child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.on('error',reject);
  child.on('close',code=>{clearTimeout(timer);resolve({code,elapsedMs:Date.now()-before})});
 });
 const expired=JSON.parse(stdout);assert.equal(processResult.code,3);assert.equal(expired.outcome,'unknown');assert.equal(expired.reason,'client_deadline');
 const partial={at:new Date().toISOString(),phase:'waiting_for_late_reply',requestId,processResult,initialOutcome:expired.outcome,deliveryAtDeadline:expired.delivery_state};
 fs.writeFileSync(path.join(__dirname,'evidence/robustness-partial.json'),JSON.stringify(partial,null,2));console.log(JSON.stringify(partial));
 let final=expired;const deadline=Date.now()+45000;
 while(final.outcome==='unknown'&&Date.now()<deadline){await wait(250);final=await invoke('status',{requestId});}
 assert.equal(final.outcome,'replied');assert.equal(final.reason,'late_reply');assert.equal(final.result,answer);
 const raw=fs.readFileSync(path.join(__dirname,'runtime/hook-observations.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
 const submits=raw.filter(x=>x.payload.hook_event_name==='UserPromptSubmit'&&parse(normalizePrompt('codex',x.payload.prompt))?.requestId===requestId);
 const turns=[...new Set(submits.map(x=>x.payload.turn_id))];assert.equal(turns.length,1);
 const neverLaunched=await admin('session.create',{name:'T7 cancel target (no TUI attached)',provider:'claude'});
 await admin('edge.connect',{origin:operator.id,target:neverLaunched.id});
 const cancelId=crypto.randomUUID();const cancelBody='Must never be delivered: cancel before attachment.';
 const queued=await invoke('send',{target:neverLaunched.id,body:cancelBody,requestId:cancelId});assert.equal(queued.delivery_state,'queued');
 const cancelled=await invoke('cancel',{requestId:cancelId});assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.delivery_state,'queued');
 const duplicate=await invoke('send',{target:neverLaunched.id,body:cancelBody,requestId:cancelId});assert.equal(duplicate.outcome,'cancelled');
 await wait(700);const cancelFinal=await invoke('status',{requestId:cancelId});assert.equal(cancelFinal.delivery_state,'queued');assert.equal(cancelFinal.outcome,'cancelled');
 const evidence={at:new Date().toISOString(),lateReply:{requestId,processResult,initialOutcome:expired.outcome,deliveryAtDeadline:expired.delivery_state,finalOutcome:final.outcome,reason:final.reason,result:final.result,distinctSubmittedTurns:turns},cancelBeforeDelivery:{requestId:cancelId,targetNotAttached:true,deliveryState:cancelFinal.delivery_state,outcome:cancelFinal.outcome,idempotentDuplicateOutcome:duplicate.outcome}};
 fs.writeFileSync(path.join(__dirname,'evidence/robustness.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
