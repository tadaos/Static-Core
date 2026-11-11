import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { cliVisibility, targetVisibility } from './agent-queue'
import { inspection } from './delivery/test-screens'

it('projects the current target state from settled inspections and never declares missing output idle',async()=>{
  const registry=new SessionRegistry('pipe'),agent=registry.create('w','codex')
  let screen=inspection(undefined,{lastOutputAt:1000,hashChangedAt:1000,hash:'a'})
  const visibility=targetVisibility(registry,async()=>screen,()=>10000)
  expect(await visibility(agent.id)).toMatchObject({state:'idle'})
  screen={...screen,lastOutputAt:9500}
  expect(await visibility(agent.id)).toMatchObject({state:'working'})
  screen={...screen,lastOutputAt:null}
  expect(await visibility(agent.id)).toMatchObject({state:'working'})
  expect(await visibility(agent.id,'user_permission')).toMatchObject({state:'waiting',waiting:'user_permission'})
  screen={...screen,lines:['Do you want to run this command?','1. Allow once','2. Deny'],rows:3,cursor:{x:0,y:1}}
  expect(await visibility(agent.id)).toMatchObject({state:'waiting',waiting:'user_permission'})
  registry.revoke(agent.id)
  expect(await visibility(agent.id)).toMatchObject({state:'exited'})
  registry.close()
})
it('labels by the current invocation OSC 7501 report, menus on screen first, and ignores stale or error reports (S)',async()=>{
  const registry=new SessionRegistry('pipe'),agent=registry.create('w','codex')
  // Codex idle with a footer that keeps changing: the hash says working, the report says idle.
  let screen=inspection(undefined,{lastOutputAt:9900,hashChangedAt:9900,hash:'b'})
  const visibility=targetVisibility(registry,async()=>screen,()=>10000)
  expect(await visibility(agent.id)).toMatchObject({state:'working'})
  screen={...screen,reported:{state:'idle',at:1},reportedInvocation:null}
  expect(await visibility(agent.id)).toMatchObject({state:'idle'})
  screen={...screen,reported:{state:'done',at:1}}
  expect(await visibility(agent.id)).toMatchObject({state:'idle'})
  screen={...screen,reported:{state:'working',at:1},lastOutputAt:1000,hashChangedAt:1000}
  expect(await visibility(agent.id)).toMatchObject({state:'working'})
  for(const [kind,waiting] of [['permission','user_permission'],['question','user_choice'],['auth','user_auth']] as const) {
    screen={...screen,reported:{state:'blocked',kind,at:1}}
    expect(await visibility(agent.id)).toEqual(expect.objectContaining({state:'waiting',waiting}))
  }
  // error falls back to the hash (settled here: idle); so does a report from another invocation.
  screen={...screen,reported:{state:'error',at:1}}
  expect(await visibility(agent.id)).toMatchObject({state:'idle'})
  screen={...screen,reported:{state:'working',at:1},reportedInvocation:'previous-invocation'}
  expect(await visibility(agent.id)).toMatchObject({state:'idle'})
  // A menu seen on screen wins over a declared idle.
  screen={...screen,reported:{state:'idle',at:1},reportedInvocation:null,lines:['Do you want to run this command?','1. Allow once','2. Deny'],rows:3,cursor:{x:0,y:1}}
  expect(await visibility(agent.id)).toMatchObject({state:'waiting',waiting:'user_permission'})
  registry.close()
})
it('adds live state and queued deferral reasons to list/status/send without overwriting durable request reasons',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const origin=registry.create('w','claude'),agent=registry.create('w','codex')
  agent.deliveryReason='human_control'
  const screen=inspection(undefined,{lastOutputAt:performance.now()-10000,hashChangedAt:performance.now()-10000,hash:'a'})
  const project=cliVisibility(registry,requests,async()=>screen),row=requests.send(origin.id,agent.id,'task')
  try {
    for(const method of ['send','status'])expect(await project(method,row)).toMatchObject({state:'idle',deliveryReason:'human_control',deferred:'adiado: human_control',reason:null})
    expect(await project('list',[{id:agent.id,type:'terminal',state:'ready'},{id:'note',type:'note',state:'available'}])).toEqual([
      expect.objectContaining({id:agent.id,state:'idle',deferred:'adiado: human_control',inFlight:0}),{id:'note',type:'note',state:'available'}
    ])
    // D73: the card's declared OSC 7501 state goes beside the screen's, only when there is one; S: it gives the label.
    expect(await project('list',[{id:agent.id,type:'terminal',state:'ready'}])).toEqual([expect.not.objectContaining({reported:expect.anything()})])
    const reported={state:'blocked' as const,kind:'permission' as const,at:1}
    const declaring=cliVisibility(registry,requests,async()=>({...screen,reported}))
    expect(await declaring('list',[{id:agent.id,type:'terminal',state:'ready'}])).toEqual([expect.objectContaining({state:'waiting',waiting:'user_permission',reported})])
    requests.attempted(row.id);requests.submit(agent.id,'codex','task','turn')
    expect(await project('status',{...requests.get(row.id),waiting:'user_choice'})).toMatchObject({state:'waiting',waiting:'user_choice'})
    expect(await project('status',requests.get(row.id))).not.toHaveProperty('deferred')
    expect(requests.get(row.id).reason).toBeNull()
  } finally {registry.close();db.close()}
})
it('counts confirmed pending requests at either end once per card, including old invocations',()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db)
  try {
    const a=requests.send('A','B','first'),b=requests.send('B','C','second'),queued=requests.send('D','B','queued')
    for(const row of [a,b]) {requests.attempted(row.id);requests.submit(row.target,'codex',row.body,row.id)}
    expect(requests.inFlight(['A','B'])).toBe(2)
    expect(requests.inFlight(['D'])).toBe(0)
    requests.screenReply(a.id,'done')
    expect(requests.inFlight(['B'])).toBe(1)
    requests.cancel('D',queued.id)
    expect(requests.inFlight([])).toBe(0)
  } finally {db.close()}
})
