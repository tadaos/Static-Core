import { expect, it } from 'vitest'
import { DeliveryState } from '../../../packages/protocol/delivery'
import { migrateDelivery, transitionDelivery, type DeliveryEvent } from './states'
const events:DeliveryEvent[]=['prepare','defer','reject','write','confirm','ambiguous','restart']
const allowed:Record<string,string>={
  'queued/prepare':'attempting','queued/defer':'queued','queued/reject':'failed',
  'attempting/defer':'queued','attempting/reject':'failed','attempting/write':'attempted',
  'attempting/ambiguous':'unknown','attempting/restart':'unknown',
  'attempted/confirm':'confirmed','attempted/ambiguous':'unknown','attempted/restart':'unknown','unknown/confirm':'confirmed'
}
for(const state of DeliveryState.options)for(const event of events)it(`${state}/${event}`,()=>{
  const target=allowed[`${state}/${event}`]
  if(target)expect(transitionDelivery(state,event,'reason')).toEqual({state:target,reason:event==='restart'?'app_restarted':'reason'})
  else expect(()=>transitionDelivery(state,event)).toThrow('delivery_transition_forbidden')
})
it('migrates uncertain injections conservatively and preserves confirmation',()=>{
  expect(migrateDelivery('injected_unconfirmed','replied')).toBe('unknown')
  expect(migrateDelivery('submitted','unknown')).toBe('confirmed')
  expect(migrateDelivery('queued','failed')).toBe('failed')
  expect(migrateDelivery('queued','pending')).toBe('queued')
  expect(()=>migrateDelivery('future','pending')).toThrow('unknown_delivery_state')
})
