// NEW dispatcher: separate from the previously trusted Codex observer.
// Must be reviewed/trusted independently; never mutate the old trusted script.
const fs=require('node:fs');const path=require('node:path');const {sessionCall}=require('./rpc.cjs');
async function runHook() {
  let done=false;let input='';
  const finish=()=>{if(done)return;done=true;clearTimeout(timer);process.stdout.write('{}\n');process.stdin.pause();};
  const timer=setTimeout(finish,1500);
  if(!process.env.STCORE_SESSION){finish();return;}
  process.stdin.setEncoding('utf8');
  process.stdin.on('error',finish);
  process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>196608)finish()});
  process.stdin.on('end',async()=>{
    if(done)return;
    try {
      const payload=JSON.parse(input);
      const result=await sessionCall('hook',{payload},process.env,850);
      // Local disposable evidence, no credentials logged; not a production log.
      const dir=path.join(__dirname,'runtime');fs.mkdirSync(dir,{recursive:true});
      const file=path.join(dir,'hook-observations.jsonl');
      if(!fs.existsSync(file)||fs.statSync(file).size<1048576)fs.appendFileSync(file,JSON.stringify({at:new Date().toISOString(),localSession:process.env.STCORE_SESSION,payload,verdict:result.verdict})+'\n');
    }catch(e){process.stderr.write('stcore hook observation failed: '+String(e.code||'invalid_event')+'\n')}
    finally{finish()}
  });
}
if(require.main===module)void runHook();
module.exports={runHook};
