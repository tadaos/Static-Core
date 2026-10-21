// No PTY writes: prove cancellation while an existing unconfirmed paste blocks
// Claude's input. This is input-busy, explicitly NOT a model-busy claim.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const assert=require('node:assert/strict');
const {call}=require('./rpc.cjs');const {harness}=require('./delivery.cjs');const {detect}=require('../claude/t3/detector.cjs');const {parse,normalizePrompt}=require('./protocol.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const op=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/operator.json'),'utf8'));const claude=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/claude-worker.json'),'utf8'));
 const rpc=(m,p)=>call(op.pipe,m,{...p,sessionId:op.id,generation:op.generation,token:op.token});
 const screen=await harness('screen',{id:claude.harnessId});const detector=detect(screen,{version:'2.1.305'});
 assert.ok(detector.reasons.includes('input-not-empty'),'Expected occupied input');assert.ok(!detector.ready);
 const requestId=crypto.randomUUID();const body='QUEUED_CANCEL_INPUT_'+crypto.randomBytes(4).toString('hex')+': must never be delivered.';
 const initial=await rpc('send',{target:claude.id,body,requestId});assert.equal(initial.delivery_state,'queued');
 await wait(300);const beforeCancel=await rpc('status',{requestId});assert.equal(beforeCancel.delivery_state,'queued');
 const cancelled=await rpc('cancel',{requestId});assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.delivery_state,'queued');
 const repeated=await rpc('send',{target:claude.id,body,requestId});assert.equal(repeated.outcome,'cancelled');
 const originalId=JSON.parse(fs.readFileSync(path.join(__dirname,'evidence/roundtrip-request.json'),'utf8')).requestId;
 const original=await rpc('status',{requestId:originalId});const repeatedCompleted=await rpc('send',{target:original.target,body:original.body,requestId:originalId});assert.equal(repeatedCompleted.outcome,'replied');assert.equal(repeatedCompleted.result,original.result);
 await wait(700);const final=await rpc('status',{requestId});assert.equal(final.delivery_state,'queued');assert.equal(final.outcome,'cancelled');
 const events=fs.readFileSync(path.join(__dirname,'runtime/hook-observations.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
 const submits=id=>events.filter(x=>x.payload.hook_event_name==='UserPromptSubmit'&&parse(normalizePrompt('claude',x.payload.prompt))?.requestId===id);
 assert.equal(submits(requestId).length,0);const completedTurns=[...new Set(submits(originalId).map(x=>x.payload.prompt_id))];assert.equal(completedTurns.length,1);
 const evidence={at:new Date().toISOString(),kind:'input-busy NOT model-busy',requestId,detector,screen,deliveryState:final.delivery_state,outcome:final.outcome,cancelSubmitCount:0,repeatedCancelledOutcome:repeated.outcome,repeatedCompletedRequest:originalId,repeatedCompletedDistinctTurns:completedTurns};
 fs.writeFileSync(path.join(__dirname,'evidence/input-cancel.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({...evidence,screen:undefined},null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
