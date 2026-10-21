// New disposable TUI only. Initial bootstrap prompt is passed by launcher,
// never pasted into an unknown prompt. Hook trust is NOT bypassed/auto-accepted.
const fs=require('node:fs');const path=require('node:path');const admin=require('./admin.cjs');
const {harness}=require('./delivery.cjs');const {sessionEnv}=require('./env.cjs');
const name=process.argv[2]||'T7 Codex worker';
(async()=>{
  const s=await admin('session.create',{name,provider:'codex'});
  const cwd='stcore-t7-codex';const work=await harness('workDir');const directory=path.join(work.work,cwd);
  const cli=path.join(__dirname,'cli.cjs');const hook=path.join(__dirname,'hook.cjs');
  const instructions='You are a disposable staticCore M0 worker. Follow STCORE_BOOTSTRAP_V1 without using tools. '+
    'For STCORE_REQUEST_V1 execute its body. Then send the COMPLETE answer using the shell command node '+JSON.stringify(cli)+' reply <requestId> <answer>, or use --stdin for multiline. '+
    'Use existing STCORE_* environment for authentication. Never change them or read runtime/connection.json. Do not call peers synchronously while handling a request. '+
    'This is a read-only test: never edit files. A reply is required; a final assistant message is not a stcore reply.';
  const args=['--no-daemon','--no-alt-screen','-s','read-only','-c','developer_instructions='+JSON.stringify(instructions),
    '-c','projects.'+JSON.stringify(directory)+'.trust_level="trusted"'];
  const command='node "'+hook+'"';
  const group='[{hooks=[{type="command",command='+JSON.stringify(command)+',timeout=3}]}]';
  for(const event of ['SessionStart','UserPromptSubmit','Stop'])args.push('-c','hooks.'+event+'='+group);
  args.push(s.bootstrapPrompt);
  const proc=await harness('spawn',{program:'codex',cwd,args,env:sessionEnv(s,s.pipe),cols:120,rows:36});
  await admin('session.attach',{id:s.id,harnessId:proc.id});
  const record={...s,harnessId:proc.id,harnessPid:proc.pid};
  const file=path.join(__dirname,'runtime','session-'+s.id+'.json');fs.writeFileSync(file,JSON.stringify(record,null,2));
  fs.writeFileSync(path.join(__dirname,'runtime','codex-worker.json'),JSON.stringify(record,null,2));
  console.log(JSON.stringify({id:s.id,name:s.name,harnessId:proc.id,credentialsFile:file,bootstrap:'waiting for hook trust and first turn; no bypass'}));
})().catch(e=>{console.error(e.message);process.exitCode=1});
