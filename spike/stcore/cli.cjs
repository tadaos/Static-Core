#!/usr/bin/env node
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const {call,authFromEnv}=require('./rpc.cjs');
async function main() {
  const argv=process.argv.slice(2);let env=process.env;let admin=false;
  if(argv[0]==='--admin'){admin=true;argv.shift()}
  if(argv[0]==='--session-file'){
    argv.shift();const record=JSON.parse(fs.readFileSync(argv.shift(),'utf8'));
    env={...process.env,STCORE_PIPE:record.pipe,STCORE_SESSION:record.id,STCORE_TOKEN:record.token,STCORE_GENERATION:record.generation};
  }
  const command=argv.shift();
  if(command==='hook'){await require('./hook.cjs').runHook();return;}
  let pipe,auth;
  if(admin){const info=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/connection.json'),'utf8'));pipe=info.pipe;auth={token:info.token}}
  else ({pipe,auth}=authFromEnv(env));
  const rpc=(method,params={})=>call(pipe,method,{...params,...auth});
  let result;
  if(command==='rpc')result=await rpc(argv.shift(),JSON.parse(argv.join(' ')||'{}'));
  else if(command==='list')result=await rpc('list');
  else if(command==='status'||command==='cancel')result=await rpc(command,{requestId:argv[0]});
  else if(command==='reply'){
    const requestId=argv.shift();const text=argv[0]==='--stdin'?fs.readFileSync(0,'utf8'):argv[0]==='--file'?fs.readFileSync(argv[1],'utf8'):argv.join(' ');
    result=await rpc('reply',{requestId,text});
  } else if(command==='send'||command==='ask'){
    const target=argv.shift();let timeoutMs=30000;let requestId=crypto.randomUUID();let body;const words=[];
    for(let i=0;i<argv.length;i++){
      if(argv[i]==='--timeout-ms')timeoutMs=Number(argv[++i]);
      else if(argv[i]==='--request-id')requestId=argv[++i];
      else if(argv[i]==='--file')body=fs.readFileSync(argv[++i],'utf8');
      else if(argv[i]==='--stdin')body=fs.readFileSync(0,'utf8');
      else words.push(argv[i]);
    }
    if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw Error('timeout-ms must be 1..60000');
    body=body??words.join(' ');
    // Caller gets the id even when the RPC acknowledgement is lost; no resend.
    process.stderr.write(JSON.stringify({requestId})+'\n');
    result=await rpc('send',{target,body,requestId});
    if(command==='ask'){
      const deadline=Date.now()+timeoutMs;
      while(result.outcome==='pending'&&Date.now()<deadline){
        await new Promise(r=>setTimeout(r,Math.min(200,Math.max(1,deadline-Date.now()))));
        result=await rpc('status',{requestId});
      }
      if(result.outcome==='pending')result=await rpc('expire',{requestId});
      if(result.outcome!=='replied')process.exitCode=result.outcome==='unknown'?3:result.outcome==='failed'?4:5;
    }
  } else throw Error('Usage: stcore send|ask <target> [body|--file|--stdin] [--request-id id] [--timeout-ms n]; reply <requestId> [text|--stdin|--file]; status|list; --admin rpc <method> <json>');
  console.log(JSON.stringify(result,null,2));
}
main().catch(e=>{console.error(JSON.stringify({error:e.message,code:e.code||'CLI_ERROR'}));process.exitCode=2});
