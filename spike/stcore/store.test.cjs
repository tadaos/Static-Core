const test=require('node:test');const assert=require('node:assert/strict');const {Store}=require('./store.cjs');
const {render,bootstrap,hash,normalizePrompt}=require('./protocol.cjs');const {cleanEnv}=require('./env.cjs');
function fixture(){
 const store=new Store(':memory:');const a=store.createSession({name:'origin',provider:'claude'});const b=store.createSession({name:'target',provider:'codex'});
 store.connect(a.id,b.id);
 const actor=s=>store.authenticate({sessionId:s.id,token:s.token,generation:s.generation});
 return {store,a,b,aa:actor(a),bb:actor(b)};
}
function bind(s,actor,providerId='test-provider') {s.hook(actor,{hook_event_name:'SessionStart',session_id:providerId,source:'startup'});}
function submit(s,actor,r,turn='turn-1'){return s.hook(actor,{hook_event_name:'UserPromptSubmit',session_id:'test-provider',turn_id:turn,prompt:render(r)});}
test('session token + generation and edge authenticate independently',()=>{
 const {store,a,b,aa}=fixture();try{
 assert.throws(()=>store.authenticate({sessionId:a.id,token:b.token,generation:a.generation}),/Unauthorized/);
 assert.throws(()=>store.authenticate({sessionId:a.id,token:a.token,generation:'stale'}),/Unauthorized/);
 assert.throws(()=>store.send(aa,{target:a.id,body:'x'}),/No send capability/);
 }finally{store.close()}
});
test('same id is idempotent; changed target/body conflicts',()=>{
 const {store,aa,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'ação 🧪',requestId:'request-0001'});
 assert.equal(r.body_hash,hash('ação 🧪'));
 assert.equal(store.send(aa,{target:b.id,body:'ação 🧪',requestId:r.request_id}).request_id,r.request_id);
 assert.equal(store.db.prepare('SELECT COUNT(*) n FROM requests').get().n,1);
 assert.throws(()=>store.send(aa,{target:b.id,body:'different',requestId:r.request_id}),/conflict/);
 }finally{store.close()}
});
test('deadline keeps queued work and accepts late reply without redelivery',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});const expired=store.timeout(aa,r.request_id);
 assert.equal(expired.outcome,'unknown');assert.equal(expired.delivery_state,'queued');assert.ok(store.next(b.id));
 store.markInjected(r.request_id);assert.equal(store.next(b.id),undefined);
 const reply=store.reply(bb,{requestId:r.request_id,text:'complete answer\nline2'});
 assert.equal(reply.outcome,'replied');assert.equal(reply.reason,'late_reply');
 }finally{store.close()}
});
test('reply before hook never regresses outcome; exact repeat succeeds, conflicting reply fails',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});store.markInjected(r.request_id);
 store.reply(bb,{requestId:r.request_id,text:'answer'});bind(store,bb);submit(store,bb,r);
 const result=store.request(r.request_id);assert.equal(result.outcome,'replied');assert.equal(result.delivery_state,'submitted');
 assert.equal(store.reply(bb,{requestId:r.request_id,text:'answer'}).result,'answer');
 assert.throws(()=>store.reply(bb,{requestId:r.request_id,text:'changed'}),/Conflicting/);
 }finally{store.close()}
});
test('only expected target can reply and know request content',()=>{
 const {store,aa,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});
 assert.throws(()=>store.reply(aa,{requestId:r.request_id,text:'forged'}),/Only expected target/);
 const stranger=store.createSession({name:'stranger',provider:'claude'});
 assert.throws(()=>store.authorizeRequest(stranger,r.request_id),/forbidden/);
 }finally{store.close()}
});
test('envelope must match entire prompt and hash; duplicate turn rejected',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});bind(store,bb);
 assert.throws(()=>store.hook(bb,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',turn_id:'t',prompt:render(r)+' extra human text'}),/Envelope mismatch/);
 const tampered=render(r).replace('"target":"'+b.id+'"','"target":"wrong"');
 assert.throws(()=>store.hook(bb,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',turn_id:'t',prompt:tampered}),/Envelope mismatch/);
 submit(store,bb,r);assert.throws(()=>submit(store,bb,r,'other-turn'),/another turn/);
 }finally{store.close()}
});
test('Stop is candidate only; unrelated turn never attaches diagnostic answer',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});bind(store,bb);submit(store,bb,r);
 store.hook(bb,{session_id:'test-provider',hook_event_name:'Stop',turn_id:'other',last_assistant_message:'wrong'});
 assert.equal(store.request(r.request_id).candidate,null);
 store.hook(bb,{session_id:'test-provider',hook_event_name:'Stop',turn_id:'turn-1',last_assistant_message:'candidate'});
 assert.equal(store.request(r.request_id).candidate,'candidate');assert.equal(store.request(r.request_id).outcome,'pending');assert.equal(store.request(r.request_id).result,null);
 }finally{store.close()}
});
test('no turn_id Stop cannot correlate to Claude request',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});bind(store,bb);
 store.hook(bb,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',prompt:render(r)});
 assert.equal(store.hook(bb,{session_id:'test-provider',hook_event_name:'Stop',last_assistant_message:'unproven'}).verdict,'uncorrelated_stop_no_turn_id');
 assert.equal(store.request(r.request_id).candidate,null);
 }finally{store.close()}
});
test('bootstrap binds UUID but only matching Stop releases Codex',()=>{
 const {store,bb,b}=fixture();try{
 bind(store,bb);assert.equal(store.session(b.id).bootstrap_state,'awaiting');
 store.hook(bb,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',turn_id:'boot',prompt:bootstrap(store.session(b.id))});
 store.hook(bb,{session_id:'test-provider',hook_event_name:'Stop',turn_id:'unrelated',last_assistant_message:'STCORE_READY_'+b.bootstrap_nonce});
 assert.equal(store.session(b.id).bootstrap_state,'submitted');
 store.hook(bb,{session_id:'test-provider',hook_event_name:'Stop',turn_id:'boot',last_assistant_message:'STCORE_READY_'+b.bootstrap_nonce});
 assert.equal(store.session(b.id).bootstrap_state,'ready');
 assert.throws(()=>bind(store,bb,'another-provider'),/conflict/);
 }finally{store.close()}
});
test('target exit before attempt fails; ambiguous attempt remains unknown',()=>{
 const {store,aa,b}=fixture();try{
 const first=store.send(aa,{target:b.id,body:'x'});store.deliveryError(first.request_id,'target_exited',true);assert.equal(store.request(first.request_id).outcome,'failed');
 const second=store.send(aa,{target:b.id,body:'y'});store.markInjected(second.request_id);store.deliveryError(second.request_id,'queue_deadline',false);
 assert.equal(store.request(second.request_id).outcome,'unknown');assert.equal(store.next(b.id),undefined);
 }finally{store.close()}
});
test('cancel stops queued send; later reply is retained separately without success',()=>{
 const {store,aa,bb,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});store.cancel(aa,r.request_id);assert.equal(store.next(b.id),undefined);
 const result=store.reply(bb,{requestId:r.request_id,text:'arrived late'});assert.equal(result.outcome,'cancelled');assert.equal(result.result,null);assert.equal(result.late_result,'arrived late');
 }finally{store.close()}
});
test('restart suspends old identities and never silently replays uncertain delivery',()=>{
 const {store,aa,a,b}=fixture();try{
 const r=store.send(aa,{target:b.id,body:'x'});store.markInjected(r.request_id);store.recover();
 assert.equal(store.request(r.request_id).outcome,'unknown');assert.equal(store.next(b.id),undefined);
 assert.throws(()=>store.authenticate({sessionId:a.id,token:a.token,generation:a.generation}),/Unauthorized/);
 }finally{store.close()}
});
test('child environment strips inherited agent/host identities',()=>{
 assert.deepEqual(cleanEnv({PATH:'ok',USERPROFILE:'user',CLAUDE_CODE_MESSAGING_TOKEN:'secret',MAESTRI_PIPE:'parent',CODEX_THREAD_ID:'parent',STCORE_TOKEN:'parent'}),{PATH:'ok',USERPROFILE:'user'});
});
test('Claude exact paste wrapper normalizes; prompt_id correlates Stop without session guessing',()=>{
 const {store,aa,a,b}=fixture();try{
 store.connect(b.id,a.id);const bb=store.session(b.id);
 const r=store.send(bb,{target:a.id,body:'multiline\ncorpo ação'});bind(store,aa);
 const wrapped='\n\n<pasted_content id="e3ec">\n'+render(r)+'\n</pasted_content id="e3ec">\n';
 assert.equal(normalizePrompt('claude',wrapped),render(r));assert.equal(normalizePrompt('codex',wrapped),wrapped);
 store.hook(aa,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',prompt_id:'claude-prompt-1',prompt:wrapped});
 assert.equal(store.request(r.request_id).delivery_state,'submitted');assert.equal(store.request(r.request_id).submitted_turn,'prompt:claude-prompt-1');
 store.hook(aa,{session_id:'test-provider',hook_event_name:'Stop',prompt_id:'different',last_assistant_message:'wrong'});
 assert.equal(store.request(r.request_id).candidate,null);
 store.hook(aa,{session_id:'test-provider',hook_event_name:'Stop',prompt_id:'claude-prompt-1',last_assistant_message:'diagnostic'});
 assert.equal(store.request(r.request_id).candidate,'diagnostic');assert.equal(store.request(r.request_id).outcome,'pending');
 }finally{store.close()}
});
test('Claude wrapper cannot hide surrounding text, mismatched id or edited envelope',()=>{
 const original='STCORE_REQUEST_V1 {}\nscaffold';
 const wrap='<pasted_content id="abc">\n'+original+'\n</pasted_content id="abc">';
 assert.equal(normalizePrompt('claude','human prefix\n'+wrap),'human prefix\n'+wrap);
 assert.equal(normalizePrompt('claude',wrap+'\nhuman suffix'),wrap+'\nhuman suffix');
 const mismatch=wrap.replace('id="abc">','id="different">');assert.equal(normalizePrompt('claude',mismatch),mismatch);
 const {store,aa,a,b}=fixture();try{
 store.connect(b.id,a.id);const r=store.send(store.session(b.id),{target:a.id,body:'real'});bind(store,aa);
 const edited='<pasted_content id="abc">\n'+render(r)+' human edit\n</pasted_content id="abc">';
 assert.throws(()=>store.hook(aa,{session_id:'test-provider',hook_event_name:'UserPromptSubmit',prompt_id:'p',prompt:edited}),/Envelope mismatch/);
 assert.equal(store.request(r.request_id).delivery_state,'queued');
 }finally{store.close()}
});
