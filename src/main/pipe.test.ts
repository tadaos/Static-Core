import { describe, it, expect } from 'vitest'
import { SessionRegistry } from './session-registry'
import { instancePipe, startPipe } from './pipe'
import { rpcCall } from '../cli/client'
import { createConnection } from 'node:net'
describe('authenticated local pipe', () => {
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
  it('does not become ready if ACL application fails', async () => {
    const pipe = instancePipe('test'), registry = new SessionRegistry(pipe)
    await expect(startPipe({ pipe, registry, handler: () => ({}), applyAcl: async () => { throw new Error('ACL denied') } })).rejects.toThrow('ACL denied')
  })
})
