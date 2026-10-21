import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { SessionRegistry } from './session-registry'
import { instancePipe, startPipe } from './pipe'
import { rpcCall, type Credentials } from '../cli/client'
import { windowsExchange } from '../cli/windows-client'
import { runHook } from '../hooks/run'
import type { RpcCall } from '../hooks/dispatch'
it('measures neutral hook RPC with direct and narrow helper transports (no agent)',async()=>{
  const pipe=instancePipe('latency'),registry=new SessionRegistry(pipe),session=registry.create('w','codex')
  let calls=0
  const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>{calls++;return{accepted:true}}})
  const direct:number[]=[],helper:number[]=[],compiledCliDirect:number[]=[]
  const forced:RpcCall=async<T>(credentials:Credentials,method:string,params:unknown,options?:{timeoutMs?:number;signal?:AbortSignal})=>{
    const id=randomUUID(),raw=await windowsExchange(credentials.pipe,JSON.stringify({jsonrpc:'2.0',v:1,id,auth:credentials,method,params})+'\n',options?.timeoutMs??5000,options?.signal)
    const parsed=JSON.parse(raw);if(parsed.error)throw new Error('RPC failed');return parsed.result as T
  }
  try {
    for(const [transport,samples] of [[rpcCall,direct],[forced,helper]] as const) for(let i=0;i<5;i++){
      const start=performance.now()
      // Missing stdin is tested elsewhere; here benchmark the complete dispatcher + RPC path, including helper startup.
      const {Readable}=await import('node:stream');let stdout='',stderr=''
      await runHook('Stop',transport,{env:registry.environment(session.id),stdin:Readable.from(['{"hook_event_name":"Stop"}']),stdout:{write:text=>{stdout+=text}},stderr:{write:text=>{stderr+=text}},deadlineMs:6000})
      expect(stdout).toBe('{}\n');expect(stderr).toBe('');samples.push(Math.round(performance.now()-start))
    }
    if(existsSync(resolve('out/cli/index.cjs'))) for(let i=0;i<5;i++){
      const start=performance.now()
      await new Promise<void>((resolvePromise,reject)=>{
        const child=spawn(process.execPath,[resolve('out/cli/index.cjs'),'hook','Stop'],{env:{...process.env,...registry.environment(session.id)},windowsHide:true,stdio:['pipe','pipe','pipe']});let out='',err=''
        child.stdout.on('data',chunk=>{out+=chunk});child.stderr.on('data',chunk=>{err+=chunk});child.on('error',reject)
        child.on('close',code=>{try{expect(code).toBe(0);expect(out).toBe('{}\n');expect(err).toBe('');resolvePromise()}catch(error){reject(error)}})
        child.stdin.end('{"hook_event_name":"Stop"}')
      })
      compiledCliDirect.push(Math.round(performance.now()-start))
    }
    const evidence={samples:5,direct,helper,compiledCliDirect,helperMax:Math.max(...helper),scope:'same-user disposable server; helper child inside current sandbox, ACL cross-boundary still pending; direct/helper exclude Node startup, compiledCliDirect includes it'}
    mkdirSync(resolve('.cache'),{recursive:true});writeFileSync(resolve('.cache/pipe-hook-latency.json'),JSON.stringify(evidence,null,2))
    expect(calls).toBe(10+compiledCliDirect.length)
    const acl=readFileSync(resolve('src/main/pipe-acl.ps1'),'utf8')
    expect(acl.match(/\$allow\s*=([^\r\n]+)/)?.[1]).not.toContain('CreateNewInstance')
    expect(acl).toContain('$security.SetAccessRule')
  }finally{await server.close()}
},30000)
