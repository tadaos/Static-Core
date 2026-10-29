import { it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Requests, renderEnvelope } from './requests'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
it('logs deliveryReason changes once without logging repeated deferrals',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const origin=registry.create('w','claude'),target=registry.create('w','codex')
  let reason='busy'
  const dispatcher=new Dispatcher(registry,requests,{codex:async()=>({state:'not_ready',reason})})
  requests.send(origin.id,target.id,'task')
  const log=vi.spyOn(console,'log').mockImplementation(()=>{})
  try {
    await dispatcher.pump(target.id);await dispatcher.pump(target.id)
    reason='waiting';await dispatcher.pump(target.id)
    expect(log.mock.calls.map(args=>args[0])).toEqual([
      `[delivery] ${target.id} deliveryReason null -> busy`,
      `[delivery] ${target.id} deliveryReason busy -> waiting`
    ])
  } finally {await dispatcher.close();registry.close();db.close();log.mockRestore()}
})
it.each([false,true])('ask back resolves the reverse request and delivers a new plain prompt (screen first=%s)',async screenFirst=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const origin=registry.create('w','claude'),target=registry.create('w','codex')
  const prompts:string[]=[]
  const dispatcher=new Dispatcher(registry,requests,{claude:async input=>{input.onAttempt();prompts.push(input.envelope);return {state:'attempted'}}},undefined,
    ()=>[{nodeId:'a',type:'terminal',title:'Claude Origin',sessionId:origin.id},{nodeId:'b',type:'terminal',title:'Codex Target',sessionId:target.id}])
  const row=requests.send(origin.id,target.id,'Here is Claude Origin. Do the task.')
  requests.attempted(row.id);requests.submit(target.id,'codex',row.body,'turn')
  if(screenFirst) requests.screenReply(row.id,'short screen')
  origin.paused=true
  try {
    const back=await dispatcher.rpc(target,'send',{target:'Claude Origin',body:'Codex Target here. Full result.\nSecond line.',requestId:'ask-back-test',askBack:true}) as {id:string;askBack?:string}
    expect(back.askBack).toBe(screenFirst ? undefined : row.id)
    const replay=await dispatcher.rpc(target,'send',{target:'Claude Origin',body:'Codex Target here. Full result.\nSecond line.',requestId:'ask-back-test',askBack:true}) as {askBack?:string}
    expect(replay.askBack).toBeUndefined()
    expect(requests.get(row.id)).toMatchObject(screenFirst?{reason:'screen_reply',result:'short screen',late_result:'Codex Target here. Full result.\nSecond line.'}:{reason:'ask_back',result:'Codex Target here. Full result.\nSecond line.'})
    expect(requests.get(back.id)).toMatchObject({origin:target.id,target:origin.id,outcome:'pending'})
    expect(await dispatcher.rpc(target,'list',{})).toContainEqual(expect.objectContaining({title:'Codex Target',self:true}))
    origin.paused=false
    await dispatcher.pump(origin.id)
    expect(prompts).toEqual(['Codex Target here. Full result.\nSecond line.'])
  } finally {await dispatcher.close();registry.close();db.close()}
})
it('refuses a send whose text the delivery host would never paste, instead of accepting it to fail unseen (D38)',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const origin=registry.create('w','claude'),target=registry.create('w','codex')
  const dispatcher=new Dispatcher(registry,requests,{},undefined,
    ()=>[{nodeId:'a',type:'terminal',title:'Opus',sessionId:origin.id},{nodeId:'b',type:'terminal',title:'GPT-Sol',sessionId:target.id}])
  try {
    for(const body of ['Tarefa 1\r\nrevise','col\tuna','']) await expect(dispatcher.rpc(origin,'send',{target:'GPT-Sol',body,requestId:randomUUID()})).rejects.toThrow('no control characters')
    await expect(dispatcher.rpc(origin,'send',{target:'GPT-Sol',body:'é'.repeat(16385),requestId:randomUUID()})).rejects.toThrow('32 KB')
    expect(await dispatcher.rpc(origin,'send',{target:'GPT-Sol',body:'é'.repeat(16384),requestId:randomUUID()})).toMatchObject({outcome:'pending'})
  } finally {await dispatcher.close();registry.close();db.close()}
})
it.each(['attempting', 'attempted', 'confirmed'] as const)('blocks a subsequent request while a %s write has pending outcome', async phase => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const origin = registry.create('w', 'claude'), target = registry.create('w', 'codex')
  let writes = 0
  const dispatcher = new Dispatcher(registry, requests, { codex: async input => { input.onAttempt(); writes++; return { state: 'attempted' } } })
  const first = requests.send(origin.id, target.id, 'first'), second = requests.send(origin.id, target.id, 'second')
  db.prepare('UPDATE agent_requests SET delivery_phase=?,attempted_at=? WHERE id=?').run(phase, Date.now(), first.id)
  try {
    await dispatcher.pump(target.id)
    expect(writes).toBe(0)
    expect(requests.get(second.id).delivery_phase).toBe('queued')
    requests.reply(target.id, first.id, 'done')
    await dispatcher.pump(target.id)
    expect(writes).toBe(1)
  } finally { registry.close(); await dispatcher.close(); db.close() }
})
it('delivers after SessionStart without a bootstrap or human turn and confirms only the exact envelope', async () => {
  const db = new DatabaseSync(':memory:')
  const requests = new Requests(db)
  const registry = new SessionRegistry('pipe')
  const origin = registry.create('w', 'claude')
  const target = registry.create('w', 'codex')
  const providerId = randomUUID()
  let attempts = 0
  const dispatcher = new Dispatcher(registry, requests, { codex: async input => {
    input.onAttempt()
    attempts++
    return { state: 'attempted' }
  } })
  const row = requests.send(origin.id, target.id, 'first request')
  try {
    dispatcher.hook(target, {event:'SessionStart', payload:{session_id:providerId}})
    await dispatcher.pump(target.id)
    expect(attempts).toBe(1)
    const submit = (prompt:string) => dispatcher.hook(target, {event:'UserPromptSubmit', payload:{session_id:providerId, prompt, turn_id:'turn'}})
    submit(renderEnvelope(row) + ' changed')
    expect(requests.get(row.id).delivery_state).toBe('injected_unconfirmed')
    expect(() => dispatcher.hook(target, {event:'UserPromptSubmit', payload:{session_id:providerId, prompt:renderEnvelope(row), turn_id:'turn', agent_id:'child'}})).toThrow('Subagent')
    submit(renderEnvelope(row))
    expect(requests.get(row.id).delivery_phase).toBe('confirmed')
    await dispatcher.pump(target.id)
    expect(attempts).toBe(1)
  } finally {
    await dispatcher.close()
    db.close()
  }
})
it('binds authenticated hooks, exact envelope and turn, refuses foreign/subagent payload', () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','codex'), dispatcher = new Dispatcher(registry,requests), providerId = randomUUID()
  try {
    dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId}})
    expect(b.providerId).toBe(providerId); expect(b.providerConfirmed).toBe(true)
    const row = requests.send(a.id,b.id,'hello')
    dispatcher.hook(b,{event:'UserPromptSubmit',payload:{session_id:providerId,prompt:renderEnvelope(row),turn_id:'turn'}})
    expect(b.providerConfirmed).toBe(true)
    expect(requests.get(row.id).delivery_state).toBe('submitted')
    dispatcher.hook(b,{event:'Stop',payload:{session_id:providerId,turn_id:'other',last_assistant_message:'wrong'}})
    expect(requests.get(row.id).candidate).toBeNull()
    expect(b.providerConfirmed).toBe(true)
    dispatcher.hook(b,{event:'Stop',payload:{session_id:providerId,turn_id:'turn',last_assistant_message:'candidate'}})
    expect(b.providerConfirmed).toBe(true);expect(requests.get(row.id).outcome).toBe('pending')
    expect(() => dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId,agent_id:'child'}})).toThrow('Subagent')
    expect(() => dispatcher.hook(b,{event:'Stop',payload:{session_id:randomUUID()}})).toThrow('mismatch')
    expect(b.providerChanged).toBe(true);expect(b.deliveryReason).toBe('provider_session_changed')
    expect(() => dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId}})).toThrow('start a new terminal')
  } finally { dispatcher.close(); db.close() }
})
it('serializes target delivery, pause and queued cancel; never replays uncertain attempt', async () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','claude')
  const first = requests.send(a.id,b.id,'one'), second = requests.send(a.id,b.id,'two')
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
    await dispatcher.pump(b.id);expect(attempts).toBe(2)
    requests.resolveUnknown(first.id);await dispatcher.pump(b.id)
    expect(attempts).toBe(2);expect(requests.get(first.id).outcome).toBe('unknown');expect(requests.get(third.id).outcome).toBe('unknown')
  } finally { dispatcher.close(); db.close() }
})
it('drains an aborted in-flight delivery before the database can close',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','claude'),b=registry.create('w','claude')
  const row=requests.send(a.id,b.id,'drain')
  const dispatcher=new Dispatcher(registry,requests,{claude:async input=>{input.onAttempt();await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>resolve(),{once:true}));return {state:'unknown',reason:'aborted_after_paste'}}})
  const pumping=dispatcher.pump(b.id)
  await dispatcher.close();await pumping
  expect(requests.get(row.id).outcome).toBe('unknown');db.close()
})
it('delivers a queued client deadline and continues after a preflight failure',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','codex'),b=registry.create('w','codex')
  const first=requests.send(a.id,b.id,'oversize'),second=requests.send(a.id,b.id,'next');requests.expire(second.id)
  let count=0
  const dispatcher=new Dispatcher(registry,requests,{codex:async input=>{if(count++===0)return{state:'failed',reason:'too_large_for_target'};input.onAttempt();return{state:'attempted'}}})
  try {
    await dispatcher.pump(b.id);expect(requests.get(first.id)).toMatchObject({outcome:'failed',delivery_state:'queued'})
    await dispatcher.pump(b.id);expect(requests.get(second.id)).toMatchObject({outcome:'pending',delivery_state:'injected_unconfirmed'});expect(count).toBe(2)
  }finally{await dispatcher.close();db.close()}
})
it('does not erase a provider mismatch arriving during delivery await',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),a=registry.create('w','claude'),b=registry.create('w','claude',{providerId:randomUUID()})
  requests.send(a.id,b.id,'race')
  const dispatcher=new Dispatcher(registry,requests,{claude:async input=>{input.onAttempt();await Promise.resolve();expect(()=>dispatcher.hook(b,{event:'SessionStart',payload:{session_id:randomUUID()}})).toThrow('mismatch');return{state:'unknown',reason:'paste_not_confirmed'}}})
  try {
    await dispatcher.pump(b.id);expect(b.providerChanged).toBe(true);expect(b.deliveryReason).toBe('provider_session_changed')
    expect(()=>dispatcher.hook(b,{event:'SessionStart',payload:{session_id:b.providerId}})).toThrow('new terminal')
  }finally{await dispatcher.close();db.close()}
})
