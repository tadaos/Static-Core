import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createCodexDelivery, codexBootstrap } from './codex-delivery'
import { SessionRegistry } from './session-registry'
it('requires a mapped bootstrap, marks attempt before queue, and never claims submission', async()=>{
  const registry=new SessionRegistry('pipe'),s=registry.create('w','codex');let called=0,marked=false
  const deliver=createCodexDelivery({registry,command:()=>({file:'node.exe',args:['codex.js']}),inspect:async()=>({generation:1,exited:false,lastHumanInputAt:null}),execute:async(_command,args)=>{called++;expect(marked).toBe(true);expect(args.slice(0,3)).toEqual(['queue','--thread',s.providerId])}})
  const input={sessionId:s.id,generation:1,envelope:'test',signal:new AbortController().signal,onAttempt:()=>{marked=true}}
  expect((await deliver(input)).state).toBe('not_ready');expect(called).toBe(0)
  registry.bind(s.id,randomUUID());s.bootstrapped=true
  expect((await deliver(input)).state).toBe('attempted');expect(called).toBe(1)
})
it('queue failure after attempt remains unknown; bootstrap nonce is per launch',async()=>{
  const registry=new SessionRegistry('pipe'),s=registry.create('w','codex',{providerId:randomUUID()});s.bootstrapped=true
  const deliver=createCodexDelivery({registry,command:()=>({file:'node.exe',args:[]}),inspect:async()=>({generation:1,exited:false,lastHumanInputAt:null}),execute:async()=>{throw new Error('lost')}})
  expect(await deliver({sessionId:s.id,generation:1,envelope:'x',signal:new AbortController().signal,onAttempt:()=>{}})).toEqual({state:'unknown',reason:'queue_unconfirmed'})
  expect(codexBootstrap().nonce).not.toBe(codexBootstrap().nonce)
})
it('refuses shell-wrapper queue before marking an attempt',async()=>{
  const registry=new SessionRegistry('pipe'),s=registry.create('w','codex',{providerId:randomUUID()});s.bootstrapped=true
  let attempted=false
  const deliver=createCodexDelivery({registry,command:()=>({file:'pwsh.exe',args:['-Command',"& 'codex.cmd'"]}),inspect:async()=>({generation:1,exited:false,lastHumanInputAt:null}),execute:async()=>{throw new Error('must not execute')}})
  expect(await deliver({sessionId:s.id,generation:1,envelope:'& injected',signal:new AbortController().signal,onAttempt:()=>{attempted=true}})).toEqual({state:'not_ready',reason:'unsafe_command_wrapper'})
  expect(attempted).toBe(false)
})

