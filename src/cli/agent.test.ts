import { expect, it, vi } from 'vitest'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { SessionRegistry } from '../main/session-registry'
import { Invocations, type PrepareInvocation } from '../main/invocations'
import { startPipe, instancePipe } from '../main/pipe'
import { InvocationClient } from './invocation-client'
import { InvocationReserveResultSchema } from '../../packages/protocol/invocations'
import { runAgent, invocationEnvironment } from './agent'
import { rpcCall } from './client'

const input = { provider: 'codex', argv: [], cwd: process.cwd() }
it('removes Node module and TLS injection settings case-insensitively', () => {
  const env = invocationEnvironment({ NODE_PATH: 'bad', node_extra_ca_certs: 'bad', NODE_TLS_REJECT_UNAUTHORIZED: '0', PATH: 'keep' }, { pipe: 'pipe', sessionId: 'id', generation: 1, token: 'token' }, {})
  expect(env).toEqual({ PATH: 'keep', STCORE_PIPE: 'pipe', STCORE_SESSION: 'id', STCORE_GENERATION: '1', STCORE_TOKEN: 'token' })
})
it('preserves a normal child exit code if the lifecycle fails before ended is acknowledged', async () => {
  const f = await fixture(), original = InvocationClient.prototype.rpc
  const rpc = vi.spyOn(InvocationClient.prototype, 'rpc').mockImplementation(function (this: InvocationClient, method, params, timeout) {
    if (method === 'invocation.ended') { this.close(); return Promise.reject(new Error('transport lost')) }
    return original.call(this, method, params, timeout)
  })
  try { expect(await runAgent(['codex'], f.credentials)).toBe(7) }
  finally { rpc.mockRestore(); await f.close() }
})
async function fixture(prepare?: PrepareInvocation) {
  const pipe = instancePipe('invocations'), registry = new SessionRegistry(pipe), shell = registry.create('w', 'pwsh'), release = vi.fn(), targetExited = vi.fn()
  const service = new Invocations(registry, { targetExited }, prepare ?? (() => ({ launch: { file: process.execPath, args: ['-e', 'process.exit(7)'], env: {}, preparedFiles: [], version: 'fake', sha256: null }, release })))
  const server = await startPipe({ pipe, registry, invocations: service, applyAcl: async () => {}, handler: () => { throw new Error('unknown') } })
  return { registry, shell, release, targetExited, service, server, credentials: registry.credentials(shell.id), close: async () => { await server.close(); service.close() } }
}
it('keeps lifecycle idle beyond the normal timeout, enforces owner, and cleans pipe shutdown', async () => {
  const f = await fixture(), client = await InvocationClient.connect(f.credentials)
  try {
    const reserved = InvocationReserveResultSchema.parse(await client.rpc('invocation.reserve', input))
    await new Promise(r => setTimeout(r, 4300))
    expect(client.closed).toBe(false)
    await expect(rpcCall(f.credentials, 'invocation.started', { invocationId: reserved.invocationId, pid: 42 })).rejects.toThrow()
    await client.rpc('invocation.started', { invocationId: reserved.invocationId, pid: 42 })
    await f.server.close()
    expect(f.registry.get(reserved.invocationId).active).toBe(false)
    expect(f.release).toHaveBeenCalledTimes(1)
    expect(f.targetExited).toHaveBeenCalledExactlyOnceWith(reserved.invocationId)
  } finally { client.close(); f.service.close() }
}, 10000)
it('rejects foreign methods on a lifecycle channel and revokes its identity', async () => {
  const f = await fixture(), client = await InvocationClient.connect(f.credentials)
  try {
    const result = InvocationReserveResultSchema.parse(await client.rpc('invocation.reserve', input))
    await expect(client.rpc('list', {})).rejects.toThrow('lifecycle method')
    expect(f.registry.get(result.invocationId).active).toBe(false)
  } finally { client.close(); await f.close() }
})
it('disconnect during preparation releases the slot immediately and late prepared files once', async () => {
  let resolve!: () => void, entered!: () => void
  const ready = new Promise<void>(r => { entered = r }), release = vi.fn()
  const f = await fixture(async () => { entered(); await new Promise<void>(r => { resolve = r }); return { launch: { file: process.execPath, args: [], env: {}, preparedFiles: [], version: null, sha256: null }, release } })
  const client = await InvocationClient.connect(f.credentials)
  try {
    const pending = expect(client.rpc('invocation.reserve', input)).rejects.toThrow()
    await ready; const invocation = f.registry.activeInvocation(f.shell.id)!
    client.close(); await pending
    // Closing the server waits for the peer close event as well.
    await f.server.close()
    expect(invocation.active).toBe(false); resolve()
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
  } finally { resolve?.(); f.service.close() }
})
it('spawns a fake provider with exact prepared argv, child-only credentials, inherited stdio and exit status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stcore-agent-')), path = join(dir, 'result.json'), source = { ...process.env, STCORE_TOKEN: 'parent-secret', STCORE_AGENT: 'parent-wrapper', NODE_OPTIONS: '--inspect', CODEX_HOME: dir }
  let received: unknown
  const f = await fixture(({ input }) => {
    received = input
    return { launch: { file: process.execPath, args: ['-e', `require('fs').writeFileSync(process.argv[1],JSON.stringify({argv:process.argv.slice(2),env:process.env}));process.exit(7)`, path, 'literal $(value); & |', '🙂'], env: { DISABLE_AUTOUPDATER: '1' }, preparedFiles: [], version: 'fake', sha256: null }, release: () => {} }
  })
  const spy = vi.fn(spawn)
  try {
    expect(await runAgent(['codex', '--model', 'literal;argument'], f.credentials, { env: source, spawn: spy as unknown as typeof spawn })).toBe(7)
    expect(received).toEqual({ provider: 'codex', argv: ['--model', 'literal;argument'], cwd: process.cwd() })
    const result = JSON.parse(readFileSync(path, 'utf8'))
    expect(result.argv).toEqual(['literal $(value); & |', '🙂'])
    expect(result.env.STCORE_SESSION).not.toBe(f.shell.id)
    expect(result.env.STCORE_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(result.env).toMatchObject({ STCORE_PIPE: f.credentials.pipe, STCORE_GENERATION: '1', DISABLE_AUTOUPDATER: '1', CODEX_HOME: dir })
    expect(result.env.STCORE_AGENT).toBeUndefined(); expect(result.env.NODE_OPTIONS).toBeUndefined()
    expect(source.STCORE_TOKEN).toBe('parent-secret')
    expect(spy.mock.calls[0][2]).toMatchObject({ shell: false, stdio: 'inherit' })
    expect(f.targetExited).toHaveBeenCalledTimes(1)
  } finally { await f.close(); rmSync(dir, { recursive: true }) }
})
it('keeps channel alive for Ctrl+C with live child, then ends it normally', async () => {
  const f = await fixture(() => ({ launch: { file: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], env: {}, preparedFiles: [], version: 'fake', sha256: null }, release: () => {} }))
  const signals = new EventEmitter(), spawned = new EventEmitter()
  let child!: ReturnType<typeof spawn>
  const spawner: typeof spawn = ((...args: Parameters<typeof spawn>) => { child = spawn(...args); child.once('spawn', () => spawned.emit('ready')); return child }) as typeof spawn
  try {
    const ready = once(spawned, 'ready'), result = runAgent(['codex'], f.credentials, { signals: signals as never, spawn: spawner })
    await ready; signals.emit('SIGINT')
    expect(f.registry.activeInvocation(f.shell.id)?.active).toBe(true)
    child.kill(); await result
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
    expect(signals.listenerCount('SIGINT')).toBe(0)
  } finally { child?.kill(); await f.close() }
})
it('kills only its spawned fake child when the lifecycle disconnects, without relaunch', async () => {
  const f = await fixture(() => ({ launch: { file: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], env: {}, preparedFiles: [], version: 'fake', sha256: null }, release: () => {} }))
  const spawner = vi.fn(spawn)
  const result = expect(runAgent(['claude'], f.credentials, { spawn: spawner as unknown as typeof spawn })).rejects.toThrow(/connection|Lifecycle/)
  try {
    await vi.waitFor(() => expect(f.registry.activeInvocation(f.shell.id)?.invocationState).toBe('running'))
    await f.server.close(); await result
    expect(spawner).toHaveBeenCalledTimes(1); expect(f.targetExited).toHaveBeenCalledTimes(1)
  } finally { f.service.close() }
})
it('reports failed spawn with ended and never starts an unmanaged fallback', async () => {
  const f = await fixture(() => ({ launch: { file: join(process.cwd(), 'no-such-agent.exe'), args: [], env: {}, preparedFiles: [], version: null, sha256: null }, release: () => {} }))
  try {
    await expect(runAgent(['codex'], f.credentials)).rejects.toThrow('Could not start')
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined(); expect(f.targetExited).toHaveBeenCalledTimes(1)
  } finally { await f.close() }
})
