import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from './session-registry'
import { Requests } from './requests'
import { Store } from './store'
import { edgeConnections } from './connections'
import { Dispatcher } from './dispatcher'

function fixture() {
  const store = new Store(':memory:')
  const workspace = store.create('raw',process.cwd())
  const registry = new SessionRegistry('pipe')
  const requests = new Requests(store.db)
  const shell = registry.create(workspace.id,'pwsh')
  const origin = registry.create(workspace.id,'claude')
  const nodeId = randomUUID()
  const originNode = randomUUID()
  store.saveLayout(workspace.id,{
    nodes:[{id:nodeId,type:'terminal',schemaVersion:1,position:{x:0,y:0},data:{title:'raw',sessionId:shell.id}},
      {id:originNode,type:'terminal',schemaVersion:1,position:{x:0,y:0},data:{title:'origin',sessionId:origin.id}}],
    edges:[{id:'edge',source:originNode,target:nodeId}]
  })
  // The edge between the two cards is the permission (5.34), for the shell and for every invocation run in it.
  requests.connections = edgeConnections(store,registry).connected
  const lifecycle = registry.startupLifecycle(id=>requests.targetExited(id),()=>({promptRevision:1,promptSeq:2}))
  const card = {workspaceId:workspace.id,nodeId,sessionId:shell.id,preset:'opencode'}
  const ticket = {generation:shell.generation,humanInputRevision:0,promptRevision:1,seq:5}
  return {store,registry,requests,shell,origin,lifecycle,card,ticket}
}

it('reserves before Enter; only submitted launches run, requests bind a fresh execution and fail at the shell prompt', () => {
  const f = fixture()
  try {
    expect(f.registry.agentForCard(f.shell.id)).toBeUndefined()
    const first = f.lifecycle.reserve(f.card,f.ticket)
    const agent = f.registry.get(first.binding.agentId)
    expect(agent.token).toBe('')
    expect(f.registry.invocationEligible(agent.id)).toBe(false)
    expect(()=>f.lifecycle.reserve(f.card,f.ticket)).toThrow('invocation_active')
    f.lifecycle.submitted(first,{seq:6})
    expect(f.registry.invocationEligible(agent.id)).toBe(true)
    expect(agent.launchBaseline).toEqual({promptRevision:1,promptSeq:2})
    const row=f.requests.delivery.send(f.origin.id,first.binding,'request',randomUUID())
    expect(f.requests.connected(f.origin.id,agent.id)).toBe(true)
    f.registry.shellPrompt({sessionId:f.shell.id,generation:f.shell.generation+1,seq:7,promptRevision:2})
    expect(agent.active).toBe(true)
    f.registry.shellPrompt({sessionId:f.shell.id,generation:f.shell.generation,seq:7,promptRevision:2})
    expect(agent.active).toBe(false)
    expect(f.requests.get(row.id).outcome).toBe('failed')
    const next=f.lifecycle.reserve(f.card,f.ticket)
    expect(next.binding.agentId).not.toBe(agent.id)
    expect(f.requests.connected(f.origin.id,next.binding.agentId)).toBe(true)
    f.lifecycle.cancelled(next,{reason:'changed',mayHaveBeenSent:false})
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
    expect(f.registry.lastAgent(f.shell.id)).toBeUndefined()
  } finally {
    f.registry.close()
    f.store.close()
  }
})

it('invalidates even an ambiguous startup, ignores obsolete child exit and ends on the current child or shell exit', () => {
  const f = fixture()
  try {
    const first=f.lifecycle.reserve(f.card,f.ticket)
    f.lifecycle.cancelled(first,{reason:'write_failed',mayHaveBeenSent:true})
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
    expect(f.registry.get(first.binding.agentId).active).toBe(false)
    f.registry.childExited(first.binding.agentId)
    f.registry.childExited(first.binding.agentId)
    const next=f.lifecycle.reserve(f.card,f.ticket)
    f.lifecycle.submitted(next,{seq:6})
    f.registry.childExited(first.binding.agentId)
    expect(f.registry.activeInvocation(f.shell.id)?.id).toBe(next.binding.agentId)
    f.registry.revoke(f.shell.id)
    expect(f.registry.get(next.binding.agentId).active).toBe(false)
    expect(()=>f.lifecycle.submitted(next,{seq:8})).toThrow('raw_launch_changed')
  } finally {
    f.registry.close()
    f.store.close()
  }
})

it('rejects stale tickets, unknown presets, mismatched workspace and changed shell prompt before allocating', () => {
  const f = fixture()
  try {
    expect(()=>f.lifecycle.reserve({...f.card,preset:'not-an-agent'},f.ticket)).toThrow('raw_preset_unsupported')
    expect(()=>f.lifecycle.reserve({...f.card,workspaceId:randomUUID()},f.ticket)).toThrow('shell_ending')
    expect(()=>f.lifecycle.reserve(f.card,{...f.ticket,generation:10})).toThrow('shell_ending')
    expect(()=>f.lifecycle.reserve(f.card,{...f.ticket,promptRevision:0})).toThrow('shell_prompt_changed')
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
  } finally {
    f.registry.close()
    f.store.close()
  }
})
it('identifies a directly launched executable from its command, not the saved preset',()=>{
  const f=fixture()
  try {
    const reservation=f.lifecycle.reserve({...f.card,preset:'gone',command:'"C:\\tools\\codex.exe" -m x'},f.ticket)
    const agent=f.registry.get(reservation.binding.agentId)
    expect(agent).toMatchObject({provider:'codex',rawPreset:'codex'})
    f.lifecycle.submitted(reservation,{seq:6})
    expect(f.registry.agentForCard(f.shell.id)).toBe(agent)
    expect(f.registry.invocationEligible(agent.id)).toBe(true)
    f.registry.shellPrompt({sessionId:f.shell.id,generation:f.shell.generation,seq:7,promptRevision:2})
    expect(agent.active).toBe(false)
  } finally {f.registry.close();f.store.close()}
})

it('derives raw RPC identity from shell credentials; the card\'s connection serves the raw agent in both directions', async () => {
  const f = fixture()
  const dispatcher = new Dispatcher(f.registry,f.requests,{},undefined,()=>[
    {nodeId:f.card.nodeId,title:'raw',type:'terminal',sessionId:f.shell.id},
    {nodeId:randomUUID(),title:'peer',type:'terminal',sessionId:f.origin.id}
  ])
  try {
    const reservation = f.lifecycle.reserve(f.card,f.ticket)
    f.lifecycle.submitted(reservation,{seq:6})
    const agent = f.registry.get(reservation.binding.agentId)
    const shellCredentials = f.registry.credentials(f.shell.id)
    expect(f.registry.authenticate(shellCredentials)).toBe(f.shell)
    expect(()=>f.registry.authenticate(f.registry.credentials(agent.id))).toThrow('Unauthorized')
    const sent = await dispatcher.rpc(f.shell,'send',{target:f.origin.id,body:'raw asks',requestId:randomUUID()}) as {origin:string}
    expect(sent.origin).toBe(agent.id)
    const incoming = f.requests.delivery.send(f.origin.id,reservation.binding,'question',randomUUID())
    const reply = await dispatcher.rpc(f.shell,'reply',{requestId:incoming.id,result:'answer'}) as {outcome:string}
    expect(reply.outcome).toBe('replied')
    f.registry.childExited(agent.id)
    await expect(dispatcher.rpc(f.shell,'reply',{requestId:incoming.id,result:'other'})).rejects.toThrow('Somente o alvo')
    // Without the edge, the shell (and any agent in it) reaches nobody.
    f.store.saveLayout(f.card.workspaceId,{...f.store.workspace(f.card.workspaceId).layout,edges:[]})
    await expect(dispatcher.rpc(f.shell,'send',{target:f.origin.id,body:'raw asks',requestId:randomUUID()})).rejects.toThrow('não está conectado')
  } finally {
    await dispatcher.close()
    f.registry.close()
    f.store.close()
  }
})
