import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry, type ManagedSession } from './session-registry'
import { Invocations } from './invocations'
import { Dispatcher } from './dispatcher'
import { edgeCapabilities } from './capabilities'
import { regrantCard } from './edge-regrant'
import type { CanvasNode } from '../../packages/protocol'

function fixture() {
  const store=new Store(':memory:'), workspace=store.create('test',process.cwd())
  const registry=new SessionRegistry('pipe'), requests=new Requests(store.db)
  const shell=registry.create(workspace.id,'pwsh'), other=registry.create(workspace.id,'claude')
  // Match index.ts: Invocations subscribes first, capabilities second, regrant last.
  const invocations=new Invocations(registry,requests,()=>({launch:{file:process.execPath,args:[],env:{},preparedFiles:[],version:null,sha256:null},release(){}}))
  const dispatcher=new Dispatcher(registry,requests), caps=edgeCapabilities(store,registry,requests)
  const terminal=(sessionId:string):CanvasNode=>({id:randomUUID(),type:'terminal',schemaVersion:1,position:{x:0,y:0},data:{title:'terminal',sessionId}})
  const source=terminal(shell.id), target=terminal(other.id)
  const note:CanvasNode={id:randomUUID(),type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'note'}}
  const layout={nodes:[source,target,note],edges:[
    {id:'out',source:source.id,target:target.id,data:{capabilities:['ask' as const]}},
    {id:'in',source:target.id,target:source.id,data:{capabilities:['ask' as const]}},
    {id:'note',source:source.id,target:note.id,data:{capabilities:['read-note' as const,'edit-note' as const]}}
  ]}
  store.saveLayout(workspace.id,layout)
  const regrant=(cardId:string)=>regrantCard(store.workspace(workspace.id).layout,cardId,(edge,selection)=>caps.authorize(workspace.id,edge,selection))
  const unsubscribe=registry.onRevoke(id=>{
    const {shellId}=registry.get(id)
    if(shellId && registry.get(shellId).active)regrant(shellId)
  })
  const start=async()=>{
    const owner=invocations.connection()
    await owner.rpc(shell,'invocation.reserve',{provider:'claude',argv:[],cwd:process.cwd()})
    const agent=registry.activeInvocation(shell.id)!
    await owner.rpc(shell,'invocation.started',{invocationId:agent.id,pid:123})
    return {owner,agent}
  }
  // The await and post-hook current-identity check are the pipe handler's boundary in index.ts.
  const sessionStart=async(agent:ManagedSession)=>{
    const result=await dispatcher.rpc(agent,'hook.event',{event:'SessionStart',payload:{session_id:agent.providerId??randomUUID()}})
    if(agent.providerConfirmed && agent.shellId && agent.active && registry.activeInvocation(agent.shellId)===agent)regrant(agent.shellId)
    return result
  }
  const status=()=>caps.status(workspace.id)
  const grantCount=()=>store.db.prepare('SELECT COUNT(*) AS count FROM capabilities').get()!.count
  const noGrantsFor=(id:string)=>expect(store.db.prepare('SELECT * FROM capabilities WHERE origin=? OR target=?').all(id,id)).toEqual([])
  return {registry,requests,shell,other,note,invocations,start,sessionStart,regrant,status,noGrantsFor,grantCount,
    close:async()=>{unsubscribe(); invocations.close(); await dispatcher.close(); store.close()}}
}

it('rebinds agent → shell → next agent without duplicate grants or inheritance', async()=>{
  const f=fixture()
  try {
    f.regrant(f.shell.id)
    expect(f.status().out.binding).toEqual({originId:f.shell.id,targetId:f.other.id})
    expect(f.status().in).toMatchObject({binding:null,granted:[]})
    const first=await f.start(); await f.sessionStart(first.agent); await f.sessionStart(first.agent)
    expect(f.status().out.binding).toEqual({originId:first.agent.id,targetId:f.other.id})
    expect(f.status().in.binding).toEqual({originId:f.other.id,targetId:first.agent.id})
    expect(f.grantCount()).toBe(4)
    f.noGrantsFor(f.shell.id)
    expect(f.requests.permits(first.agent.id,f.note.id,'edit-note')).toBe(true)
    const queued=f.requests.send(f.other.id,first.agent.id,'old agent only')
    first.owner.close(); first.owner.close()
    f.noGrantsFor(first.agent.id)
    expect(f.requests.get(queued.id)).toMatchObject({outcome:'failed',reason:'target_exited'})
    expect(f.status().out.binding).toEqual({originId:f.shell.id,targetId:f.other.id})
    expect(f.status().in).toMatchObject({binding:null,granted:[],allowed:[]})
    expect(f.status().note.binding).toEqual({originId:f.shell.id,targetId:f.note.id})
    const next=await f.start()
    expect(f.status().out.binding).toBeNull()
    await f.sessionStart(next.agent)
    expect(f.status().out.binding).toEqual({originId:next.agent.id,targetId:f.other.id})
    expect(f.status().in.binding).toEqual({originId:f.other.id,targetId:next.agent.id})
    expect(f.grantCount()).toBe(4)
    f.noGrantsFor(f.shell.id); f.noGrantsFor(first.agent.id)
    expect(f.requests.list(next.agent.id)).toEqual([])
  } finally {await f.close()}
})

it('ending the shell revokes the child without regranting either identity', async()=>{
  const f=fixture()
  try {
    const {agent,owner}=await f.start(); await f.sessionStart(agent)
    f.registry.revoke(f.shell.id); owner.close()
    expect(agent.active).toBe(false)
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
    f.noGrantsFor(agent.id); f.noGrantsFor(f.shell.id)
    for(const status of Object.values(f.status()))expect(status).toMatchObject({binding:null,granted:[]})
  } finally {await f.close()}
})

it('ignores a substituted agent both after the SessionStart await and on a late hook', async()=>{
  const f=fixture()
  try {
    const first=await f.start()
    const pending=f.sessionStart(first.agent) // Confirms synchronously; post-hook continuation is pending.
    first.owner.close()
    const nextPending=f.start() // Reserve the new identity before the old handler resumes.
    await pending
    const next=await nextPending
    expect(f.status().out).toMatchObject({binding:null,granted:[]})
    f.noGrantsFor(next.agent.id); f.noGrantsFor(first.agent.id)
    await expect(f.sessionStart(first.agent)).rejects.toThrow('Session ended')
    await f.sessionStart(next.agent)
    expect(f.status().out.binding).toEqual({originId:next.agent.id,targetId:f.other.id})
    f.noGrantsFor(first.agent.id)
  } finally {await f.close()}
})
