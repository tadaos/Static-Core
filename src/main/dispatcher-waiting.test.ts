import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from './dispatcher'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import type { DeliveryHost } from './delivery/host'

it('exposes confirmed reply waiting hints through status and clears them on recovery or completion',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const workspaceId=randomUUID(),origin=registry.create(workspaceId,'claude'),target=registry.create(workspaceId,'codex'),nodeId=randomUUID()
  const dispatcher=new Dispatcher(registry,requests,{},undefined,()=>[{nodeId,title:'Target',type:'terminal',sessionId:target.id}],{
    deliveryLaunchBaseline:()=>({promptRevision:1,promptSeq:1}),preset:()=>({delivery:'tui',detector:'codex',hooks:false}),
    terminal:{inspect:async()=>{throw new Error('unexpected inspection')},write:()=>{throw new Error('unexpected write')}}
  })
  const row=requests.send(origin.id,target.id,'task')
  requests.delivery.bind(row.id,{workspaceId,nodeId,cardId:target.id,agentId:target.id,generation:target.generation})
  requests.attempted(row.id);requests.submit(target.id,'codex','task','turn')
  let waiting:'user_permission'|'user_choice'|null='user_permission'
  vi.spyOn((dispatcher as unknown as {host:DeliveryHost}).host,'observeReply').mockImplementation(async input=>{input.waiting?.(waiting);return null})
  try {
    for(const reason of ['user_permission','user_choice',null] as const) {
      waiting=reason
      await dispatcher.pump(target.id)
      const status=await dispatcher.rpc(origin,'status',{requestId:row.id}) as {outcome:string;waiting?:string}
      expect(status.outcome).toBe('pending')
      expect(status.waiting).toBe(reason??undefined)
    }
    waiting='user_permission';await dispatcher.pump(target.id)
    requests.reply(target.id,row.id,'done')
    expect(await dispatcher.rpc(origin,'status',{requestId:row.id})).not.toHaveProperty('waiting')
  } finally {await dispatcher.close();registry.close();db.close()}
})
