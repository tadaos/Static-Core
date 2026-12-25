import { describe, it, expect, vi } from 'vitest'
import { SessionRegistry } from './session-registry'
import { instancePipe, startPipe } from './pipe'
import { rpcCall } from '../cli/client'
import { createConnection } from 'node:net'
import { RpcApplicationError, errorExitCode } from '../cli/errors'
import { runCommand } from '../cli/commands'
import { randomUUID } from 'node:crypto'
import { testAgent } from './test-agent'
// A pipe name is machine-wide: two runs at once (the gate's export and the working tree) must not meet on one.
const uniquePipe = (name: string) => instancePipe(`${name}-${randomUUID().slice(0, 8)}`)
describe('authenticated local pipe', () => {
  it('keeps the instance address stable and validates instance names',()=>{
    expect(instancePipe('dev')).toBe('\\\\.\\pipe\\stcore-dev')
    expect(instancePipe('dev')).toBe(instancePipe('dev'))
    expect(()=>instancePipe('../bad')).toThrow('Invalid instance')
  })
  it('retries an occupied address after two seconds without changing it',async()=>{
    const pipe=uniquePipe('retry-test'),registry=new SessionRegistry(pipe),session=testAgent(registry)
    const first=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>({})})
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    const errors:(string|null)[]=[],started=Date.now()
    const second=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>({ok:true}),onBindError:error=>{errors.push(error);if(error)void first.close()}})
    try {
      expect(Date.now()-started).toBeGreaterThanOrEqual(1950)
      expect(errors[0]).toContain(pipe);expect(errors.at(-1)).toBeNull()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('retrying in 2 s'))
      expect(await rpcCall(registry.credentials(session.id),'list',{})).toEqual({ok:true})
    } finally {await second.close();log.mockRestore();registry.close()}
  })
  it('describes a live app even for previous-session credentials without authorizing operations',async()=>{
    const pipe=uniquePipe('describe-test'),registry=new SessionRegistry(pipe),session=testAgent(registry)
    const handler=vi.fn(()=>({ok:true})),server=await startPipe({pipe,registry,applyAcl:async()=>{},handler,describe:{instance:'dev',version:'1.2.3'}})
    try {
      const credentials=registry.credentials(session.id)
      const result=await rpcCall(credentials,'describe',{})
      expect(result).toMatchObject({instance:'dev',version:'1.2.3',pid:process.pid,sessionKnown:true})
      expect(JSON.stringify(result)).not.toContain(credentials.token)
      const stale={...credentials,token:'0'.repeat(64)}
      expect(await rpcCall(stale,'describe',{})).toMatchObject({sessionKnown:false})
      expect(await rpcCall({...credentials,generation:credentials.generation+1},'describe',{})).toMatchObject({sessionKnown:false})
      expect(await rpcCall({...credentials,sessionId:'previous-app'},'describe',{})).toMatchObject({sessionKnown:false})
      await expect(rpcCall(stale,'list',{})).rejects.toThrow('Unauthorized')
      expect(handler).not.toHaveBeenCalled()
    } finally {await server.close();registry.close()}
  })
  it('carries a component.read answer up to 512 KiB, while other methods keep the common frame limit',async()=>{
    const pipe=uniquePipe('component-read-limit'),registry=new SessionRegistry(pipe),session=testAgent(registry)
    const big={values:'x'.repeat(500*1024)}
    const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>big})
    try {
      const credentials=registry.credentials(session.id)
      expect(await rpcCall(credentials,'component.read',{})).toEqual(big)
      await expect(rpcCall(credentials,'component.list',{})).rejects.toThrow('Response too large')
    } finally {await server.close();registry.close()}
  })
  it('cancels an occupied-pipe retry when the app shuts down',async()=>{
    const pipe=uniquePipe('retry-abort'),registry=new SessionRegistry(pipe),abort=new AbortController()
    const first=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>({})})
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    try {
      await expect(startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>({}),signal:abort.signal,onBindError:error=>{if(error)abort.abort()}})).rejects.toMatchObject({name:'AbortError'})
    } finally {await first.close();registry.close();log.mockRestore()}
  })
  it('carries explicit app errors to send and check without an unconfirmed warning; a missing pipe is pre-write',async()=>{
    const pipe=uniquePipe('test'),registry=new SessionRegistry(pipe),session=testAgent(registry)
    const message='Sem permissão ask de Origem para Revisor. Peça ao usuário para ligar os dois cards no canvas e marcar Enviar pedidos (ask).'
    let calls=0
    const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>{calls++;throw new Error(message)}})
    try {
      for(const command of ['send','check']) {
        try {await runCommand([command,'Revisor',...(command==='send'?['oi']:[])],registry.credentials(session.id),rpcCall,{readStdin:async()=>''});throw new Error('expected failure')}
        catch(error){expect(error).toBeInstanceOf(RpcApplicationError);expect((error as Error).message).toBe(message);expect(errorExitCode(error)).toBe(3)}
      }
      expect(calls).toBe(2)
    }finally{await server.close()}
    await expect(rpcCall(registry.credentials(session.id),'list',{})).rejects.toMatchObject({mayHaveBeenSent:false})
  })
  it('frames Unicode, rejects bad tokens and revoked generations, never exposes token in list', async () => {
    const pipe = uniquePipe('test'), registry = new SessionRegistry(pipe), session = testAgent(registry)
    const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: (s,m,p) => ({ session: s.id, method: m, payload: p }) })
    try {
      const credentials = registry.credentials(session.id)
      expect(await rpcCall(credentials, 'check', { text: 'ação 🙂' })).toEqual({ session: session.id, method: 'check', payload: { text: 'ação 🙂' } })
      expect(JSON.stringify(registry.list())).not.toContain(credentials.token)
      await expect(rpcCall({ ...credentials, token: '0'.repeat(64) }, 'check', {})).rejects.toThrow('Unauthorized')
      registry.revoke(session.id)
      await expect(rpcCall(credentials, 'check', {})).rejects.toThrow('Unauthorized')
    } finally { await server.close() }
  })
  it('authenticates no terminal, and serves an agent card only its own methods', async () => {
    const pipe = uniquePipe('test'), registry = new SessionRegistry(pipe), shell = registry.createTerminal('w'), agent = testAgent(registry)
    const handler = vi.fn(() => ({})), server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler })
    try {
      for (const token of ['', '0'.repeat(64)]) await expect(rpcCall({ pipe, sessionId: shell.id, generation: 1, token }, 'list', {})).rejects.toThrow('Unauthorized')
      for (const method of ['hook.event', 'invocation.reserve', 'raw', 'terminal.create']) await expect(rpcCall(registry.credentials(agent.id), method, {})).rejects.toThrow('Unknown RPC method')
      expect(handler).not.toHaveBeenCalled()
    } finally { await server.close() }
  })
  it('closes on oversize and client deadline, without retry', async () => {
    const pipe = uniquePipe('test'), registry = new SessionRegistry(pipe), s = testAgent(registry)
    let calls = 0
    const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: async () => { calls++; await new Promise(r => setTimeout(r,100)); return {} } })
    try {
      await expect(rpcCall(registry.credentials(s.id), 'list', {}, { timeoutMs: 20 })).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(calls).toBe(1)
      await new Promise<void>((resolve,reject) => { const socket = createConnection(pipe, () => socket.write('x'.repeat(262145))); socket.on('error', reject); socket.on('close', () => resolve()) })
      expect(calls).toBe(1)
    } finally { await server.close() }
  })
  it('retries ACL three times, logs failures and keeps authenticated RPC available in degraded mode', async () => {
    const pipe = uniquePipe('test'), registry = new SessionRegistry(pipe), session=testAgent(registry)
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    const applyAcl=vi.fn(async()=>{throw new Error('ACL denied')})
    const server=await startPipe({ pipe, registry, handler: () => ({ok:true}), applyAcl })
    try {
      expect(applyAcl).toHaveBeenCalledTimes(3)
      expect(server.degraded).toBe('ACL denied')
      expect(log).toHaveBeenCalledTimes(4)
      expect(await rpcCall(registry.credentials(session.id),'list',{})).toEqual({ok:true})
      await expect(rpcCall({...registry.credentials(session.id),token:'0'.repeat(64)},'list',{})).rejects.toThrow('Unauthorized')
    } finally {await server.close();log.mockRestore()}
  })
  it('recovers from transient ACL failure without marking delivery degraded',async()=>{
    const pipe=uniquePipe('test'),registry=new SessionRegistry(pipe)
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    const applyAcl=vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined)
    const server=await startPipe({pipe,registry,handler:()=>({}),applyAcl})
    try {expect(applyAcl).toHaveBeenCalledTimes(2);expect(server.degraded).toBeNull()}
    finally {await server.close();log.mockRestore()}
  })
})
