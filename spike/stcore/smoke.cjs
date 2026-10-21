// Transport/contract smoke only: simulated sessions, no model or PTY injection.
const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');
const admin=require('./admin.cjs');const {call}=require('./rpc.cjs');const {render}=require('./protocol.cjs');
(async()=>{
 const a=await admin('session.create',{name:'smoke simulated origin',provider:'claude'});
 const b=await admin('session.create',{name:'smoke simulated target',provider:'claude'});
 const invoke=(s,m,p={})=>call(s.pipe,m,{...p,sessionId:s.id,generation:s.generation,token:s.token});
 await admin('edge.connect',{origin:a.id,target:b.id});
 const request=await invoke(a,'send',{target:b.id,body:'ação 🧪\ncomplete answer test',requestId:'smoke-'+Date.now()});
 const repeat=await invoke(a,'send',{target:b.id,body:request.body,requestId:request.request_id});assert.equal(repeat.request_id,request.request_id);
 await assert.rejects(call(a.pipe,'list',{sessionId:a.id,generation:a.generation,token:'wrong'}),/Unauthorized/);
 await invoke(b,'hook',{payload:{hook_event_name:'SessionStart',session_id:'SIMULATED-PEER-NOT-AN-LLM',source:'startup'}});
 await invoke(a,'expire',{requestId:request.request_id});
 const early=await invoke(b,'reply',{requestId:request.request_id,text:'ação integral\nsegunda linha'});assert.equal(early.outcome,'replied');assert.equal(early.reason,'late_reply');
 await invoke(b,'hook',{payload:{hook_event_name:'UserPromptSubmit',session_id:'SIMULATED-PEER-NOT-AN-LLM',turn_id:'SIMULATED-TURN',prompt:render(request)}});
 const final=await invoke(a,'status',{requestId:request.request_id});assert.equal(final.outcome,'replied');assert.equal(final.delivery_state,'submitted');
 const evidence={test:'SIMULATED transport/contract, not a real model round-trip',at:new Date().toISOString(),requestId:request.request_id,deliveryState:final.delivery_state,outcome:final.outcome,result:final.result,checks:['authenticated connection','bad token rejected','idempotent send','client timeout without cancellation','late reply','reply before hook','no outcome regression']};
 fs.mkdirSync(path.join(__dirname,'evidence'),{recursive:true});fs.writeFileSync(path.join(__dirname,'evidence/smoke.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
})().catch(e=>{console.error(e.message);process.exitCode=1});
