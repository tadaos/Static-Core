import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from '../dispatcher'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'
import { inspection, pasted } from './test-screens'
import { codexInspection } from './codex.test-screens'
import { deliveryScreen } from './host'

it.each(['claude', 'codex'] as const)('%s tolerates current chrome above and below the empty composer', provider => {
  const raw = provider === 'claude' ? inspection() : codexInspection()
  if (provider === 'claude') {
    raw.lines[raw.cursor.y - 3] = '✻ Cooked for 5s · done 10:46'
    raw.lines[raw.cursor.y - 2] = '※ recap: arbitrary new chrome'
    raw.lines[raw.rows - 1] = '[Opus 5.5] | project | Used Context: 5% · ⏵⏵ auto mode on'
  } else {
    raw.lines[0] = 'history can mention working, thinking, approve and review hooks'
    raw.lines[raw.cursor.y] = '› Ask Codex to do anything'
    raw.lines[raw.rows - 1] = 'GPT-5.5 · cwd · Context 5% used'
  }
  raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
  const adapter = provider === 'claude' ? createClaudeAdapter() : createCodexAdapter()
  expect(adapter.validation).toBe('submit-validated')
  expect(adapter.ready(deliveryScreen(raw, 0, null)).ready).toBe(true)
})

it.each([['claude', true], ['codex', true], ['claude', false]] as const)('%s (done marker: %s) sends without hooks, keeps unknown as warning, then serializes confirmed requests', async (provider, doneMarker) => {
  const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
  const workspaceId = randomUUID(), nodeId = randomUUID(), origin = registry.create(workspaceId, 'pwsh'), shell = registry.create(workspaceId, 'pwsh')
  const target = registry.reserveInvocation(shell.id, provider, process.cwd())
  target.invocationState = 'running'; registry.invocationStarted(target.id)
  let clock = 100000, seq = 1, content: string | undefined, clears = false
  const writes: string[] = []
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{ nodeId, title: 'target', type: 'terminal', sessionId: shell.id }], {
    preset: () => ({ delivery: 'tui', detector: provider, hooks: false }), deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
    terminal: { now: () => clock, sleep: async ms => { clock += ms }, pasteTimeoutMs: 300, confirmationTimeoutMs: 300,
      inspect: async () => {
        const raw = provider === 'claude' ? content === undefined ? inspection(undefined, { seq }) : pasted(content, { seq }) : codexInspection(content, { seq })
        if (!doneMarker) {
          raw.lines = raw.lines.map(line => /^✻/.test(line.trim()) ? 'unrecognized status' : line)
          raw.styled = raw.lines.map((text, row) => ({ row, runs: [{ text, fg: -1, bg: -1, dim: false, italic: false, inverse: false }] }))
        }
        return raw
      },
      write: (_id, text) => { writes.push(text); seq++; if (text === '\r') { if (clears) content = undefined } else content = text.slice(6, -6) }
    }
  })
  requests.grant(origin.id, target.id, 'ask')
  try {
    const first = requests.send(origin.id, target.id, 'first')
    await dispatcher.pump(target.id)
    expect(requests.get(first.id)).toMatchObject({ delivery_phase: 'unknown', reason: 'confirmation_timeout' })
    expect(dispatcher.queueState({ workspaceId, nodeId }).delivery).toMatchObject({ enabled: true, blockedBy: [] })
    content = undefined; seq++; clears = true
    const second = requests.send(origin.id, target.id, 'second')
    await dispatcher.pump(target.id)
    expect(requests.get(second.id).delivery_phase).toBe('confirmed')
    expect(JSON.parse(requests.get(second.id).confirmation!)).toMatchObject({ source: 'screen' })
    const third = requests.send(origin.id, target.id, 'third')
    await dispatcher.pump(target.id)
    expect(requests.get(third.id).delivery_phase).toBe('queued')
    expect(writes).toHaveLength(4)
    expect(writes.filter(text => text === '\r')).toHaveLength(2)
    requests.reply(target.id, second.id, 'done')
    await dispatcher.pump(target.id)
    expect(requests.get(third.id).delivery_phase).toBe('confirmed')
    expect(writes).toHaveLength(6)
    expect(target.providerConfirmed).not.toBe(true)
  } finally { registry.close(); await dispatcher.close(); db.close() }
})
