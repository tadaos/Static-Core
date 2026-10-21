const fs=require('node:fs');const path=require('node:path');const call=require('./harness-rpc.cjs');
const freshControl=process.argv[2]==='--fresh-resume-role';
const resume=freshControl?undefined:process.argv[2];
if(resume && (!/^[0-9a-f-]{36}$/i.test(resume) || [process.env.CODEX_THREAD_ID,process.env.CODEX_SESSION_ID].includes(resume)))throw Error('Invalid or principal thread: refusing');
const marker=(resume||freshControl)?'ROLE_RESUME_T5_7193':'ROLE_START_T5_9237';
const args=resume?['resume',resume]:[];
args.push('--no-daemon','--no-alt-screen','-s','read-only','-c','developer_instructions='+JSON.stringify('For this M0 probe the current role marker is '+marker+'. Do not use tools. When asked, report only markers.'));
(async()=>{
const work=await call('workDir');const root=typeof work==='string'?work:work.path||work.work||work.cwd;
if(!root)throw Error('Unrecognized workDir');
await call('writeFile',{cwd:'codex-roles',name:'AGENTS.md',content:'For the M0 role probe, the repository marker is REPO_MARKER_T5_4812. Do not use tools.\n'});
args.push('-c','projects.'+JSON.stringify(path.join(root,'codex-roles'))+'.trust_level="trusted"');
const r=await call('spawn',{program:'codex',cwd:'codex-roles',args,cols:120,rows:36});fs.writeFileSync(path.join(__dirname,'evidence',freshControl?'external-role-control.json':resume?'external-role-resume.json':'external-role-start.json'),JSON.stringify({...r,marker,resume:resume||null},null,2));console.log(JSON.stringify({...r,marker}));
})().catch(e=>{console.error(e.message);process.exitCode=1});
