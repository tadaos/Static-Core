import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { Store } from '../store'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { edgeCapabilities } from '../capabilities'
import { regrantCard } from '../edge-regrant'
import { PortalLifecycle } from './lifecycle'
import { Dispatcher } from '../dispatcher'
import type { PortalBroker } from './broker'
import { Invocations } from '../invocations'
import { wireCardSync } from '../wiring/card-sync'
import type { Core } from '../wiring/core'
import type { Launches } from '../wiring/launches'
import type { Edges } from '../wiring/portal'

it('grants without confirmation, keeps optional stale-proof checks, and revokes by node', async () => {
  const store = new Store(':memory:')
  const workspace = store.create('test', process.cwd())
  const requests = new Requests(store.db)
  const registry = new SessionRegistry('pipe')
  const shell = registry.create(workspace.id, 'pwsh')
  const lifecycle = new PortalLifecycle()
  const node = { workspaceId: workspace.id, portalId: randomUUID() }
  let binding = lifecycle.create(node)
  const terminal = { id: randomUUID(), type: 'terminal', schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: 'source', sessionId: shell.id } }
  const layout = { nodes: [terminal, { id: node.portalId, type: 'portal', schemaVersion: 1 as const, position: { x: 1, y: 1 }, data: { title: 'portal' } }], edges: [{ id: 'edge', source: terminal.id, target: node.portalId, data: { capabilities: ['portal' as const] } }] }
  store.saveLayout(workspace.id, layout)
  const caps = edgeCapabilities(store, registry, requests, { binding: () => binding, onInvalidate: callback => lifecycle.onInvalidate(callback), grantChanged: (node, hasGrant) => lifecycle.update(lifecycle.snapshot(node).binding, { hasGrant }) })
  const actor = { workspaceId: workspace.id, agentId: shell.id, generation: shell.generation }
  const confirm = () => ({ portalConfirmed: true as const, ...caps.status(workspace.id).edge.portal! })
  expect(caps.authorize(workspace.id, 'edge', ['portal'])).toEqual(['portal'])
  const oldConfirmation = confirm()
  expect(caps.authorize(workspace.id, 'edge', ['portal'], oldConfirmation)).toEqual(['portal'])
  expect(caps.permitsPortal(actor, binding)).toBe(true)
  const workspaceRead = vi.spyOn(store, 'workspace')
  expect(caps.permitsPortal(actor, binding)).toBe(true)
  expect(caps.permitsPortal(actor, binding)).toBe(true)
  expect(workspaceRead).not.toHaveBeenCalled()
  workspaceRead.mockRestore()
  expect(lifecycle.snapshot(node).hasGrant).toBe(true)
  expect(regrantCard(layout, shell.id, (edge, selection) => caps.authorize(workspace.id, edge, selection))).toEqual({edge:['portal']})
  const previous = binding
  binding = lifecycle.changeGeneration(binding)
  expect(caps.permitsPortal(actor, previous)).toBe(false)
  expect(caps.permitsPortal(actor, binding)).toBe(false)
  expect(requests.permits(shell.id, node.portalId, 'portal')).toBe(false)
  expect(() => caps.authorize(workspace.id, 'edge', ['portal'], oldConfirmation)).toThrow('portal_generation_changed')
  caps.authorize(workspace.id, 'edge', ['portal'], confirm())
  const child = registry.reserveInvocation(shell.id, 'claude', process.cwd())
  expect(caps.permitsPortal(actor, binding)).toBe(false)
  expect(caps.permitsPortal({ ...actor, agentId: child.id, generation: child.generation }, binding)).toBe(false)
  expect(() => caps.authorize(workspace.id, 'edge', ['portal'], oldConfirmation)).toThrow('agent_changed')
  caps.authorize(workspace.id, 'edge', ['portal'], confirm())
  caps.revokePortalNode(node)
  expect(requests.permits(child.id, node.portalId, 'portal')).toBe(false)
  expect(lifecycle.snapshot(node).hasGrant).toBe(false)
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId: node.portalId, title: 'portal', type: 'portal' }])
  dispatcher.usePortal({ lifecycle, broker: { close() {}, permits: caps.permitsPortal } as unknown as PortalBroker })
  lifecycle.update(binding, { title: 'Private title', url: 'https://example.com/?token=secret&view=1' })
  expect(await dispatcher.rpc(shell, 'portal.list', {})).toEqual([{ binding, url: 'https://example.com/?token=%5Bredacted%5D&view=1' }])
  caps.authorize(workspace.id, 'edge', ['portal'], confirm())
  expect(await dispatcher.rpc(child, 'portal.list', {})).toMatchObject([{ binding, title: 'Private title' }])
  store.saveLayout(workspace.id, { ...layout, edges: [] })
  expect(caps.permitsPortal({ ...actor, agentId: child.id, generation: child.generation }, binding)).toBe(false)
  expect(await dispatcher.rpc(child, 'portal.list', {})).toEqual([{ binding, url: 'https://example.com/?token=%5Bredacted%5D&view=1' }])
  await expect(dispatcher.rpc(shell, 'portal.command', { portalId: randomUUID(), instance: binding.instance, generation: binding.generation, operation: { command: 'read' } })).rejects.toThrow('portal_not_found')
  await dispatcher.close()
  store.close()
})

it('regrants remembered Portal edges on generation and agent changes without hooks or confirmation', async()=>{
  const store=new Store(':memory:'), workspace=store.create('P',process.cwd()), requests=new Requests(store.db), registry=new SessionRegistry('pipe')
  const shell=registry.create(workspace.id,'pwsh'), lifecycle=new PortalLifecycle(), node={workspaceId:workspace.id,portalId:randomUUID()}
  let binding=lifecycle.create(node)
  const source={id:randomUUID(),type:'terminal',schemaVersion:1 as const,position:{x:0,y:0},data:{title:'Source',sessionId:shell.id}}
  const layout={nodes:[source,{id:node.portalId,type:'portal',schemaVersion:1 as const,position:{x:1,y:1},data:{title:'Portal'}}],edges:[{id:'edge',source:source.id,target:node.portalId,data:{capabilities:['portal' as const]}}]}
  store.saveLayout(workspace.id,layout)
  const invocations=new Invocations(registry,requests,()=>({launch:{file:process.execPath,args:[],env:{},preparedFiles:[],version:null,sha256:null},release(){}}))
  const caps=edgeCapabilities(store,registry,requests,{
    binding:()=>{const state=lifecycle.snapshot(node);return state.destroyed?undefined:state.binding},
    onInvalidate:cb=>lifecycle.onInvalidate(cb),onChange:cb=>lifecycle.onProgress(progress=>cb(progress.binding)),
    grantChanged:(node,hasGrant)=>lifecycle.update(lifecycle.snapshot(node).binding,{hasGrant})
  })
  wireCardSync({store,requests,registry,state:{shuttingDown:false},links:{},agentCommands:new Map(),launchedProviders:new Map()} as unknown as Core,
    {invocations,launchedIn(){}} as unknown as Launches,{capabilities:caps} as Edges)
  try {
    caps.authorize(workspace.id,'edge',['portal'])
    const old=binding
    binding=lifecycle.changeGeneration(binding)
    expect(caps.permitsPortal({workspaceId:workspace.id,agentId:shell.id,generation:shell.generation},old)).toBe(false)
    expect(caps.permitsPortal({workspaceId:workspace.id,agentId:shell.id,generation:shell.generation},binding)).toBe(true)
    const owner=invocations.connection()
    await owner.rpc(shell,'invocation.reserve',{provider:'codex',argv:[],cwd:process.cwd()})
    const agent=registry.activeInvocation(shell.id)!
    await owner.rpc(shell,'invocation.started',{invocationId:agent.id,pid:123})
    expect(agent.providerConfirmed).not.toBe(true)
    expect(requests.permits(shell.id,node.portalId,'portal')).toBe(false)
    const actor={workspaceId:workspace.id,agentId:agent.id,generation:agent.generation}
    expect(caps.permitsPortal(actor,binding)).toBe(true)
    const dispatcher=new Dispatcher(registry,requests,{},undefined,()=>[{nodeId:node.portalId,title:'Portal conectado',type:'portal'}])
    dispatcher.usePortal({lifecycle,broker:{close(){},permits:caps.permitsPortal} as unknown as PortalBroker})
    expect(await dispatcher.rpc(agent,'list',{})).toContainEqual({id:node.portalId,nodeId:node.portalId,title:'Portal conectado',type:'portal',state:'available',capabilities:['portal'],binding})
    await dispatcher.close()
    caps.revokePortalNode(node)
    lifecycle.update(binding,{title:'progress after interrupt'})
    expect(caps.permitsPortal(actor,binding)).toBe(false)
    binding=lifecycle.changeGeneration(binding)
    expect(caps.permitsPortal(actor,binding)).toBe(true)
    store.saveLayout(workspace.id,{...layout,edges:[]})
    binding=lifecycle.changeGeneration(binding)
    expect(caps.permitsPortal(actor,binding)).toBe(false)
  } finally {invocations.close();registry.close();store.close()}
})
