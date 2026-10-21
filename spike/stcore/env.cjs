function cleanEnv(source=process.env) {
  const result={};
  for(const [key,value] of Object.entries(source)) {
    if(!/^(CLAUDE|MAESTRI_|CODEX_|STCORE_)/i.test(key) && value!==undefined) result[key]=value;
  }
  return result;
}
function sessionEnv(session,pipe) {
  return {STCORE_PIPE:pipe,STCORE_SESSION:session.id,STCORE_TOKEN:session.token,STCORE_GENERATION:session.generation};
}
module.exports={cleanEnv,sessionEnv};
