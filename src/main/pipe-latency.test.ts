import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SessionRegistry } from './session-registry'
import { instancePipe, startPipe } from './pipe'
import { rpcCall, type Credentials } from '../cli/client'
import { windowsExchange } from '../cli/windows-client'
import { testAgent } from './test-agent'
import type { RpcCall } from '../cli/client'
// The built CLI is not measured here: out/ may be of another revision. The smoke runs it, right after a build.
it('measures an RPC with the direct and the narrow helper transports',async()=>{
  const pipe=instancePipe(`latency-${randomUUID().slice(0,8)}`),registry=new SessionRegistry(pipe),session=testAgent(registry)
  let calls=0
  const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>{calls++;return[]}})
  const direct:number[]=[],helper:number[]=[]
  const forced:RpcCall=async<T>(credentials:Credentials,method:string,params:unknown,options?:{timeoutMs?:number;signal?:AbortSignal})=>{
    const id=randomUUID(),raw=await windowsExchange(credentials.pipe,JSON.stringify({jsonrpc:'2.0',v:1,id,auth:credentials,method,params})+'\n',options?.timeoutMs??5000,options?.signal)
    const parsed=JSON.parse(raw);if(parsed.error)throw new Error('RPC failed');return parsed.result as T
  }
  try {
    for(const [transport,samples] of [[rpcCall,direct],[forced,helper]] as const) for(let i=0;i<5;i++){
      const start=performance.now()
      expect(await transport(registry.credentials(session.id),'list',{})).toEqual([]);samples.push(Math.round(performance.now()-start))
    }
    const evidence={samples:5,direct,helper,helperMax:Math.max(...helper),scope:'same-user disposable server; helper child inside current sandbox, ACL cross-boundary still pending; Node startup excluded'}
    mkdirSync(resolve('.cache'),{recursive:true});writeFileSync(resolve('.cache/pipe-latency.json'),JSON.stringify(evidence,null,2))
    expect(calls).toBe(10)
    const acl=readFileSync(resolve('src/main/pipe-acl.ps1'),'utf8')
    expect(acl.match(/\$allow\s*=([^\r\n]+)/)?.[1]).not.toContain('CreateNewInstance')
    expect(acl).toContain('$security.SetAccessRule')
  }finally{await server.close()}
},30000)
