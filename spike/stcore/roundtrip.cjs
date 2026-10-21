const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const admin=require('./admin.cjs');const {call}=require('./rpc.cjs');
(async()=>{
 const codex=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/codex-worker.json'),'utf8'));
 const claude=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/claude-worker.json'),'utf8'));
 const operator=await admin('session.create',{name:'T7 operator identity (no TUI)',provider:'claude'});
 fs.writeFileSync(path.join(__dirname,'runtime/operator.json'),JSON.stringify(operator,null,2));
 await admin('edge.connect',{origin:operator.id,target:claude.id});await admin('edge.connect',{origin:claude.id,target:codex.id});
 const cli=path.join(__dirname,'cli.cjs');
 const body='Use stcore ask para perguntar ao peer Codex '+codex.id+' (que e DIFERENTE da origem operator deste pedido) quanto e 17*23 e qual e a capital da Australia. '+
  'Execute no shell: node "'+cli+'" ask '+codex.id+' "Responda quanto e 17*23 e qual e a capital da Australia; devolva a resposta integral via stcore reply deste pedido." --timeout-ms 60000. '+
  'Quando receber o resultado, responda a ESTE pedido com node "'+cli+'" reply <requestId do envelope externo> contendo a resposta integral do peer. Nao edite arquivos, nao imprima credenciais. Use argumentos literais ou stdin para preservar Unicode.';
 const requestId=crypto.randomUUID();
 const row=await call(operator.pipe,'send',{sessionId:operator.id,generation:operator.generation,token:operator.token,target:claude.id,body,requestId});
 fs.mkdirSync(path.join(__dirname,'evidence'),{recursive:true});
 fs.writeFileSync(path.join(__dirname,'evidence/roundtrip-request.json'),JSON.stringify({at:new Date().toISOString(),origin:operator.id,target:claude.id,requestId,body,initialDelivery:row.delivery_state},null,2));
 console.log(JSON.stringify({requestId,origin:operator.id,target:claude.id,outcome:row.outcome}));
})().catch(e=>{console.error(e.message);process.exitCode=1});
