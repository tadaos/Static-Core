import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { codexInspection } from '../delivery/codex.test-screens'

it('requires a running invocation; absent or rejected hooks remain diagnostics', async () => {
  const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
  const workspaceId = randomUUID(), nodeId = randomUUID(), shell = registry.create(workspaceId, 'pwsh')
  const agent = registry.reserveInvocation(shell.id, 'codex', process.cwd())
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId, title: 'Codex', type: 'terminal', sessionId: shell.id }], {
    terminal: { inspect: async () => codexInspection(), write() {} },
    deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }), preset: () => ({ delivery: 'tui', detector: 'codex', hooks: true })
  })
  try {
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('awaiting_invocation_start')
    agent.invocationState = 'running'; registry.invocationStarted(agent.id)
    expect(() => dispatcher.hook(agent, { event: 'SessionStart', payload: { session_id: 'invalid' } })).toThrow()
    expect(dispatcher.deliveryStatus(agent.id)).toMatchObject({ enabled: true, reason: null, hooks: { rejection: 'invalid_payload' } })
    expect(dispatcher.queueState({ workspaceId, nodeId }).agent?.state).toBe('active')
  } finally { registry.close(); await dispatcher.close(); db.close() }
})
