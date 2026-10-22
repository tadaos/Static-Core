import { expect, it, vi } from 'vitest'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { SessionRegistry } from './session-registry'
import { Invocations } from './invocations'
import { startPipe, instancePipe } from './pipe'

it('bounds pending preparation by an absolute deadline, without renewing it on incoming data', async () => {
  const pipe = instancePipe('deadline'), registry = new SessionRegistry(pipe), shell = registry.create('w', 'pwsh')
  let entered!: () => void, complete!: () => void
  const ready = new Promise<void>(r => { entered = r }), release = vi.fn()
  const service = new Invocations(registry, { targetExited() {} }, async () => {
    entered(); await new Promise<void>(r => { complete = r })
    return { launch: { file: process.execPath, args: [], env: {}, preparedFiles: [], version: null, sha256: null }, release }
  })
  const server = await startPipe({ pipe, registry, invocations: service, applyAcl: async () => {}, handler: () => null })
  const socket = createConnection(pipe); socket.on('error', () => {})
  try {
    await once(socket, 'connect')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    socket.write(JSON.stringify({ jsonrpc: '2.0', v: 1, id: 'reserve', auth: registry.credentials(shell.id), method: 'invocation.reserve', params: { provider: 'codex', argv: [], cwd: process.cwd() } }) + '\n')
    await ready
    const invocation = registry.activeInvocation(shell.id)!
    await vi.advanceTimersByTimeAsync(29000)
    socket.write(' ')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(invocation.active).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(invocation.active).toBe(false)
    vi.useRealTimers(); complete()
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
  } finally { vi.useRealTimers(); complete?.(); socket.destroy(); await server.close(); service.close() }
})
