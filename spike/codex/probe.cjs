// All probe sessions/config are isolated from the active Codex session.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const exe = path.join(process.env.APPDATA || 'C:/Users/tadao/AppData/Roaming', 'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const mode = process.argv[2] || 'prompt';
const home = path.join(__dirname,'isolated-home');
fs.mkdirSync(home,{recursive:true});
fs.mkdirSync(path.join(__dirname,'evidence'),{recursive:true});
const env = {...process.env,CODEX_HOME:home};
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TOOL_CALL_ID']) delete env[key];
let args = mode === 'prompt'
  ? ['debug','prompt-input','-c','developer_instructions="ROLE_MARKER_T5_9237"','Return OK only.']
  : ['exec','--json','--skip-git-repo-check','--sandbox','read-only','--ignore-user-config','-c','developer_instructions="ROLE_MARKER_T5_9237"','Return OK only.'];
if(mode === 'hooks') {
  env.STCORE_SPIKE_SESSION='isolated-hooks-v1';
  const command = 'node "'+path.join(__dirname,'hook.cjs')+'"';
  const group='[{hooks=[{type="command",command='+JSON.stringify(command)+',timeout=2}]}]';
  args=['exec','--json','--skip-git-repo-check','--sandbox','read-only','--ignore-user-config','--strict-config'];
  for(const event of ['SessionStart','UserPromptSubmit','Stop']) args.push('-c','hooks.'+event+'='+group);
  args.push('Return OK only.');
}
const child = spawn(exe,args,{cwd:path.join(__dirname,'role-fixture'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const output = fs.createWriteStream(path.join(__dirname,'evidence',mode+'.stdout.txt'));
const errors = fs.createWriteStream(path.join(__dirname,'evidence',mode+'.stderr.txt'));
child.stdout.pipe(output);child.stderr.pipe(errors);
let tail='';child.stderr.on('data',d=>{tail=(tail+d).slice(-2000)});
const timer=setTimeout(()=>{child.kill();console.error('probe deadline 20s');},20000);
child.on('error',e=>console.error(e.message));
child.on('close',code=>{clearTimeout(timer);console.log(JSON.stringify({mode,exitCode:code,stderrTail:tail}));process.exitCode=code??2;});
