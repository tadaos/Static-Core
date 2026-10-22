import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from './session-registry'
import { Invocations } from './invocations'
import { Dispatcher } from './dispatcher'
import { Requests } from './requests'
import { DatabaseSync } from 'node:sqlite'

it('requires a real card, distinguishes unknown cards, and preserves direct legacy cards', () => {
  const registry=new SessionRegistry('pipe'), shell=registry.create('w','pwsh'), legacy=registry.create('w','claude')
  const agent=registry.reserveInvocation(shell.id,'codex',process.cwd())
  for(const lookup of [(id:string)=>registry.agentForCard(id),(id:string)=>registry.lastAgent(id),(id:string)=>registry.requireAgent(id,agent.id)]) {
    expect(()=>lookup('missing')).toThrow(/^Unknown session$/)
    expect(()=>lookup(agent.id)).toThrow(/^Session is not a card$/)
  }
  expect(registry.agentForCard(shell.id)).toBe(agent)
  expect(registry.requireAgent(legacy.id,legacy.id)).toBe(legacy)
  expect(registry.lastAgent(legacy.id)).toMatchObject({invocationId:legacy.id,provider:'claude'})
  expect(()=>registry.requireAgent(shell.id,legacy.id)).toThrow(/^agent_changed$/)
  registry.revoke(agent.id)
  expect(registry.agentForCard(shell.id)).toBeUndefined()
  expect(()=>registry.requireAgent(shell.id,agent.id)).toThrow(/^agent_changed$/)
  expect(()=>registry.agentForCard(agent.id)).toThrow(/^Session is not a card$/)
})

it('retains only a started conversation, confirms its provider, and returns credential-free copies', async () => {
  const registry=new SessionRegistry('pipe'), shell=registry.create('w','pwsh')
  const service=new Invocations(registry,{targetExited(){}},()=>({launch:{file:process.execPath,args:[],env:{},preparedFiles:[],version:null,sha256:null},release(){}}))
  const reserve=async()=>{const owner=service.connection(); await owner.rpc(shell,'invocation.reserve',{provider:'codex',argv:[],cwd:process.cwd()}); return owner}
  try {
    expect(registry.agentForCard(shell.id)).toBeUndefined()
    let owner=await reserve(), agent=registry.activeInvocation(shell.id)!
    expect(registry.agentForCard(shell.id)).toBe(agent)
    expect(registry.lastAgent(shell.id)).toBeUndefined()
    await owner.rpc(shell,'invocation.started',{invocationId:agent.id,pid:1})
    expect(registry.lastAgent(shell.id)).toEqual({invocationId:agent.id,provider:'codex',providerId:null})
    const providerId=randomUUID(); registry.bind(agent.id,providerId); owner.close()
    const last={invocationId:agent.id,provider:'codex',providerId}
    expect(registry.lastAgent(shell.id)).toEqual(last)
    registry.lastAgent(shell.id)!.providerId=null
    expect(registry.lastAgent(shell.id)).toEqual(last)
    owner=await reserve(); owner.close() // A failed reservation must not replace the last conversation.
    expect(registry.lastAgent(shell.id)).toEqual(last)
    expect(()=>registry.requireAgent(shell.id,agent.id)).toThrow('agent_changed')
    registry.revoke(shell.id); expect(registry.lastAgent(shell.id)).toEqual(last)
  } finally { service.close() }
})
it('pauses the captured current agent only and retains direct legacy behavior', async () => {
  const registry=new SessionRegistry('pipe'), shell=registry.create('w','pwsh'), legacy=registry.create('w','claude')
  const db=new DatabaseSync(':memory:'), dispatcher=new Dispatcher(registry,new Requests(db))
  try {
    const first=registry.reserveInvocation(shell.id,'claude',process.cwd())
    dispatcher.pauseCard(shell.id,first.id,true); expect(first.paused).toBe(true); expect(shell.paused).toBe(false)
    registry.revoke(first.id)
    const second=registry.reserveInvocation(shell.id,'codex',process.cwd())
    expect(()=>dispatcher.pauseCard(shell.id,first.id,true)).toThrow('agent_changed')
    expect(second.paused).toBe(false)
    dispatcher.pauseCard(legacy.id,legacy.id,true); expect(legacy.paused).toBe(true)
    registry.revoke(legacy.id); expect(registry.agentForCard(legacy.id)).toBeUndefined()
  } finally { await dispatcher.close(); db.close() }
})
