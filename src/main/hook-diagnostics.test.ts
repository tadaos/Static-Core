import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { SessionRegistry } from './session-registry'
import { Dispatcher } from './dispatcher'
import { Requests } from './requests'
import { Invocations } from './invocations'
import { instancePipe, startPipe } from './pipe'
import { rpcCall } from '../cli/client'
import { HookDiagnostics } from '../../packages/protocol/hook-diagnostics'
import { codexInspection } from './delivery/codex.test-screens'

it('tracks configured hook files versus argv without exposing command arguments or credentials', async () => {
  for (const source of ['file', 'argv', 'none'] as const) {
    const registry = new SessionRegistry('pipe'), shell = registry.create('w', 'pwsh')
    const files = source === 'file' ? ['C:/runtime/settings.json'] : []
    const service = new Invocations(registry, { targetExited() {} }, () => ({
      launch: { file: process.execPath, args: source === 'argv' ? ['-c', 'hooks.SessionStart=[SECRET COMMAND]'] : [], env: {}, preparedFiles: files, version: null, sha256: null }, release() {}
    }))
    try {
      await service.connection().rpc(shell, 'invocation.reserve', { provider: 'codex', argv: [], cwd: process.cwd() })
      const agent = registry.activeInvocation(shell.id)!
      const diagnostics = registry.hookDiagnostics(agent.id)
      expect(diagnostics.configuration).toEqual({ source, files })
      expect(HookDiagnostics.safeParse(diagnostics).success).toBe(true)
      expect(JSON.stringify(diagnostics)).not.toContain('SECRET')
      expect(JSON.stringify(diagnostics)).not.toContain(agent.token)
      expect(HookDiagnostics.safeParse({ ...diagnostics, token: agent.token }).success).toBe(false)
    } finally { service.close() }
  }
})

it('records authenticated pipe contact, rejected SessionStart codes, acceptance and isolated untrusted auth failures', async () => {
  const pipe = instancePipe('hookdiag'), registry = new SessionRegistry(pipe), db = new DatabaseSync(':memory:')
  const shell = registry.create('w', 'pwsh'), agent = registry.reserveInvocation(shell.id, 'codex', process.cwd())
  agent.invocationState = 'running'
  const otherShell = registry.create('w', 'pwsh'), other = registry.reserveInvocation(otherShell.id, 'codex', process.cwd())
  const dispatcher = new Dispatcher(registry, new Requests(db), {}, undefined, undefined, {
    terminal: { inspect: async () => { throw new Error('must not inspect') }, write() {} },
    deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }), preset: () => ({ hooks: true, delivery: 'tui', detector: 'codex' })
  })
  const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: (session, method, input) => dispatcher.rpc(session, method, input) })
  const credentials = registry.credentials(agent.id)
  const hook = (payload: unknown) => rpcCall(credentials, 'hook.event', { event: 'SessionStart', payload })
  try {
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('hook_never_connected')
    await expect(rpcCall({ ...credentials, token: '0'.repeat(64) }, 'hook.event', {})).rejects.toThrow('Unauthorized')
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('hook_auth_failed')
    expect(registry.hookDiagnostics(agent.id)).toMatchObject({ lastAuthFailureCode: 'auth', lastPipeAt: null })
    expect(registry.hookDiagnostics(other.id).authFailures).toBe(0)
    expect(agent.providerConfirmed).not.toBe(true)
    await expect(hook({ hook_event_name: 'Stop', session_id: randomUUID() })).rejects.toThrow('Hook event mismatch')
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('hook_rejected')
    expect(registry.hookDiagnostics(agent.id)).toMatchObject({ sessionStart: 'rejected', rejection: 'event_mismatch', lastPipeAt: expect.any(Number), lastHookAt: expect.any(Number) })
    await expect(hook({ session_id: 'not-a-uuid' })).rejects.toThrow()
    expect(registry.hookDiagnostics(agent.id).rejection).toBe('invalid_payload')
    await hook({ session_id: randomUUID(), source: 'resume' })
    expect(registry.hookDiagnostics(agent.id)).toMatchObject({ sessionStart: 'accepted', rejection: null })
    expect(agent.providerConfirmed).toBe(true)
    await expect(hook({ hook_event_name: 'Stop', session_id: randomUUID() })).rejects.toThrow('Hook event mismatch')
    expect(registry.hookDiagnostics(agent.id)).toMatchObject({ sessionStart: 'accepted', rejection: 'event_mismatch' })
    expect(agent.providerConfirmed).toBe(true)
    expect(JSON.stringify(dispatcher.deliveryStatus(agent.id))).not.toContain(agent.token)
  } finally { await server.close(); await dispatcher.close(); db.close() }
})

it.each(['invocation', 'legacy'] as const)('keeps a hookless fake %s queued and accepts its explicit SessionStart over the pipe', async kind => {
  const pipe = instancePipe('smokefake'), registry = new SessionRegistry(pipe), db = new DatabaseSync(':memory:')
  const workspaceId = randomUUID(), nodeId = randomUUID(), origin = registry.create(workspaceId, 'pwsh')
  const card = registry.create(workspaceId, kind === 'legacy' ? 'codex' : 'pwsh')
  const agent = kind === 'legacy' ? card : registry.reserveInvocation(card.id, 'codex', process.cwd())
  if (agent.shellId) { agent.invocationState = 'running'; registry.invocationStarted(agent.id) }
  let inspections = 0, writes = 0
  const dispatcher = new Dispatcher(registry, new Requests(db), {}, undefined,
    () => [{ nodeId, title: 'Legado', type: 'terminal', sessionId: card.id }], {
      deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
      preset: () => ({ hooks: true, delivery: 'tui', detector: 'codex' }),
      terminal: {
        inspect: async () => { inspections++; return codexInspection(undefined, { bracketedPaste: false }) },
        write: () => { writes++ }
      }
    })
  const server = await startPipe({ pipe, registry, applyAcl: async () => {}, handler: (session, method, input) => dispatcher.rpc(session, method, input) })
  const queue = () => dispatcher.queueState({ workspaceId, nodeId })
  try {
    dispatcher.requests.grant(origin.id, agent.id, 'ask')
    await rpcCall(registry.credentials(origin.id), 'send', { target: 'Legado', body: 'SMOKE_SEND', requestId: randomUUID() })
    await dispatcher.pump(agent.id)
    expect(queue()).toMatchObject({ agent: { state: 'starting' }, requests: [{ deliveryState: 'queued', outcome: 'pending' }],
      delivery: { enabled: false, reason: 'hook_never_connected', hooks: { sessionStart: 'never', lastHookAt: null } } })
    expect(inspections).toBe(0)
    expect(agent.providerConfirmed).not.toBe(true)
    await rpcCall(registry.credentials(agent.id), 'hook.event', { event: 'SessionStart', payload: { hook_event_name: 'SessionStart', session_id: randomUUID(), source: 'resume' } })
    await dispatcher.close()
    expect(agent.providerConfirmed).toBe(true)
    expect(queue().agent?.state).toBe('active')
    expect(queue().delivery.hooks).toMatchObject({ sessionStart: 'accepted', lastPipeAt: expect.any(Number), lastHookAt: expect.any(Number) })
    expect(queue().requests[0]).toMatchObject({ deliveryState: 'queued', outcome: 'pending' })
    expect(writes).toBe(0)
  } finally { await server.close(); await dispatcher.close(); db.close() }
})
