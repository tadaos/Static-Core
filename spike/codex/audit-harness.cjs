const call=require('./harness-rpc.cjs');const path=require('node:path');
const phase=process.argv[2];if(!['before','after'].includes(phase))throw Error('phase');
const tag=process.argv[3]||'';if(!/^[a-z0-9-]*$/.test(tag))throw Error('tag');
call('spawn',{program:'pwsh',cwd:'codex-hooks',args:['-File',path.join(__dirname,'trust-audit.ps1'),'-Phase',phase,'-Tag',tag],cols:120,rows:36}).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exitCode=1});
