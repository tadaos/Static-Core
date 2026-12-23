import { expect, it } from 'vitest'
import { instancePipe, startPipe } from '../pipe'
import { SessionRegistry } from '../session-registry'
import { rpcCall } from '../../cli/client'
import { testAgent } from '../test-agent'

it('allows large screenshot responses only, keeping other responses and all requests bounded', async () => {
  const pipe = instancePipe('portal-test')
  const registry = new SessionRegistry(pipe)
  const actor = testAgent(registry)
  const data = 'A'.repeat(300000)
  const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: () => ({ data }) })
  try {
    const auth = registry.credentials(actor.id)
    expect(await rpcCall(auth, 'portal.command', { operation: { command: 'screenshot' } })).toEqual({ data })
    await expect(rpcCall(auth, 'portal.command', { operation: { command: 'read' } })).rejects.toThrow('Response too large')
    await expect(rpcCall(auth, 'list', {})).rejects.toThrow('Response too large')
    await expect(rpcCall(auth, 'portal.command', { operation: { command: 'type', text: data } })).rejects.toMatchObject({ mayHaveBeenSent: false })
  } finally {
    await server.close()
  }
})
