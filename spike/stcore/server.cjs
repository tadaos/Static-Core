const net=require('node:net');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const {Store,secret,fail}=require('./store.cjs');const {render}=require('./protocol.cjs');
const {run,harness,deliverToCodex,deliverToClaude}=require('./delivery.cjs');
const runtime=path.join(__dirname,'runtime');fs.mkdirSync(runtime,{recursive:true});
const store=new Store(path.join(runtime,'requests.sqlite'));store.recover();
const pipe='\\\\.\\pipe\\stcore-t7-'+process.pid+'-'+crypto.randomBytes(4).toString('hex');const adminToken=secret();
let ready=false;const draining=new Set();
async function drain(id) {
  if(draining.has(id)||!ready)return;draining.add(id);
  try {
    for(let count=0;count<32;count++) {
      const s=store.session(id);if(!s?.active||!s.harness_id)break;
      const r=store.next(id);if(!r)break;
      try {
        const deliver=s.provider==='codex'?deliverToCodex:s.provider==='claude'?deliverToClaude:null;
        if(!deliver)break;
        const result=await deliver(s,render(r),()=>store.markInjected(r.request_id));
        if(result?.deferred)break;
      } catch(e) {
        const definite=['TARGET_EXITED','TARGET_NOT_ATTACHED'].includes(e.code) && store.request(r.request_id).delivery_state==='queued';
        store.deliveryError(r.request_id,String(e.code||'delivery_error'),definite);
        // Ambiguous failures never retry automatically.
        if(store.request(r.request_id).delivery_state==='queued')break;
      }
    }
  } finally {draining.delete(id)}
}
function auth(params) {
  if(typeof params.token==='string'&&params.token===adminToken)return 'admin';
  return store.authenticate(params);
}
async function dispatch(method,p) {
  if(!ready)fail('Supervisor initializing');
  const actor=auth(p);let result;
  if(method==='ping')return {pong:true,pid:process.pid};
  if(method==='list')return store.list(actor);
  if(method==='session.create') {
    if(actor!=='admin')fail('Admin required',-32003);
    if(p.provider==='fake')fail('Fake sessions are test-only');
    result=store.createSession(p);return {...result,pipe};
  }
  if(method==='session.attach') {
    if(actor!=='admin')fail('Admin required',-32003);
    const epoch=await harness('ping');result=store.attach(p.id,p.harnessId,epoch.pid);void drain(p.id);return result;
  }
  if(method==='edge.connect') {if(actor!=='admin')fail('Admin required',-32003);store.connect(p.origin,p.target);return {ok:true};}
  if(method==='send') {if(actor==='admin')fail('Send requires originating session');result=store.send(actor,p);void drain(result.target);return result;}
  if(method==='status')return store.authorizeRequest(actor,p.requestId);
  if(method==='expire')return store.timeout(actor,p.requestId);
  if(method==='cancel')return store.cancel(actor,p.requestId);
  if(method==='reply') {if(actor==='admin')fail('Reply requires expected session');return store.reply(actor,p);}
  if(method==='hook') {
    if(actor==='admin')fail('Hook requires session');result=store.hook(actor,p.payload);void drain(actor.id);return result;
  }
  fail('Method not found',-32601);
}
const server=net.createServer(socket=>{
  let buffer='';let pending=0;socket.setEncoding('utf8');socket.setTimeout(5000,()=>socket.destroy());socket.on('error',()=>{});
  socket.on('data',chunk=>{
    buffer+=chunk;if(Buffer.byteLength(buffer)>262144)return socket.destroy();
    let i;while((i=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(++pending>16)return socket.destroy();
      let req;try{req=JSON.parse(line)}catch{pending--;socket.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');continue}
      Promise.resolve().then(()=>{
        if(req.jsonrpc!=='2.0'||req.id===undefined||typeof req.method!=='string'||!req.params||typeof req.params!=='object')fail('Invalid request',-32600);
        return dispatch(req.method,req.params);
      }).then(result=>({result}),e=>({error:{code:Number.isInteger(e.code)?e.code:-32000,message:e.message}})).then(payload=>{
        pending--;if(!socket.destroyed)socket.write(JSON.stringify({jsonrpc:'2.0',id:req.id??null,...payload})+'\n');
      });
    }
  });
});
server.on('error',e=>{console.error('server:',e.code||e.message);clearInterval(timer);store.close();process.exitCode=1});
server.listen(pipe,async()=>{
  try {
    if(process.platform!=='win32')throw Error('T7 prototype requires Windows ACL validation');
    const acl=await run('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'pipe-acl.ps1'),'-PipePath',pipe]);
    if(acl.code!==0)throw Error('ACL helper failed: '+acl.stderr.slice(0,500));
    fs.writeFileSync(path.join(runtime,'acl-evidence.json'),acl.stdout.trim());
    fs.writeFileSync(path.join(runtime,'connection.json'),JSON.stringify({pipe,token:adminToken,pid:process.pid,protocolVersion:1},null,2));
    ready=true;console.log(JSON.stringify({ready:true,pid:process.pid,pipe,sqlite:'node:sqlite',aclApplied:true}));
  }catch(e){console.error(e.message);clearInterval(timer);server.close(()=>store.close());process.exitCode=1}
});
const timer=setInterval(()=>{if(!ready)return;for(const s of store.db.prepare("SELECT id FROM sessions WHERE active=1").all())void drain(s.id)},500);
function close(){clearInterval(timer);ready=false;server.close(()=>{store.close();process.exit(0)});setTimeout(()=>process.exit(1),2000).unref()}
process.on('SIGINT',close);process.on('SIGTERM',close);
