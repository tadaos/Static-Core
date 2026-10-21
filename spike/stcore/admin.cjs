const fs=require('node:fs');const path=require('node:path');const {call}=require('./rpc.cjs');
module.exports=async function admin(method,params={}){
  const {pipe,token}=JSON.parse(fs.readFileSync(path.join(__dirname,'runtime/connection.json'),'utf8'));
  return call(pipe,method,{...params,token});
};
