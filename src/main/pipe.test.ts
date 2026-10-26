import { describe, it, expect, vi } from 'vitest'
import { SessionRegistry } from './session-registry'
import { instancePipe, startPipe } from './pipe'
import { rpcCall } from '../cli/client'
import { createConnection } from 'node:net'
import { RpcApplicationError, errorExitCode } from '../cli/errors'
import { runCommand } from '../cli/commands'
describe('authenticated local pipe', () => {
  it('carries explicit app errors to send/ask without an unconfirmed warning; a missing pipe is pre-write',async()=>{
    const pipe=instancePipe('test'),registry=new SessionRegistry(pipe),session=registry.create('w','pwsh')
    const message='Sem permissão ask de Origem para Revisor. Peça ao usuário para ligar os dois cards no canvas e marcar Enviar pedidos (ask).'
    let calls=0
    const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>{calls++;throw new Error(message)}})
    try {
      for(const command of ['send','ask']) {
        try {await runCommand([command,'Revisor','oi'],registry.credentials(session.id),rpcCall,{readStdin:async()=>''});throw new Error('expected failure')}
        catch(error){expect(error).toBeInstanceOf(RpcApplicationError);expect((error as Error).message).toBe(message);expect(errorExitCode(error)).toBe(3)}
      }
      expect(calls).toBe(2)
    }finally{await server.close()}
    await expect(rpcCall(registry.credentials(session.id),'list',{})).rejects.toMatchObject({mayHaveBeenSent:false})
  })
  it('frames Unicode, rejects bad tokens and revoked generations, never exposes token in list', async () => {
    const pipe = instancePipe('test'), registry = new SessionRegistry(pipe), session = registry.create('workspace', 'codex')
    const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: (s,m,p) => ({ session: s.id, method: m, payload: p }) })
    try {
      const credentials = registry.credentials(session.id)
      expect(await rpcCall(credentials, 'echo', { text: 'ação 🙂' })).toEqual({ session: session.id, method: 'echo', payload: { text: 'ação 🙂' } })
      expect(JSON.stringify(registry.list())).not.toContain(credentials.token)
      await expect(rpcCall({ ...credentials, token: '0'.repeat(64) }, 'echo', {})).rejects.toThrow('Unauthorized')
      registry.revoke(session.id)
      await expect(rpcCall(credentials, 'echo', {})).rejects.toThrow('Unauthorized')
    } finally { await server.close() }
  })
  it('closes on oversize and client deadline, without retry', async () => {
    const pipe = instancePipe('test'), registry = new SessionRegistry(pipe), s = registry.create('w', 'codex')
    let calls = 0
    const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: async () => { calls++; await new Promise(r => setTimeout(r,100)); return {} } })
    try {
      await expect(rpcCall(registry.credentials(s.id), 'slow', {}, { timeoutMs: 20 })).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(calls).toBe(1)
      await new Promise<void>((resolve,reject) => { const socket = createConnection(pipe, () => socket.write('x'.repeat(262145))); socket.on('error', reject); socket.on('close', () => resolve()) })
      expect(calls).toBe(1)
    } finally { await server.close() }
  })
  it('retries ACL three times, logs failures and keeps authenticated RPC available in degraded mode', async () => {
    const pipe = instancePipe('test'), registry = new SessionRegistry(pipe), session=registry.create('w','codex')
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
    const pipe=instancePipe('test'),registry=new SessionRegistry(pipe)
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    const applyAcl=vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined)
    const server=await startPipe({pipe,registry,handler:()=>({}),applyAcl})
    try {expect(applyAcl).toHaveBeenCalledTimes(2);expect(server.degraded).toBeNull()}
    finally {await server.close();log.mockRestore()}
  })
})
