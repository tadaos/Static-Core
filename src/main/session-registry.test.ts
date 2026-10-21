import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from './session-registry'
import { Dispatcher } from './dispatcher'
import { Requests } from './requests'
import { DatabaseSync } from 'node:sqlite'
it.each(['claude','codex'] as const)('requires resumed %s SessionStart to confirm the pre-bound provider',async provider=>{
  const db=new DatabaseSync(':memory:'),registry=new SessionRegistry('pipe'),requests=new Requests(db),dispatcher=new Dispatcher(registry,requests)
  try {
    const providerId=randomUUID(),s=registry.create('w',provider,{providerId})
    expect(s.bootstrapped).toBe(false)
    expect(()=>dispatcher.hook(s,{event:'UserPromptSubmit',payload:{session_id:providerId,prompt:'hi',turn_id:'t'}})).toThrow('SessionStart confirmation')
    dispatcher.hook(s,{event:'SessionStart',payload:{session_id:providerId,source:'resume'}})
    expect(s.providerId).toBe(providerId)
    expect(s.bootstrapped).toBe(provider==='claude')
    const other=registry.create('w',provider,{providerId:randomUUID()})
    expect(()=>dispatcher.hook(other,{event:'SessionStart',payload:{session_id:randomUUID(),source:'resume'}})).toThrow('mismatch')
    expect(other).toMatchObject({bootstrapped:false,providerChanged:true,deliveryReason:'provider_session_changed'})
    expect(()=>registry.create('w',provider,{providerId:'invalid'})).toThrow()
  }finally{await dispatcher.close();db.close()}
})
