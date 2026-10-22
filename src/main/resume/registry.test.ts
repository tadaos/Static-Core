import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { SessionRegistry } from '../session-registry'
import { Invocations } from '../invocations'

it('publishes an early root confirmation only after started and retains it after exit', async () => {
  const registry = new SessionRegistry('pipe')
  const shell = registry.create('workspace', 'pwsh')
  const notifications: unknown[] = []
  registry.onAssociation((cardId, association) => notifications.push({ cardId, association }))
  const service = new Invocations(registry, { targetExited() {} }, () => ({ launch: { file: process.execPath, args: [], env: {}, preparedFiles: [], version: null, sha256: null }, release() {} }))
  const connection = service.connection()
  await connection.rpc(shell, 'invocation.reserve', { provider: 'claude', argv: [], cwd: 'C:\\repo' })
  const agent = registry.activeInvocation(shell.id)!
  const providerId = randomUUID()
  registry.bind(agent.id, providerId)
  expect(registry.associationForCard(shell.id)).toEqual({ state: 'unchanged' })
  await connection.rpc(shell, 'invocation.started', { invocationId: agent.id, pid: 123 })
  const confirmed = { state: 'confirmed', agent: { provider: 'claude', providerId, cwd: 'C:\\repo' } }
  expect(registry.associationForCard(shell.id)).toEqual(confirmed)
  expect(notifications).toEqual([{ cardId: shell.id, association: confirmed }])
  connection.close()
  expect(registry.associationForCard(shell.id)).toEqual(confirmed)
  registry.revoke(shell.id)
  expect(registry.associationForCard(shell.id)).toEqual(confirmed)
  registry.invalidateAssociation(shell.id)
  expect(registry.associationForCard(shell.id)).toEqual({ state: 'invalidated', reason: 'revoked' })
  service.close()
})
it('does not fabricate cwd, accept an invocation as a card, or revive an old provider', () => {
  const registry = new SessionRegistry('pipe')
  const legacy = registry.create('workspace', 'claude')
  registry.bind(legacy.id, randomUUID())
  expect(registry.associationForCard(legacy.id)).toEqual({ state: 'unchanged' })
  const shell = registry.create('workspace', 'pwsh')
  const first = registry.reserveInvocation(shell.id, 'claude', 'C:\\repo')
  registry.invocationStarted(first.id)
  first.invocationState = 'running'
  registry.bind(first.id, randomUUID())
  expect(registry.associationForCard(shell.id).state).toBe('confirmed')
  registry.revoke(first.id)
  const second = registry.reserveInvocation(shell.id, 'codex', 'C:\\repo')
  expect(registry.associationForCard(shell.id).state).toBe('confirmed')
  registry.invocationStarted(second.id)
  expect(registry.associationForCard(shell.id)).toEqual({ state: 'invalidated', reason: 'provider_changed' })
  expect(() => registry.bind(first.id, randomUUID())).toThrow()
  expect(() => registry.associationForCard(second.id)).toThrow('Session is not a card')
  expect(() => registry.associationForCard('absent')).toThrow('Unknown session')
})
it('preserves a confirmed conversation when another provider fails preparation', async () => {
  const registry = new SessionRegistry('pipe')
  const shell = registry.create('workspace', 'pwsh')
  const first = registry.reserveInvocation(shell.id, 'claude', 'C:\\repo')
  registry.invocationStarted(first.id)
  first.invocationState = 'running'
  registry.bind(first.id, randomUUID())
  registry.revoke(first.id)
  const prior = registry.associationForCard(shell.id)
  const events: unknown[] = []
  const unsubscribe = registry.onAssociation((cardId, association) => events.push({ cardId, association }))
  const service = new Invocations(registry, { targetExited() {} }, () => { throw new Error('prepare failed') })
  await expect(service.connection().rpc(shell, 'invocation.reserve', { provider: 'codex', argv: [], cwd: 'C:\\repo' })).rejects.toThrow('invocation_prepare')
  expect(registry.associationForCard(shell.id)).toEqual(prior)
  expect(events).toEqual([])
  registry.invalidateAssociation(shell.id)
  registry.invalidateAssociation(shell.id)
  expect(events).toEqual([{ cardId: shell.id, association: { state: 'invalidated', reason: 'revoked' } }])
  unsubscribe()
  service.close()
})
it.each(['connection', 'shell', 'shutdown'] as const)('does not invalidate conversation when preparation is cancelled by %s', async kind => {
  const registry = new SessionRegistry('pipe')
  const shell = registry.create('workspace', 'pwsh')
  const first = registry.reserveInvocation(shell.id, 'claude', 'C:\\repo')
  registry.invocationStarted(first.id)
  first.invocationState = 'running'
  registry.bind(first.id, randomUUID())
  registry.revoke(first.id)
  const previous = registry.associationForCard(shell.id)
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const service = new Invocations(registry, { targetExited() {} }, async () => {
    await gate
    return { launch: { file: process.execPath, args: [], env: {}, preparedFiles: [], version: null, sha256: null }, release() {} }
  })
  const connection = service.connection()
  const pending = connection.rpc(shell, 'invocation.reserve', { provider: 'codex', argv: [], cwd: 'C:\\repo' })
  if (kind === 'connection') connection.close()
  if (kind === 'shell') registry.revoke(shell.id)
  if (kind === 'shutdown') service.close()
  resume()
  await expect(pending).rejects.toThrow(kind === 'shutdown' ? 'shutting_down' : 'shell_ending')
  expect(registry.associationForCard(shell.id)).toEqual(previous)
  service.close()
})
it('binds raw discovery to a running generation and its effective launch cwd', () => {
  const registry = new SessionRegistry('pipe')
  const shell = registry.create('workspace', 'pwsh')
  const lifecycle = registry.startupLifecycle(() => {}, () => ({ promptRevision: 1, promptSeq: 1 }))
  const reservation = lifecycle.reserve({ workspaceId: shell.workspaceId, nodeId: randomUUID(), sessionId: shell.id, preset: 'opencode' }, { generation: shell.generation, promptRevision: 1, humanInputRevision: 0, seq: 1 })
  const agent = registry.get(reservation.binding.agentId)
  registry.setExecutionCwd(agent.id, agent.generation, 'C:\\repo')
  const scope = { ...reservation.binding, operationId: randomUUID(), provider: 'opencode', cwd: 'C:\\repo' }
  const result = { kind: 'confirmed' as const, providerId: 'fixture-session', evidenceKey: 'validated-operation-evidence' }
  expect(registry.confirmDiscovered(scope, result)).toBe(false)
  lifecycle.submitted(reservation, { seq: 2 })
  expect(registry.confirmDiscovered({ ...scope, generation: 2 }, result)).toBe(false)
  expect(registry.confirmDiscovered({ ...scope, nodeId: randomUUID() }, result)).toBe(false)
  expect(registry.confirmDiscovered({ ...scope, cwd: 'C:\\elsewhere' }, result)).toBe(false)
  expect(registry.confirmDiscovered(scope, result)).toBe(true)
  expect(registry.associationForCard(shell.id)).toEqual({ state: 'confirmed', agent: { provider: 'opencode', providerId: result.providerId, cwd: scope.cwd } })
  registry.shellPrompt({ sessionId: shell.id, generation: shell.generation, seq: 3, promptRevision: 2 })
  expect(registry.confirmDiscovered(scope, result)).toBe(false)
  expect(registry.associationForCard(shell.id).state).toBe('confirmed')
})
