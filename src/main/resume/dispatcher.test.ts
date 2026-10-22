import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { codexInspection } from '../delivery/codex.test-screens'

it('exposes observational readiness through the existing dispatcher without delivery eligibility', async () => {
  const db = new DatabaseSync(':memory:')
  const registry = new SessionRegistry('pipe')
  const workspaceId = randomUUID()
  const shell = registry.create(workspaceId, 'pwsh')
  const agent = registry.reserveInvocation(shell.id, 'codex', 'C:\\repo')
  registry.invocationStarted(agent.id)
  agent.invocationState = 'running'
  agent.paused = true
  const nodeId = randomUUID()
  const binding = { workspaceId, nodeId, cardId: shell.id, agentId: agent.id, generation: agent.generation }
  const dispatcher = new Dispatcher(registry, new Requests(db), {}, undefined, () => [{ nodeId, title: 'test', type: 'terminal', sessionId: shell.id }], {
    deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
    preset: () => ({ delivery: 'tui', detector: 'codex', hooks: true }),
    terminal: {
      sleep: async () => {},
      inspect: async () => codexInspection(undefined, { bracketedPaste: false, humanInputRevision: 5 }),
      write: () => { throw new Error('no writes permitted') }
    }
  })
  try {
    expect(agent.providerConfirmed).not.toBe(true)
    expect((await dispatcher.observeResumeReady(binding, new AbortController().signal)).ready).toBe(true)
    registry.revoke(agent.id)
    expect((await dispatcher.observeResumeReady(binding, new AbortController().signal)).reason).toBe('generation_changed')
  } finally {
    await dispatcher.close()
    expect((await dispatcher.observeResumeReady(binding, new AbortController().signal)).reason).toBe('shutdown')
    db.close()
  }
})
