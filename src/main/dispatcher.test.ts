import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Requests, renderEnvelope } from './requests'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { prepareCodexLaunch } from './codex-launch'
it('keeps the first request queued until the exact bootstrap turn stops, then requires its exact envelope',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const providerId=randomUUID(),origin=registry.create('w','claude'),target=registry.create('w','codex',{providerId})
  target.bootstrapPrompt=prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true}).bootstrapPrompt!
  let attempts=0
  const dispatcher=new Dispatcher(registry,requests,{codex:async input=>{input.onAttempt();attempts++;return{state:'attempted'}}})
  const hook=(event:string,payload:Record<string,unknown>={})=>dispatcher.hook(target,{event,payload:{session_id:providerId,...payload}})
  const submit=(prompt:string,turn_id:string)=>hook('UserPromptSubmit',{prompt,turn_id})
  const stop=(turn_id:string)=>hook('Stop',{turn_id})
  requests.grant(origin.id,target.id,'ask');const row=requests.send(origin.id,target.id,'first request')
  try {
    expect(()=>submit(target.bootstrapPrompt!,'early')).toThrow('SessionStart confirmation required')
    expect(()=>stop('early')).toThrow('SessionStart confirmation required')
    hook('SessionStart')
    expect(()=>hook('UserPromptSubmit',{prompt:target.bootstrapPrompt,turn_id:'child',agent_id:'child'})).toThrow('Subagent')
    stop('bootstrap') // Stop before Submit cannot unlock or be cached as a future ack.
    submit(target.bootstrapPrompt!+' changed','wrong');stop('wrong')
    submit('human turn','human');stop('human')
    await dispatcher.pump(target.id)
    expect(target.bootstrapped).toBe(false);expect(attempts).toBe(0)
    expect(requests.get(row.id).delivery_state).toBe('queued')
    submit(target.bootstrapPrompt!,'bootstrap');stop('other')
    await dispatcher.pump(target.id)
    expect(target.bootstrapped).toBe(false);expect(attempts).toBe(0)
    expect(()=>hook('Stop',{turn_id:'bootstrap',parent_session_id:randomUUID()})).toThrow('Subagent')
    stop('bootstrap');await dispatcher.pump(target.id)
    expect(target.bootstrapped).toBe(true);expect(attempts).toBe(1)
    expect(requests.get(row.id).delivery_state).toBe('injected_unconfirmed')
    submit(renderEnvelope(row)+' changed','altered-envelope')
    expect(requests.get(row.id).delivery_state).toBe('injected_unconfirmed')
    submit(renderEnvelope(row),'request-turn')
    expect(requests.get(row.id).delivery_state).toBe('submitted')
    await dispatcher.pump(target.id);expect(attempts).toBe(1)
    expect(requests.get(row.id).outcome).toBe('pending')
  } finally {await dispatcher.close();db.close()}
})
it('binds authenticated hooks, exact envelope and turn, refuses foreign/subagent payload', () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','codex'), dispatcher = new Dispatcher(registry,requests), providerId = randomUUID()
  try {
    dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId}})
    expect(b.providerId).toBe(providerId); expect(b.bootstrapped).toBe(false)
    requests.grant(a.id,b.id,'ask'); const row = requests.send(a.id,b.id,'hello')
    dispatcher.hook(b,{event:'UserPromptSubmit',payload:{session_id:providerId,prompt:renderEnvelope(row),turn_id:'turn'}})
    expect(b.bootstrapped).toBe(false)
    expect(requests.get(row.id).delivery_state).toBe('submitted')
    dispatcher.hook(b,{event:'Stop',payload:{session_id:providerId,turn_id:'other',last_assistant_message:'wrong'}})
    expect(requests.get(row.id).candidate).toBeNull()
    expect(b.bootstrapped).toBe(false)
    dispatcher.hook(b,{event:'Stop',payload:{session_id:providerId,turn_id:'turn',last_assistant_message:'candidate'}})
    expect(b.bootstrapped).toBe(true);expect(requests.get(row.id).outcome).toBe('pending')
    expect(() => dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId,agent_id:'child'}})).toThrow('Subagent')
    expect(() => dispatcher.hook(b,{event:'Stop',payload:{session_id:randomUUID()}})).toThrow('mismatch')
    expect(b.bootstrapped).toBe(false);expect(b.deliveryReason).toBe('provider_session_changed')
    expect(() => dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId}})).toThrow('start a new terminal')
  } finally { dispatcher.close(); db.close() }
})
it('serializes target delivery, pause and queued cancel; never replays uncertain attempt', async () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','claude'); b.bootstrapped=true
  requests.grant(a.id,b.id,'ask'); const first = requests.send(a.id,b.id,'one'), second = requests.send(a.id,b.id,'two')
  let attempts=0
  const dispatcher = new Dispatcher(registry,requests,{claude:async input => { input.onAttempt(); attempts++; return {state:'unknown',reason:'paste_not_confirmed'} }})
  try {
    dispatcher.pause(b.id,true); await dispatcher.pump(b.id); expect(attempts).toBe(0)
    await dispatcher.rpc(a,'cancel',{requestId:second.id}); expect(requests.get(second.id).outcome).toBe('cancelled')
    b.paused=false; await Promise.all([dispatcher.pump(b.id),dispatcher.pump(b.id)])
    expect(attempts).toBe(1); expect(requests.get(first.id).outcome).toBe('unknown')
    await dispatcher.pump(b.id); expect(attempts).toBe(1)
    await expect(dispatcher.rpc(a,'cancel',{requestId:first.id})).rejects.toThrow('already attempted')
    const third=requests.send(a.id,b.id,'three')
    await dispatcher.pump(b.id);expect(attempts).toBe(1)
    requests.resolveUnknown(first.id);await dispatcher.pump(b.id)
    expect(attempts).toBe(2);expect(requests.get(first.id).outcome).toBe('unknown');expect(requests.get(third.id).outcome).toBe('unknown')
  } finally { dispatcher.close(); db.close() }
})
it('drains an aborted in-flight delivery before the database can close',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','claude'),b=registry.create('w','claude');b.bootstrapped=true
  requests.grant(a.id,b.id,'ask');const row=requests.send(a.id,b.id,'drain')
  const dispatcher=new Dispatcher(registry,requests,{claude:async input=>{input.onAttempt();await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>resolve(),{once:true}));return {state:'unknown',reason:'aborted_after_paste'}}})
  const pumping=dispatcher.pump(b.id)
  await dispatcher.close();await pumping
  expect(requests.get(row.id).outcome).toBe('unknown');db.close()
})
it('delivers a queued client deadline and continues after a preflight failure',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','codex'),b=registry.create('w','codex');b.bootstrapped=true
  requests.grant(a.id,b.id,'ask');const first=requests.send(a.id,b.id,'oversize'),second=requests.send(a.id,b.id,'next');requests.expire(second.id)
  let count=0
  const dispatcher=new Dispatcher(registry,requests,{codex:async input=>{if(count++===0)return{state:'failed',reason:'too_large_for_target'};input.onAttempt();return{state:'attempted'}}})
  try {
    await dispatcher.pump(b.id);expect(requests.get(first.id)).toMatchObject({outcome:'failed',delivery_state:'queued'})
    await dispatcher.pump(b.id);expect(requests.get(second.id)).toMatchObject({outcome:'pending',delivery_state:'injected_unconfirmed'});expect(count).toBe(2)
  }finally{await dispatcher.close();db.close()}
})
it('does not erase a provider mismatch arriving during delivery await',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','claude'),b=registry.create('w','claude',{providerId:randomUUID()});b.bootstrapped=true
  requests.grant(a.id,b.id,'ask');requests.send(a.id,b.id,'race')
  const dispatcher=new Dispatcher(registry,requests,{claude:async input=>{input.onAttempt();await Promise.resolve();expect(()=>dispatcher.hook(b,{event:'SessionStart',payload:{session_id:randomUUID()}})).toThrow('mismatch');return{state:'unknown',reason:'paste_not_confirmed'}}})
  try {
    await dispatcher.pump(b.id);expect(b.providerChanged).toBe(true);expect(b.deliveryReason).toBe('provider_session_changed')
    expect(()=>dispatcher.hook(b,{event:'SessionStart',payload:{session_id:b.providerId}})).toThrow('new terminal')
  }finally{await dispatcher.close();db.close()}
})
