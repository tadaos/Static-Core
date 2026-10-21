const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const assert=require('node:assert/strict');
const admin=require('./admin.cjs');const {call}=require('./rpc.cjs');const {harness}=require('./delivery.cjs');const {detect}=require('../claude/t3/detector.cjs');
const {parse,normalizePrompt}=require('./protocol.cjs');const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 // Dedicated operator: a supervisor restart suspends older identities. Do not
 // reuse a credential just because its file is still present.
 const op=await admin('session.create',{name:'T7 busy-cancel operator (no TUI)',provider:'claude'});
 fs.writeFileSync(path.join(__dirname,'runtime/busy-operator.json'),JSON.stringify(op,null,2));
 const claude=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/claude-worker.json'),'utf8'));
 const rpc=(m,p)=>call(op.pipe,m,{...p,sessionId:op.id,generation:op.generation,token:op.token});
 const nonce=crypto.randomBytes(3).toString('hex');const busyId=crypto.randomUUID(),cancelId=crypto.randomUUID();
 await admin('edge.connect',{origin:op.id,target:claude.id});
 const firstBody='Read-only T7 busy/cancel test: reply exactly BUSY_FINISHED_'+nonce+' with stcore reply. Do not consult another peer.';
 await rpc('send',{target:claude.id,body:firstBody,requestId:busyId});
 let busyScreen,busyStatus,verdict;const until=Date.now()+30000;
 while(Date.now()<until){
  busyStatus=await rpc('status',{requestId:busyId});const screen=await harness('screen',{id:claude.harnessId});const v=detect(screen,{version:'2.1.305'});
  if(busyStatus.delivery_state==='submitted' && (v.reasons.includes('busy-spinner')||v.reasons.includes('busy'))){busyScreen=screen;verdict=v;break;}
  await wait(100);
 }
 assert.ok(busyScreen,'did not observe positively busy Claude after submission');
 const cancelBody='CANCEL_PROBE_'+nonce+': this request must be cancelled before any delivery.';
 const queued=await rpc('send',{target:claude.id,body:cancelBody,requestId:cancelId});assert.equal(queued.delivery_state,'queued');
 await wait(300);const stillQueued=await rpc('status',{requestId:cancelId});assert.equal(stillQueued.delivery_state,'queued');
 const cancelled=await rpc('cancel',{requestId:cancelId});assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.delivery_state,'queued');
 const duplicate=await rpc('send',{target:claude.id,body:cancelBody,requestId:cancelId});assert.equal(duplicate.outcome,'cancelled');
 let first=await rpc('status',{requestId:busyId});const deadline=Date.now()+45000;
 while(first.outcome==='pending'&&Date.now()<deadline){await wait(250);first=await rpc('status',{requestId:busyId});}
 assert.equal(first.outcome,'replied');assert.equal(first.result.replace(/\r?\n$/,''),'BUSY_FINISHED_'+nonce);
 const original=await rpc('status',{requestId:busyId});
 const repeatedCompleted=await rpc('send',{target:original.target,body:original.body,requestId:original.request_id});assert.equal(repeatedCompleted.outcome,'replied');assert.equal(repeatedCompleted.result,original.result);
 await wait(700);
 const final=await rpc('status',{requestId:cancelId});assert.equal(final.delivery_state,'queued');assert.equal(final.outcome,'cancelled');
 const events=fs.readFileSync(path.join(__dirname,'runtime/hook-observations.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
 const submitEvents=id=>events.filter(x=>x.payload.hook_event_name==='UserPromptSubmit'&&parse(normalizePrompt('claude',x.payload.prompt))?.requestId===id);
 assert.equal(submitEvents(cancelId).length,0);
 const repeatedTurns=[...new Set(submitEvents(original.request_id).map(x=>x.payload.prompt_id))];assert.equal(repeatedTurns.length,1);
 const evidence={at:new Date().toISOString(),busyRequest:busyId,busyObserved:{verdict,screen:busyScreen},cancelRequest:cancelId,stillQueuedAfter300ms:stillQueued.delivery_state,finalDelivery:final.delivery_state,finalOutcome:final.outcome,cancelSubmitCount:0,duplicateCancelledOutcome:duplicate.outcome,duplicateCompletedRequest:original.request_id,duplicateCompletedResultSame:repeatedCompleted.result===original.result,duplicateCompletedDistinctTurns:repeatedTurns};
 fs.writeFileSync(path.join(__dirname,'evidence/busy-cancel.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({...evidence,busyObserved:{verdict}},null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
