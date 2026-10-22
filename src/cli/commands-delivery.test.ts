import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { runCommand } from './commands'
import { commandHelp } from './help'
import type { RpcCall } from '../hooks/dispatch'
import type { Credentials } from './client'
const binding={workspaceId:randomUUID(),nodeId:randomUUID(),cardId:randomUUID(),agentId:randomUUID(),generation:1}
function setup(){
  const calls:{method:string;params:unknown}[]=[]
  const call:RpcCall=async<T>(_credentials:Credentials,method:string,params:unknown)=>{calls.push({method,params});return {ok:true} as T}
  const credentials={pipe:'pipe',sessionId:randomUUID(),generation:1,token:'test'}
  return{calls,run:(argv:string[])=>runCommand(argv,credentials,call,{readStdin:async()=>''})}
}
const args=(action:string)=>['delivery','resolve',randomUUID(),'--binding',JSON.stringify(binding),'--resolution-id',randomUUID(),'--action',action]
it('parses stable-card queue and exact binding for manual mark, without transport write side effects',async()=>{
  const f=setup(),input=args('mark-delivered')
  await f.run(['queue',binding.workspaceId,binding.nodeId]);await f.run(input)
  expect(f.calls).toEqual([{method:'queue:state',params:{workspaceId:binding.workspaceId,nodeId:binding.nodeId}},
    {method:'delivery.resolve',params:{binding,requestId:input[2],resolutionId:input[6],action:'mark_delivered'}}])
})
it('requires duplication acknowledgement and current complete binding for resend',async()=>{
  const f=setup(),input=args('resend'),newRequestId=randomUUID()
  await expect(f.run([...input,'--new-request-id',newRequestId,'--expected-target',JSON.stringify(binding)])).rejects.toThrow()
  expect(f.calls).toEqual([])
  await f.run([...input,'--new-request-id',newRequestId,'--expected-target',JSON.stringify(binding),'--ack-duplicate'])
  expect(f.calls[0]).toMatchObject({method:'delivery.resolve',params:{action:'resend',newRequestId,expectedTarget:binding,acknowledgeDuplicateRisk:true}})
})
it('requires cancellation acknowledgement and rejects invalid, duplicate, extra and mismatched flags',async()=>{
  const f=setup()
  await expect(f.run(args('cancel'))).rejects.toThrow()
  await f.run([...args('cancel'),'--ack-may-have-been-delivered'])
  expect(f.calls).toHaveLength(1)
  for(const input of [[...args('mark-delivered'),'--ack-duplicate'],[...args('resend'),'--token','x'],
    [...args('mark-delivered'),'--action','cancel'],['queue',binding.workspaceId],['delivery','resolve','x']])await expect(f.run(input)).rejects.toThrow()
  expect(f.calls).toHaveLength(1)
  expect(commandHelp(['delivery','--help'])).toMatch(/duplicar entrega/)
  expect(commandHelp(['queue','--help'])).toMatch(/agentes encerrados/)
})
