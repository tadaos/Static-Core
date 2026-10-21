import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { windowsExchange } from './windows-client'
export type Credentials = { pipe: string; sessionId: string; generation: number; token: string }
export const MAX_FRAME = 262144
function nodeExchange(pipe:string,frame:string,timeoutMs:number,signal?:AbortSignal):Promise<string> {
  return new Promise((resolve,reject)=>{
    const socket=createConnection(pipe);let buffer='',bytes=0,done=false,written=false
    const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);socket.destroy();if(error)reject(error);else resolve(buffer)}
    const abort=()=>finish(Object.assign(new Error('RPC aborted'),{name:'AbortError'}))
    const timer=setTimeout(()=>finish(Object.assign(new Error('RPC deadline; effects may be unknown'),{name:'TimeoutError'})),timeoutMs)
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return}
    socket.setEncoding('utf8');socket.on('error',error=>finish(Object.assign(error,{beforeWrite:!written})));socket.on('end',()=>finish(new Error('RPC closed before response')))
    socket.on('connect',()=>{written=true;socket.write(frame)})
    socket.on('data',(data:string)=>{bytes+=Buffer.byteLength(data);if(bytes>MAX_FRAME){finish(new Error('RPC response too large'));return}buffer+=data;if(buffer.includes('\n'))finish()})
  })
}
export async function rpcCall<T>(credentials:Credentials,method:string,params:unknown,options:{timeoutMs?:number;signal?:AbortSignal;allowWindowsHelper?:boolean}={}):Promise<T> {
  const id=randomUUID(),frame=JSON.stringify({jsonrpc:'2.0',v:1,id,auth:credentials,method,params})+'\n'
  if(Buffer.byteLength(frame)>MAX_FRAME)throw new Error('RPC frame too large')
  const timeoutMs=options.timeoutMs??3000
  const started=performance.now()
  let raw:string
  try {raw=await nodeExchange(credentials.pipe,frame,timeoutMs,options.signal)}catch(error){
    const denied=error as NodeJS.ErrnoException & {beforeWrite?:boolean}
    // Only a denied connection BEFORE writing may fall back. Never duplicate a submitted RPC.
    if(options.allowWindowsHelper===false||process.platform!=='win32'||!denied.beforeWrite||!['EACCES','EPERM'].includes(denied.code??''))throw error
    const remaining=Math.floor(timeoutMs-(performance.now()-started))
    if(remaining<=0)throw Object.assign(new Error('RPC deadline'),{name:'TimeoutError'})
    raw=await windowsExchange(credentials.pipe,frame,remaining,options.signal)
  }
  let response: {jsonrpc?:unknown;id?:unknown;error?:{message?:unknown};result?:T}
  try {response=JSON.parse(raw.split('\n')[0])}catch{throw new Error('Invalid RPC JSON')}
  if(response.jsonrpc!=='2.0'||response.id!==id)throw new Error('Invalid RPC response')
  if(response.error)throw new Error(String(response.error.message))
  return response.result as T
}
