import { expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from './session-registry'
import { Invocations, type PrepareInvocation } from './invocations'
import { Requests } from './requests'
import { InvocationReserveResultSchema } from '../../packages/protocol/invocations'

const input = { provider: 'claude', argv: ['--model', 'opus'], cwd: process.cwd() }
const launch = { file: process.execPath, args: ['--version'], env: {}, preparedFiles: [], version: 'test', sha256: null }
it('does not mark an invocation running when the registry rejects started', async () => {
  const f=fixture(), result=await f.reserve(), agent=f.registry.get(result.invocationId)
  const started=vi.spyOn(f.registry,'invocationStarted').mockImplementation(()=>{throw new Error('agent_changed')})
  try {
    await expect(f.owner.rpc(f.shell,'invocation.started',{invocationId:agent.id,pid:12})).rejects.toThrow('agent_changed')
    expect(agent.invocationState).toBe('reserved')
    expect(f.registry.lastAgent(f.shell.id)).toBeUndefined()
    started.mockRestore()
    await f.owner.rpc(f.shell,'invocation.started',{invocationId:agent.id,pid:12})
    expect(agent.invocationState).toBe('running')
  } finally { started.mockRestore(); f.service.close() }
})
it('contains targetExited and release failures, closes every entry and unsubscribes', async () => {
  const f = fixture(), unsubscribe = vi.fn()
  const original = f.registry.onRevoke.bind(f.registry)
  const onRevoke = vi.spyOn(f.registry, 'onRevoke')
  onRevoke.mockImplementation(listener => { const off = original(listener); return () => { unsubscribe(); off() } })
  const release = vi.fn(() => { throw new Error('EPERM private/settings.json') })
  const targetExited = vi.fn(() => { throw new Error('sqlite unavailable') })
  const service = new Invocations(f.registry, { targetExited }, () => ({ launch, release }))
  const owners = [service.connection(), service.connection()]
  const shells = [f.shell, f.registry.create('w', 'pwsh')]
  for (let i = 0; i < 2; i++) await owners[i].rpc(shells[i], 'invocation.reserve', input)
  expect(() => owners[0].close()).not.toThrow()
  expect(() => service.close()).not.toThrow()
  expect(() => owners[1].close()).not.toThrow()
  expect(targetExited).toHaveBeenCalledTimes(2); expect(release).toHaveBeenCalledTimes(2)
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  for (const shell of shells) expect(f.registry.activeInvocation(shell.id)).toBeUndefined()
  f.service.close(); onRevoke.mockRestore()
})
it('preserves the classified prepare error when releasing invalid prepared files throws', async () => {
  const release = vi.fn(() => { throw new Error('EPERM private/settings.json') })
  const f = fixture(() => ({ launch: { ...launch, env: { NODE_OPTIONS: 'bad' } } as never, release }))
  f.targetExited.mockImplementation(() => { throw new Error('sqlite unavailable') })
  await expect(f.reserve()).rejects.toThrow(/^invocation_prepare: could not prepare agent$/)
  expect(release).toHaveBeenCalledTimes(1)
  expect(() => f.service.close()).not.toThrow()
})
function fixture(prepare?: PrepareInvocation) {
  const registry = new SessionRegistry('pipe'), shell = registry.create('w', 'pwsh'), targetExited = vi.fn(), release = vi.fn()
  const service = new Invocations(registry, { targetExited }, prepare ?? (() => ({ launch, release })))
  const owner = service.connection()
  return { registry, shell, targetExited, release, service, owner, reserve: () => owner.rpc(shell, 'invocation.reserve', input).then(v => InvocationReserveResultSchema.parse(v)) }
}
it('reserves atomically across prepare and enforces lifecycle ownership/idempotency', async () => {
  let resolve!: () => void
  const release = vi.fn(), f = fixture(async () => { await new Promise<void>(r => { resolve = r }); return { launch, release } })
  const pending = f.reserve(), invocation = f.registry.activeInvocation(f.shell.id)!, old = f.registry.credentials(invocation.id)
  try {
    await expect(f.service.connection().rpc(f.shell, 'invocation.reserve', input)).rejects.toThrow('invocation_active')
    await expect(f.service.connection().rpc(f.shell, 'invocation.started', { invocationId: invocation.id, pid: 12 })).rejects.toThrow('invocation_owner')
    resolve(); const result = await pending
    expect(result.invocationId).toBe(invocation.id)
    expect(f.registry.invocationEligible(invocation.id)).toBe(false)
    f.registry.bind(invocation.id, randomUUID()) // Hook may precede started.
    expect(f.registry.invocationEligible(invocation.id)).toBe(false)
    for (let i = 0; i < 2; i++) await f.owner.rpc(f.shell, 'invocation.started', { invocationId: invocation.id, pid: 12 })
    expect(f.registry.invocationEligible(invocation.id)).toBe(true)
    await expect(f.owner.rpc(f.shell, 'invocation.started', { invocationId: invocation.id, pid: 13 })).rejects.toThrow('invocation_state')
    for (let i = 0; i < 2; i++) await f.owner.rpc(f.shell, 'invocation.ended', { invocationId: invocation.id, exitCode: 0, signal: null })
    f.owner.close(); expect(release).toHaveBeenCalledTimes(1); expect(f.targetExited).toHaveBeenCalledExactlyOnceWith(invocation.id)
    expect(() => f.registry.authenticate(old)).toThrow('Unauthorized')
    expect(f.registry.activeInvocation(f.shell.id)).toBeUndefined()
  } finally { f.service.close() }
})
it.each(['disconnect', 'shutdown', 'shell exit'] as const)('revokes immediately during prepare on %s, then releases late resources', async reason => {
  let resolve!: () => void
  const release = vi.fn(), f = fixture(async () => { await new Promise<void>(r => { resolve = r }); return { launch, release } })
  const pending = f.reserve(), invocation = f.registry.activeInvocation(f.shell.id)!
  const rejected = expect(pending).rejects.toThrow(/shell_ending|shutting_down/)
  if (reason === 'disconnect') f.owner.close()
  else if (reason === 'shutdown') f.service.close()
  else f.registry.revoke(f.shell.id)
  expect(invocation.active).toBe(false); expect(f.targetExited).toHaveBeenCalledExactlyOnceWith(invocation.id)
  resolve(); await rejected; expect(release).toHaveBeenCalledTimes(1); f.service.close()
})
it('classifies old requests by invocationId and never inherits them into the next agent', async () => {
  const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db), shell = registry.create('w', 'pwsh')
  const service = new Invocations(registry, requests, () => ({ launch, release() {} })), owner = service.connection()
  try {
    const first = InvocationReserveResultSchema.parse(await owner.rpc(shell, 'invocation.reserve', input))
    requests.grant('origin', first.invocationId, 'ask')
    const queued = requests.send('origin', first.invocationId, 'one'), attempted = requests.send('origin', first.invocationId, 'two')
    requests.attempted(attempted.id); owner.close()
    expect(requests.get(queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
    expect(requests.get(attempted.id)).toMatchObject({ outcome: 'unknown', reason: 'target_exited' })
    const next = InvocationReserveResultSchema.parse(await service.connection().rpc(shell, 'invocation.reserve', input))
    expect(next.invocationId).not.toBe(first.invocationId); expect(next.token).not.toBe(first.token)
    expect(requests.pendingTarget(next.invocationId)).toEqual([])
  } finally { service.close(); db.close() }
})
it('rejects invalid payload/unsafe launcher env and refuses shutdown/ended shells', async () => {
  const f = fixture(() => ({ launch: { ...launch, env: { NODE_OPTIONS: '--inspect' } } as never, release: f.release }))
  await expect(f.reserve()).rejects.toThrow('invocation_prepare'); expect(f.release).toHaveBeenCalledTimes(1)
  await expect(f.service.connection().rpc(f.shell, 'invocation.reserve', { ...input, cwd: 'relative' })).rejects.toThrow('invocation_invalid')
  f.registry.revoke(f.shell.id)
  await expect(f.service.connection().rpc(f.shell, 'invocation.reserve', input)).rejects.toThrow('shell_ending')
  f.service.close()
  await expect(f.service.connection().rpc(f.shell, 'invocation.reserve', input)).rejects.toThrow('shutting_down')
})
