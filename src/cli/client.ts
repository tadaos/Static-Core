import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { windowsExchange } from './windows-client'
import { RpcApplicationError, RpcTransportError } from './errors'
import { PORTAL_RESPONSE_LIMIT } from '../../packages/protocol/portal'
import { COMPONENT_READ_FRAME_LIMIT } from '../../packages/protocol/components'
export type Credentials = { pipe: string; sessionId: string; generation: number; token: string }
export const MAX_FRAME = 262144
export type RpcCall = <T>(credentials: Credentials, method: string, params: unknown, options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<T>
// The credential main gave an agent card's MCP server in its environment; null when any part is missing or malformed.
export function envCredentials(env: NodeJS.ProcessEnv): Credentials | null {
  const { STCORE_PIPE: pipe, STCORE_SESSION: sessionId, STCORE_GENERATION: generation, STCORE_TOKEN: token } = env
  if (!pipe || !sessionId || !generation || !token) return null
  if (!/^\\\\\.\\pipe\\[\w.-]{1,200}$/.test(pipe) || !/^[0-9a-f-]{36}$/i.test(sessionId) || !/^\d{1,15}$/.test(generation) || !/^[0-9a-f]{64}$/.test(token)) return null
  return { pipe, sessionId, generation: Number(generation), token }
}
function nodeExchange(pipe:string,frame:string,timeoutMs:number,signal?:AbortSignal,responseLimit=MAX_FRAME):Promise<string> {
  return new Promise((resolve,reject)=>{
    const socket=createConnection(pipe);let buffer='',bytes=0,done=false,written=false
    const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);socket.destroy();if(error)reject(Object.assign(new RpcTransportError(error.message,written),{code:(error as NodeJS.ErrnoException).code,beforeWrite:!written,...(['TimeoutError','AbortError'].includes(error.name)?{name:error.name}:{})}));else resolve(buffer)}
    const abort=()=>finish(Object.assign(new Error('RPC aborted'),{name:'AbortError'}))
    const timer=setTimeout(()=>finish(Object.assign(new Error('RPC deadline; effects may be unknown'),{name:'TimeoutError'})),timeoutMs)
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return}
    socket.setEncoding('utf8');socket.on('error',error=>finish(Object.assign(error,{beforeWrite:!written})));socket.on('end',()=>finish(new Error('RPC closed before response')))
    socket.on('connect',()=>{written=true;socket.write(frame)})
    socket.on('data',(data:string)=>{bytes+=Buffer.byteLength(data);if(bytes>responseLimit){finish(new Error('RPC response too large'));return}buffer+=data;if(buffer.includes('\n'))finish()})
  })
}
export async function rpcCall<T>(credentials:Credentials,method:string,params:unknown,options:{timeoutMs?:number;signal?:AbortSignal;allowWindowsHelper?:boolean}={}):Promise<T> {
  const id=randomUUID(),frame=JSON.stringify({jsonrpc:'2.0',v:1,id,auth:credentials,method,params})+'\n'
  if(Buffer.byteLength(frame)>MAX_FRAME)throw new RpcTransportError('RPC frame too large',false)
  const timeoutMs=options.timeoutMs??(method === 'component.act' ? 18000 : 3000)
  const started=performance.now()
  const responseLimit = method === 'portal.command' && (params as {operation?:{command?:string}})?.operation?.command === 'screenshot' ? PORTAL_RESPONSE_LIMIT : method === 'component.read' ? COMPONENT_READ_FRAME_LIMIT : MAX_FRAME
  let raw:string
  try {raw=await nodeExchange(credentials.pipe,frame,timeoutMs,options.signal,responseLimit)}catch(error){
    const denied=error as NodeJS.ErrnoException & {beforeWrite?:boolean}
    // Only a denied connection BEFORE writing may fall back. Never duplicate a submitted RPC.
    if(options.allowWindowsHelper===false||process.platform!=='win32'||!denied.beforeWrite||!['EACCES','EPERM'].includes(denied.code??''))throw error
    const remaining=Math.floor(timeoutMs-(performance.now()-started))
    if(remaining<=0)throw new RpcTransportError('RPC deadline before sending',false)
    try { raw=await windowsExchange(credentials.pipe,frame,remaining,options.signal,responseLimit) }
    catch(error) { if(error instanceof RpcTransportError)throw error; throw new RpcTransportError(error instanceof Error?error.message:'RPC transport failed',true) }
  }
  return decodeResponse<T>(raw,id)
}
export function decodeResponse<T>(raw:string,id:string):T {
  let response: {jsonrpc?:unknown;id?:unknown;error?:{message?:unknown;code?:unknown};result?:T}|null
  try {response=JSON.parse(raw.split('\n')[0])}catch{throw new RpcTransportError('Invalid RPC JSON',true)}
  if(!response || response.jsonrpc!=='2.0'||response.id!==id)throw new RpcTransportError('Invalid RPC response',true)
  if(response.error) {
    if(typeof response.error.message!=='string' || typeof response.error.code!=='number')throw new RpcTransportError('Invalid RPC error',true)
    throw new RpcApplicationError(response.error.message,response.error.code)
  }
  if(!Object.hasOwn(response,'result'))throw new RpcTransportError('Missing RPC result',true)
  return response.result as T
}
