import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { DeliveryBinding, DeliveryQueueSnapshot, RequestId, ResolveDelivery } from './delivery'
const binding={workspaceId:randomUUID(),nodeId:randomUUID(),cardId:randomUUID(),agentId:randomUUID(),generation:1}
const base={requestId:randomUUID(),resolutionId:randomUUID(),binding}
it('accepts UUID request IDs and rejects missing risk acknowledgements, extras, invalid bindings',()=>{
  expect(RequestId.parse(randomUUID())).toHaveLength(36)
  expect(ResolveDelivery.parse({...base,action:'mark_delivered'})).toEqual({...base,action:'mark_delivered'})
  for(const action of ['resend','cancel'])expect(ResolveDelivery.safeParse({...base,action}).success).toBe(false)
  expect(ResolveDelivery.safeParse({...base,action:'mark_delivered',token:'secret'}).success).toBe(false)
  expect(DeliveryBinding.safeParse({...binding,generation:-1}).success).toBe(false)
  expect(ResolveDelivery.safeParse({...base,action:'resend',acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:binding}).success).toBe(true)
})
it('keeps a credential-free complete binding and historical blockers with agent null',()=>{
  const snapshot={workspaceId:binding.workspaceId,nodeId:binding.nodeId,agent:null,paused:false,requests:[],delivery:{enabled:false,reason:'delivery_unknown',blockedBy:[base.requestId]}}
  expect(DeliveryQueueSnapshot.parse(snapshot)).toEqual(snapshot)
  expect(DeliveryQueueSnapshot.safeParse({...snapshot,agent:{binding:{...binding,token:'x'},preset:'codex',state:'active',version:null}}).success).toBe(false)
})
