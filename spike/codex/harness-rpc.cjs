const net=require('node:net');const fs=require('node:fs');const path=require('node:path');
module.exports=function call(method,params={}){return new Promise((resolve,reject)=>{
 const {pipe,token}=JSON.parse(fs.readFileSync(path.join(__dirname,'../harness/connection.json'),'utf8'));
 const s=net.createConnection(pipe);let data='';
 const timer=setTimeout(()=>{s.destroy();reject(Error('harness timeout'));},5000);
 s.setEncoding('utf8');s.on('error',e=>{clearTimeout(timer);reject(e)});
 s.on('connect',()=>s.write(JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,token}})+'\n'));
 s.on('data',d=>{data+=d;if(data.includes('\n')){clearTimeout(timer);s.end();const r=JSON.parse(data.split('\n')[0]);r.error?reject(Error(JSON.stringify(r.error))):resolve(r.result)}});
});};
