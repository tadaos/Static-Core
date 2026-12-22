import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createDispatcher } from './dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { rememberIdentity } from '../identity'
import type { Core } from './core'
import type { Launches } from './launches'

vi.mock('electron',()=>({app:{getPath:()=>tmpdir()}}))
it('enables each recognized command independent of a missing preset detector',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe'),workspace=randomUUID()
  const agents=['claude','codex','opencode','agy'].map(command=>{
    const agent=registry.create(workspace,'codex')
    rememberIdentity(agent,command)
    return agent
  })
  const core={registry,requests,store:{workspace:()=>({layout:{nodes:agents.map(agent=>({id:randomUUID(),type:'terminal',data:{title:'Card',sessionId:agent.id}}))}})},terminals:{},roleList:()=>[]} as unknown as Core
  const {dispatcher}=createDispatcher(core,{baselines:{get:()=>undefined}} as unknown as Launches,()=>false)
  try {
    for(const agent of agents)expect(dispatcher.deliveryStatus(agent.id)).toMatchObject({enabled:true,reason:null})
    rememberIdentity(agents[0],'pwsh')
    expect(dispatcher.deliveryStatus(agents[0].id).enabled).toBe(false)
  } finally {await dispatcher.close();registry.close();db.close()}
})
