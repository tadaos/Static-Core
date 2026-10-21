const call=require('./harness-rpc.cjs');const path=require('node:path');const fs=require('node:fs');
const command='node "'+path.join(__dirname,'hook.cjs')+'"';
const group='[{hooks=[{type="command",command='+JSON.stringify(command)+',timeout=2}]}]';
const args=['--no-daemon','--no-alt-screen','-s','read-only','--strict-config','-c','developer_instructions="M0 disposable hook probe. Do not use tools. Reply OK only when asked."'];
for(const event of ['SessionStart','UserPromptSubmit','Stop'])args.push('-c','hooks.'+event+'='+group);
(async()=>{
const work=await call('workDir');const root=typeof work==='string'?work:work.path||work.work||work.cwd;
if(!root)throw Error('Unrecognized workDir: '+JSON.stringify(work));
args.push('-c','projects.'+JSON.stringify(path.join(root,'codex-hooks'))+'.trust_level="trusted"');
const r=await call('spawn',{program:'codex',cwd:'codex-hooks',args,env:{STCORE_SPIKE_SESSION:'external-hooks-v1'},cols:120,rows:36});
fs.writeFileSync(path.join(__dirname,'evidence/external-hooks-session.json'),JSON.stringify(r,null,2));console.log(JSON.stringify(r));
})().catch(e=>{console.error(e.message);process.exitCode=1});
