import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from '../main/session-registry'
import { Dispatcher } from '../main/dispatcher'
import { Requests } from '../main/requests'
import { runCommand } from './commands'
import { commandHelp } from './help'
import type { RpcCall } from '../hooks/dispatch'
import type { Credentials } from './client'

function fixture() {
  const db=new DatabaseSync(':memory:'), registry=new SessionRegistry('pipe'), requests=new Requests(db)
  const shell=registry.create('w','pwsh'), origin=registry.create('w','claude'), agent=registry.reserveInvocation(shell.id,'codex',process.cwd())
  const dispatcher=new Dispatcher(registry,requests)
  const call:RpcCall=async<T>(credentials:Credentials,method:string,params:unknown)=>dispatcher.rpc(registry.authenticate(credentials),method,params) as Promise<T>
  const run=(argv:string[], actor=shell)=>runCommand(argv,registry.credentials(actor.id),call,{readStdin:async()=>''})
  requests.grant(origin.id,agent.id,'ask')
  const row=requests.send(origin.id,agent.id,'body',randomUUID())
  return {registry,requests,shell,origin,agent,dispatcher,row,run,close:async()=>{await dispatcher.close();db.close()}}
}

it.each(['pause','resume'])('%s requires the captured agent for shell and invocation credentials', async command=>{
  const f=fixture(), paused=command==='pause'
  try {
    for(const actor of [f.shell,f.agent]) {
      f.agent.paused=!paused
      await expect(f.run([command],actor)).rejects.toThrow('agent_changed')
      await expect(f.run([command,'--expected-agent-id',randomUUID()],actor)).rejects.toThrow('agent_changed')
      expect(f.agent.paused).toBe(!paused)
      expect(await f.run([command,'--expected-agent-id',f.agent.id],actor)).toEqual({paused})
      expect(f.agent.paused).toBe(paused); expect(f.shell.paused).toBe(false)
    }
    f.registry.revoke(f.agent.id)
    const next=f.registry.reserveInvocation(f.shell.id,'claude',process.cwd()); next.paused=!paused
    await expect(f.run([command,'--expected-agent-id',f.agent.id])).rejects.toThrow('agent_changed')
    expect(next.paused).toBe(!paused)
    f.registry.revoke(next.id)
    await expect(f.run([command,'--expected-agent-id',next.id])).rejects.toThrow('agent_changed')
  } finally { await f.close() }
})
it('cancel checks both the current binding and the request target before mutation', async()=>{
  const f=fixture()
  try {
    for(const expected of [undefined,randomUUID()]) {
      await expect(f.run(['cancel',f.row.id,...(expected?['--expected-agent-id',expected]:[])],f.origin)).rejects.toThrow('agent_changed')
      expect(f.requests.get(f.row.id).outcome).toBe('pending')
    }
    f.registry.revoke(f.agent.id)
    const next=f.registry.reserveInvocation(f.shell.id,'codex',process.cwd())
    // Even the new current id must not authorize cancellation of an old invocation's row.
    for(const expected of [f.agent.id,next.id]) await expect(f.run(['cancel',f.row.id,'--expected-agent-id',expected],f.origin)).rejects.toThrow('agent_changed')
    expect(f.requests.get(f.row.id).outcome).toBe('pending')
    f.requests.grant(f.origin.id,next.id,'ask')
    const row=f.requests.send(f.origin.id,next.id,'new',randomUUID())
    expect(await f.run(['cancel',row.id,'--expected-agent-id',next.id],f.origin)).toMatchObject({outcome:'cancelled'})
  } finally { await f.close() }
})
it('the identity guard never grants request ownership or allows cancelling attempted delivery', async()=>{
  const f=fixture()
  try {
    await expect(f.run(['cancel',f.row.id,'--expected-agent-id',f.agent.id])).rejects.toThrow('não pertence')
    f.requests.attempted(f.row.id)
    await expect(f.run(['cancel',f.row.id,'--expected-agent-id',f.agent.id],f.origin)).rejects.toThrow('already attempted')
    expect(f.requests.get(f.row.id).outcome).toBe('pending')
  } finally { await f.close() }
})
it('direct legacy agents retain pause/resume/cancel and validate an explicit expected id', async()=>{
  const f=fixture()
  try {
    const target=f.registry.create('w','claude')
    await f.run(['pause'],target); expect(target.paused).toBe(true)
    await f.run(['resume'],target); expect(target.paused).toBe(false)
    await expect(f.run(['pause','--expected-agent-id',f.agent.id],target)).rejects.toThrow('agent_changed')
    f.requests.grant(f.origin.id,target.id,'ask')
    const row=f.requests.send(f.origin.id,target.id,'legacy',randomUUID())
    expect(await f.run(['cancel',row.id],f.origin)).toMatchObject({outcome:'cancelled'})
  } finally { await f.close() }
})
it.each([
  ['pause','--expected-agent-id'],
  ['resume','--expected-agent-id','--other'],
  ['pause','--expected-agent-id','a','--expected-agent-id','b'],
  ['cancel','request','--expected-agent-id','a','extra'],
].map(argv=>({argv})))('rejects malformed CLI flags before sending: $argv',async ({argv})=>{
  let calls=0
  const call:RpcCall=async<T>()=>{calls++;return {} as T}
  await expect(runCommand(argv,{pipe:'p',sessionId:'s',generation:1,token:'t'},call,{readStdin:async()=>''})).rejects.toThrow()
  expect(calls).toBe(0)
})
it('documents the guard for all three actions',()=>{
  for(const command of ['pause','resume','cancel']) expect(commandHelp(['help',command])).toContain('--expected-agent-id <id>')
})
