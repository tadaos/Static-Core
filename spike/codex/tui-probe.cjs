// Disposable TUI, never resumes the active agent. Borrow Claude's installed
// dependencies read-only; replace with a shared harness after T1 is complete.
const path=require('node:path');const fs=require('node:fs');
const pty=require('../claude/t1/node_modules/node-pty');
const {Terminal}=require('../claude/t1/node_modules/@xterm/headless');
const home=path.join(__dirname,'tui-home');fs.mkdirSync(home,{recursive:true});
const out=path.join(__dirname,'evidence');fs.mkdirSync(out,{recursive:true});
const env={...process.env,CODEX_HOME:home,TERM:'xterm-256color',STCORE_SPIKE_SESSION:'tui-isolated-v1'};
for(const key of ['CODEX_SESSION_ID','CODEX_THREAD_ID','CODEX_TOOL_CALL_ID'])delete env[key];
const exe=path.join(process.env.APPDATA||'C:/Users/tadao/AppData/Roaming','npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const args=['--no-daemon','--no-alt-screen','--sandbox','read-only','-c','developer_instructions="ROLE_MARKER_T5_9237"'];
const command='node "'+path.join(__dirname,'hook.cjs')+'"';
const group='[{hooks=[{type="command",command='+JSON.stringify(command)+',timeout=2}]}]';
for(const event of ['SessionStart','UserPromptSubmit','Stop'])args.push('-c','hooks.'+event+'='+group);
const term=new Terminal({cols:120,rows:36,scrollback:1000,allowProposedApi:true});
const child=pty.spawn(exe,args,{name:'xterm-256color',cols:120,rows:36,cwd:path.join(__dirname,'role-fixture'),env,useConpty:true});
let raw='';child.onData(d=>{raw+=d;term.write(d);});
const snapshot=tag=>new Promise(resolve=>term.write('',()=>{
  const b=term.buffer.active;let screen='';for(let n=0;n<b.length;n++)screen+=b.getLine(n)?.translateToString(true)+'\n';
  fs.writeFileSync(path.join(out,'tui-'+tag+'.txt'),screen);console.log(JSON.stringify({tag,tail:screen.slice(-6000)}));resolve(screen);
}));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{await wait(3500);const screen=await snapshot('startup');
  // First run reached the login wizard: /hooks was interpreted as wizard input.
  // Do not send any more input until the external harness proves TUI readiness.
  console.log(JSON.stringify({blocked:true,reason:screen.includes('Sign in with ChatGPT')?'login-required':'readiness-not-validated'}));
  child.kill();fs.writeFileSync(path.join(out,'tui-raw.txt'),raw);setTimeout(()=>process.exit(0),300);
})().catch(e=>{console.error(e.message);child.kill();process.exit(1);});
