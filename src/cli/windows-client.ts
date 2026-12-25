import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { RpcTransportError } from './errors'
const BEFORE_SEND_FAILURE = 'Não foi possível conectar ao staticCore antes de enviar: aplicativo fechado, acesso negado ao pipe ou helper lento; nada foi enviado.'
export function windowsExchange(pipe: string, frame: string, timeoutMs: number, signal?: AbortSignal, responseLimit=262144): Promise<string> {
  return new Promise((resolve,reject) => {
    const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(__dirname,'pipe-client.ps1'),'-PipePath',pipe,'-TimeoutMs',String(timeoutMs),'-ResponseLimit',String(responseLimit)],{windowsHide:true,stdio:['pipe','pipe','pipe']})
    let output='',size=0,done=false,written=false
    const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);child.kill();if(error)reject(error);else resolve(output)}
    const abort=()=>finish(new RpcTransportError('RPC aborted',written))
    const timer=setTimeout(()=>finish(Object.assign(new RpcTransportError(written?'RPC deadline; effects may be unknown':BEFORE_SEND_FAILURE,written),{name:'TimeoutError'})),timeoutMs)
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){finish(new RpcTransportError('RPC aborted before sending',false));return}
    child.on('error',()=>finish(new RpcTransportError('RPC transport unavailable',false)))
    child.stdin.on('error',()=>{})
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(data:string)=>{
      size+=Buffer.byteLength(data);if(size>responseLimit+32){finish(new RpcTransportError('RPC response too large',written));return}output+=data
      if(!written && output.includes('\n')) {
        const newline=output.indexOf('\n')
        if(output.slice(0,newline).trimEnd()!=='stcore-connected'){finish(new RpcTransportError('Invalid helper handshake',false));return}
        output=output.slice(newline+1);written=true;child.stdin.end(frame)
      }
    })
    child.on('close',code=>code===0?finish():finish(code===2
      ? new RpcTransportError(BEFORE_SEND_FAILURE,false)
      : new RpcTransportError('RPC transport failed',written)))
  })
}
