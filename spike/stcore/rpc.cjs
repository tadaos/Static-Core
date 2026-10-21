const net=require('node:net');
function call(pipe,method,params={},timeoutMs=3000) {
  return new Promise((resolve,reject)=>{
    let buf='';let settled=false;const socket=net.createConnection(pipe);
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);socket.destroy();error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Object.assign(Error('RPC deadline'),{code:'RPC_TIMEOUT'})),timeoutMs);
    socket.setEncoding('utf8');socket.on('error',e=>finish(e));
    socket.on('end',()=>finish(Error('RPC closed before response')));
    socket.on('connect',()=>socket.write(JSON.stringify({jsonrpc:'2.0',id:1,method,params})+'\n'));
    socket.on('data',chunk=>{
      buf+=chunk;if(Buffer.byteLength(buf)>262144)return finish(Error('RPC response too large'));
      if(!buf.includes('\n'))return;
      try{const response=JSON.parse(buf.split('\n')[0]);
        if(response.id!==1)return finish(Error('RPC id mismatch'));
        response.error?finish(Object.assign(Error(response.error.message),{code:response.error.code})):finish(null,response.result);
      }catch(e){finish(e)}
    });
  });
}
function authFromEnv(env=process.env) {
  if(!env.STCORE_PIPE||!env.STCORE_SESSION||!env.STCORE_TOKEN||!env.STCORE_GENERATION)throw Error('Missing stcore session credentials');
  return {pipe:env.STCORE_PIPE,auth:{sessionId:env.STCORE_SESSION,token:env.STCORE_TOKEN,generation:env.STCORE_GENERATION}};
}
function sessionCall(method,params={},env=process.env,timeoutMs=3000){const {pipe,auth}=authFromEnv(env);return call(pipe,method,{...params,...auth},timeoutMs);}
module.exports={call,sessionCall,authFromEnv};
