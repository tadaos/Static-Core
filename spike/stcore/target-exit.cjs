const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const assert=require('node:assert/strict');
const {call}=require('./rpc.cjs');const {harness}=require('./delivery.cjs');const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const op=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/operator.json'),'utf8'));const target=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/codex-worker.json'),'utf8'));
 const rpc=(m,p)=>call(op.pipe,m,{...p,sessionId:op.id,generation:op.generation,token:op.token});
 const live=(await harness('list')).find(x=>x.id===target.harnessId);
 assert.ok(live&&!live.exit&&live.program==='codex'&&live.args.some(x=>x.includes(target.id)),'Refusing to kill an unrelated/reused harness session');
 const requestId=crypto.randomUUID();await rpc('send',{target:target.id,body:'T7 target-exit probe. If still running, reply TARGET_EXIT_PROBE using stcore reply. Do not call another peer.',requestId});
 let row;const deadline=Date.now()+5000;
 while(Date.now()<deadline){row=await rpc('status',{requestId});if(row.delivery_state!=='queued')break;await wait(10);}
 assert.equal(row.delivery_state,'injected_unconfirmed','Need the attempt window, not a different phase');
 const killAt=new Date().toISOString();await harness('kill',{id:target.harnessId});
 await wait(2500);const processState=await harness('screen',{id:target.harnessId});const observed=await rpc('status',{requestId});
 const expectedObserved=observed.outcome==='unknown'&&observed.reason==='target_exited';
 const afterExpire=observed.outcome==='pending'?await rpc('expire',{requestId}):observed;
 const evidence={at:new Date().toISOString(),requestId,target:target.id,harnessId:target.harnessId,atKill:{time:killAt,deliveryState:row.delivery_state,outcome:row.outcome},harnessExit:processState.exit,after2500ms:{deliveryState:observed.delivery_state,outcome:observed.outcome,reason:observed.reason},expected:{outcome:'unknown',reason:'target_exited'},passed:expectedObserved,afterExplicitExpire:{outcome:afterExpire.outcome,reason:afterExpire.reason},limitation:'No post-delivery liveness watchdog in this prototype. Never resume this killed disposable thread or retry the queued request.'};
 fs.writeFileSync(path.join(__dirname,'evidence/target-exit.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
 process.exitCode=expectedObserved?0:1;
})().catch(e=>{console.error(e.stack);process.exitCode=2});
