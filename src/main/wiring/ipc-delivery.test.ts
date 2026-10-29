import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { wireDelivery } from './ipc-delivery'
import type { Core } from './core'
import type { Services } from './dispatcher'
import type { PipeState } from './pipe-server'

vi.mock('electron',()=>({app:{isPackaged:true,getAppPath:()=>process.cwd()}}))

it('shows degraded sandbox access as a warning while delivery stays enabled',()=>{
  const handlers=new Map<string,(...args:unknown[])=>unknown>()
  const snapshot={agent:{binding:{agentId:'agent'}},delivery:{enabled:true,reason:null,blockedBy:[]}}
  const core={
    handle:(name:string,callback:(...args:unknown[])=>unknown)=>handlers.set(name,callback),
    id:z.string(),store:{workspace:()=>({layout:{nodes:[{id:'node',data:{sessionId:'card'}}]}})},requests:{inFlight:()=>2},registry:{get:()=>({id:'agent',provider:'codex'}),list:()=>[{id:'agent',shellId:'card'}]}
  } as unknown as Core
  const services={dispatcher:{queueState:()=>snapshot},agentScreens:{}} as unknown as Services
  const pipe={server:{close:async()=>{}},error:null,degraded:'ACL helper timed out'} as PipeState
  wireDelivery(core,services,pipe)
  expect(handlers.get('queue:state')!('workspace','node')).toMatchObject({delivery:{enabled:true,reason:expect.stringContaining('degradado')}})
  expect(handlers.get('queue:state')!('workspace','node')).toMatchObject({inFlight:2})
  pipe.degraded=null
  expect(handlers.get('queue:state')!('workspace','node')).toMatchObject({delivery:{enabled:true,reason:null}})
  pipe.error='listen failed'
  expect(handlers.get('queue:state')!('workspace','node')).toMatchObject({delivery:{enabled:false,reason:expect.stringContaining('indisponível')}})
})
