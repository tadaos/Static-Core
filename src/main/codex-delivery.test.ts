import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createCodexDelivery, codexBootstrap, executeQueue, QueueNotStarted, commandLineUnits } from './codex-delivery'
import { SessionRegistry } from './session-registry'
it.each([undefined,'0.163.0','9.0.0'])('requires bootstrap and delivers regardless of version %s, marking attempt before queue', async(version)=>{
  const registry=new SessionRegistry('pipe'),s=registry.create('w','codex',{version});let called=0,marked=false
  const envelope='request with espaços\nUnicode: ação; "quoted" --flag'
  const deliver=createCodexDelivery({registry,command:()=>({file:'node.exe',args:['codex.js']}),inspect:async()=>({generation:1,exited:false,lastHumanInputAt:null}),execute:async(_command,args)=>{called++;expect(marked).toBe(true);expect(args).toEqual(['queue','--thread',s.providerId,'--message',envelope])}})
  const input={sessionId:s.id,generation:1,envelope,signal:new AbortController().signal,onAttempt:()=>{marked=true}}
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
it('rejects oversized argv before attempt; proven spawn error is failed rather than unknown',async()=>{
  const registry=new SessionRegistry('pipe'),s=registry.create('w','codex',{providerId:randomUUID()});s.bootstrapped=true
  let attempted=false,executions=0
  const deliver=createCodexDelivery({registry,command:()=>({file:'node.exe',args:['codex.js']}),inspect:async()=>({generation:1,exited:false,lastHumanInputAt:null}),execute:async()=>{executions++;throw new QueueNotStarted('ENOENT')}})
  const input={sessionId:s.id,generation:1,envelope:'x'.repeat(32768),signal:new AbortController().signal,onAttempt:()=>{attempted=true}}
  expect(await deliver(input)).toEqual({state:'failed',reason:'too_large_for_target'});expect(attempted).toBe(false);expect(executions).toBe(0)
  expect(await deliver({...input,envelope:'short'})).toEqual({state:'failed',reason:'target_spawn_failed'});expect(attempted).toBe(true)
  expect(commandLineUnits('file',['"\\"'])).toBeGreaterThan('file "\\"'.length)
  await expect(executeQueue({file:'C:\\stcore-nonexistent-queue.exe',args:[]},[],process.env,new AbortController().signal)).rejects.toBeInstanceOf(QueueNotStarted)
})

