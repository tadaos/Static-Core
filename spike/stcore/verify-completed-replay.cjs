// Verify the ALREADY completed busy request; no fresh model request is needed.
const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');const {call}=require('./rpc.cjs');const {parse,normalizePrompt}=require('./protocol.cjs');
(async()=>{
 const file=path.join(__dirname,'evidence/busy-cancel.json');const e=JSON.parse(fs.readFileSync(file,'utf8'));
 const op=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/busy-operator.json'),'utf8'));
 const rpc=(m,p)=>call(op.pipe,m,{...p,sessionId:op.id,token:op.token,generation:op.generation});
 const original=await rpc('status',{requestId:e.busyRequest});
 const repeated=await rpc('send',{target:original.target,body:original.body,requestId:original.request_id});assert.equal(repeated.outcome,'replied');assert.equal(repeated.result,original.result);
 await new Promise(r=>setTimeout(r,700));
 const events=fs.readFileSync(path.join(__dirname,'runtime/hook-observations.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
 const turns=[...new Set(events.filter(x=>x.payload.hook_event_name==='UserPromptSubmit'&&parse(normalizePrompt('claude',x.payload.prompt))?.requestId===original.request_id).map(x=>x.payload.prompt_id))];assert.equal(turns.length,1);
 Object.assign(e,{completedReplayVerifiedAt:new Date().toISOString(),duplicateCompletedResultSame:true,duplicateCompletedDistinctTurns:turns});fs.writeFileSync(file,JSON.stringify(e,null,2));
 console.log(JSON.stringify({requestId:original.request_id,repeatedOutcome:repeated.outcome,resultUnchanged:true,distinctTurns:turns}));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
