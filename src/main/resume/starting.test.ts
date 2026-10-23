import { expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { codexInspection } from '../delivery/codex.test-screens'

it('distinguishes missing started/SessionStart from a footer rejection without bypassing either identity gate', async () => {
  const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
  const workspaceId = randomUUID(), nodeId = randomUUID()
  const origin = registry.create(workspaceId, 'claude'), shell = registry.create(workspaceId, 'pwsh')
  const agent = registry.reserveInvocation(shell.id, 'codex', process.cwd())
  const raw = codexInspection()
  raw.lines[raw.lines.length - 1] = 'a different real-world footer'
  raw.styled![raw.lines.length - 1].runs[0].text = raw.lines[raw.lines.length - 1]
  const inspect = vi.fn(async () => raw), write = vi.fn()
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId, title: 'Codex', type: 'terminal', sessionId: shell.id }], {
    terminal: { inspect, write }, deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
    preset: () => ({ delivery: 'tui', detector: 'codex', hooks: true })
  })
  try {
    requests.grant(origin.id, agent.id, 'ask')
    await dispatcher.rpc(origin, 'send', { target: 'Codex', body: 'hello', requestId: randomUUID() })
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('awaiting_invocation_start')
    registry.invocationStarted(agent.id)
    agent.invocationState = 'running'
    expect(() => dispatcher.hook(agent, { event: 'SessionStart', payload: { session_id: 'invalid' } })).toThrow()
    await dispatcher.pump(agent.id)
    expect(dispatcher.deliveryStatus(agent.id).reason).toBe('hook_rejected')
    expect(dispatcher.deliveryStatus(agent.id).hooks?.rejection).toBe('invalid_payload')
    expect(dispatcher.queueState({ workspaceId, nodeId }).agent?.state).toBe('starting')
    const list = await dispatcher.rpc(origin, 'list', {}) as { id: string; agent?: { state: string } }[]
    expect(list.find(card => card.id === shell.id)?.agent?.state).toBe('starting')
    expect(inspect).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    dispatcher.hook(agent, { event: 'SessionStart', payload: { session_id: randomUUID() } })
    await vi.waitFor(() => expect(agent.deliveryReason).toBe('unknown_footer'))
    expect(dispatcher.queueState({ workspaceId, nodeId }).agent?.state).toBe('active')
    expect(dispatcher.deliveryStatus(agent.id).enabled).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect(requests.pendingTarget(agent.id)[0].delivery_phase).toBe('queued')
  } finally { await dispatcher.close(); db.close() }
})
