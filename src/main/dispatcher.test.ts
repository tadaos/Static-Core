import { it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Requests, renderEnvelope } from './requests'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { fakeTui } from './delivery/test-tui'
// Two cards of one workspace, each with its node, for a dispatcher that delivers to a fake TUI (delivery/test-tui.ts).
function cards(first:'claude'|'codex',second:'claude'|'codex',options:Parameters<typeof fakeTui>[1]={},create:Parameters<SessionRegistry['create']>[2]={}){
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),workspace=randomUUID()
  const a=registry.create(workspace,first),b=registry.create(workspace,second,create),fake=fakeTui(registry,options)
  const names=[{nodeId:randomUUID(),type:'terminal' as const,title:'A',sessionId:a.id},{nodeId:randomUUID(),type:'terminal' as const,title:'B',sessionId:b.id}]
  const dispatcher=new Dispatcher(registry,requests,undefined,()=>names,fake.tui)
  return {db,requests,registry,workspace,a,b,names,dispatcher,...fake}
}
it('logs deliveryReason changes once without logging repeated deferrals',async()=>{
  let reason='busy'
  const {db,requests,registry,a:origin,b:target,dispatcher}=cards('claude','codex',{ready:()=>({ready:false,reason})})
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
  const {db,requests,registry,a:origin,b:target,names,dispatcher,pastes}=cards('claude','codex')
  names[0].title='Claude Origin';names[1].title='Codex Target'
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
    expect(pastes()).toEqual(['Codex Target here. Full result.\nSecond line.'])
  } finally {await dispatcher.close();registry.close();db.close()}
})
it('refuses a send whose text the delivery host would never paste, instead of accepting it to fail unseen (D38)',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const origin=registry.create('w','claude'),target=registry.create('w','codex')
  const dispatcher=new Dispatcher(registry,requests,undefined,
    ()=>[{nodeId:'a',type:'terminal',title:'Opus',sessionId:origin.id},{nodeId:'b',type:'terminal',title:'GPT-Sol',sessionId:target.id}])
  try {
    for(const body of ['Tarefa 1\r\nrevise','col\tuna','']) await expect(dispatcher.rpc(origin,'send',{target:'GPT-Sol',body,requestId:randomUUID()})).rejects.toThrow('no control characters')
    await expect(dispatcher.rpc(origin,'send',{target:'GPT-Sol',body:'é'.repeat(16385),requestId:randomUUID()})).rejects.toThrow('32 KB')
    expect(await dispatcher.rpc(origin,'send',{target:'GPT-Sol',body:'é'.repeat(16384),requestId:randomUUID()})).toMatchObject({outcome:'pending'})
  } finally {await dispatcher.close();registry.close();db.close()}
})
it.each(['attempting', 'attempted', 'confirmed'] as const)('blocks a subsequent request while a %s write has pending outcome', async phase => {
  const { db, requests, registry, workspace, a: origin, b: target, names, dispatcher, pastes } = cards('claude', 'codex')
  const first = requests.send(origin.id, target.id, 'first'), second = requests.send(origin.id, target.id, 'second')
  requests.delivery.bind(first.id, { workspaceId: workspace, nodeId: names[1].nodeId, cardId: target.id, agentId: target.id, generation: target.generation })
  db.prepare('UPDATE agent_requests SET delivery_phase=?,attempted_at=? WHERE id=?').run(phase, Date.now(), first.id)
  try {
    await dispatcher.pump(target.id)
    expect(pastes()).toEqual([])
    expect(requests.get(first.id).outcome).toBe('pending')
    expect(requests.get(second.id).delivery_phase).toBe('queued')
    requests.reply(target.id, first.id, 'done')
    await dispatcher.pump(target.id)
    expect(pastes()).toEqual(['second'])
  } finally { registry.close(); await dispatcher.close(); db.close() }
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
  // The screen never takes the Enter: each attempt ends uncertain (enter_not_confirmed).
  const { db, requests, a, b, dispatcher, screen, pastes } = cards('claude','claude')
  screen.clears = false
  const first = requests.send(a.id,b.id,'one'), second = requests.send(a.id,b.id,'two')
  try {
    dispatcher.pause(b.id,true); await dispatcher.pump(b.id); expect(pastes()).toEqual([])
    await dispatcher.rpc(a,'cancel',{requestId:second.id}); expect(requests.get(second.id).outcome).toBe('cancelled')
    b.paused=false; await Promise.all([dispatcher.pump(b.id),dispatcher.pump(b.id)])
    expect(pastes()).toEqual(['one']); expect(requests.get(first.id)).toMatchObject({outcome:'unknown',reason:'enter_not_confirmed'})
    await dispatcher.pump(b.id); expect(pastes()).toEqual(['one'])
    await expect(dispatcher.rpc(a,'cancel',{requestId:first.id})).rejects.toThrow('already attempted')
    // The user emptied the composer: the next request goes, the uncertain one is never pasted again.
    screen.clear()
    const third=requests.send(a.id,b.id,'three')
    await dispatcher.pump(b.id);expect(pastes()).toEqual(['one','three'])
    requests.resolveUnknown(first.id);screen.clear();await dispatcher.pump(b.id)
    expect(pastes()).toEqual(['one','three']);expect(requests.get(first.id).outcome).toBe('unknown');expect(requests.get(third.id).outcome).toBe('unknown')
  } finally { await dispatcher.close(); db.close() }
})
it('drains an aborted in-flight delivery before the database can close',async()=>{
  // The host waits after its paste until the test lets it go on, with the dispatcher already closing.
  let release!:()=>void
  const held=new Promise<void>(resolve=>{release=resolve})
  const f=cards('claude','claude',{sleep:()=>f.writes.length?held:undefined})
  const row=f.requests.send(f.a.id,f.b.id,'drain')
  const pumping=f.dispatcher.pump(f.b.id)
  for(let i=0;i<1000&&!f.writes.length;i++)await Promise.resolve()
  expect(f.pastes()).toEqual(['drain'])
  const closing=f.dispatcher.close()
  release();await closing;await pumping
  expect(f.requests.get(row.id)).toMatchObject({outcome:'unknown',reason:'cancelled'});expect(f.writes).toHaveLength(1);f.db.close()
})
it('delivers a queued client deadline and continues after a preflight failure',async()=>{
  const {db,requests,a,b,dispatcher,pastes}=cards('codex','codex')
  // A control character never reaches a TUI: the host refuses the text before any write.
  const first=requests.send(a.id,b.id,'unsafe\x01text'),second=requests.send(a.id,b.id,'next');requests.expire(second.id)
  try {
    await dispatcher.pump(b.id);expect(requests.get(first.id)).toMatchObject({outcome:'failed',reason:'unsafe_envelope',delivery_state:'queued'});expect(pastes()).toEqual([])
    await dispatcher.pump(b.id);expect(requests.get(second.id)).toMatchObject({outcome:'pending',delivery_phase:'confirmed'});expect(pastes()).toEqual(['next'])
  }finally{await dispatcher.close();db.close()}
})
it('does not erase a provider mismatch arriving during delivery await',async()=>{
  let raced=false
  const f=cards('claude','claude',{sleep:()=>{
    if(raced)return
    raced=true
    expect(()=>f.dispatcher.hook(f.b,{event:'SessionStart',payload:{session_id:randomUUID()}})).toThrow('mismatch')
  }},{providerId:randomUUID()})
  const {db,requests,a,b,dispatcher}=f
  requests.send(a.id,b.id,'race')
  try {
    await dispatcher.pump(b.id);expect(raced).toBe(true);expect(b.providerChanged).toBe(true);expect(b.deliveryReason).toBe('provider_session_changed')
    expect(f.pastes()).toEqual([])
    expect(()=>dispatcher.hook(b,{event:'SessionStart',payload:{session_id:b.providerId}})).toThrow('new terminal')
  }finally{await dispatcher.close();db.close()}
})
