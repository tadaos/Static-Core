import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { DeliveryHost, deliveryScreen, type HostAttempt } from './host'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'
import { binding, envelope, hook, inspection, pasted } from './test-screens'
import { codexInspection } from './codex.test-screens'
import { Requests } from '../requests'
import type { Inspection } from '../terminals'

type Stage = 'empty' | 'pasted' | 'entered'
function scenario(provider: 'claude' | 'codex', mutate: (screen: Inspection, stage: Stage, sample: number) => void = () => {}) {
  let clock = 100000
  let stage: Stage = 'empty'
  let sample = 0
  let allowed = true
  const bytes: string[] = []
  const confirmations: boolean[] = []
  const host = new DeliveryHost({
    now: () => clock,
    sleep: async ms => {
      clock += ms
    },
    confirmationTimeoutMs: 10000,
    pasteTimeoutMs: 450,
    inspect: async (_id, options) => {
      if (options.styled.length) sample++
      const raw = provider === 'claude' ? stage === 'pasted' ? pasted() : inspection() : codexInspection(stage === 'pasted' ? envelope : undefined)
      if (stage === 'entered') raw.seq = 3
      mutate(raw, stage, sample)
      return raw
    },
    write: (_id, data) => {
      bytes.push(data)
      stage = data === '\r' ? 'entered' : 'pasted'
    }
  })
  const input: HostAttempt = {
    binding,
    requestId: 'adversarial-request',
    envelope,
    signal: new AbortController().signal,
    launch: { promptRevision: 1, promptSeq: 1 },
    hooks: true,
    eligible: () => allowed ? null : 'target_exited',
    prepare: () => {},
    written: () => {},
    confirmed: () => {
      confirmations.push(true)
    },
    unknown: () => {}
  }
  const adapter = provider === 'claude' ? createClaudeAdapter({ submitValidated: true }) : createCodexAdapter({ submitValidated: true })
  return { host, input, adapter, bytes, confirmations, elapsed: () => clock - 100000, advance: (ms: number) => { clock += ms }, revoke: () => { allowed = false } }
}

for (const provider of ['claude', 'codex'] as const) {
  it.each(['dim', 'italic'] as const)(`${provider}: %s placeholder is distinct from the identical human draft`, style => {
    const h = scenario(provider)
    const raw = provider === 'claude' ? inspection() : codexInspection()
    const row = raw.cursor.y
    const prefix = provider === 'claude' ? '❯ ' : '› '
    const text = 'Try "write a test"'
    if (provider === 'claude') raw.lines[29] = ' ▐▛███▛█   Claude Code v99.0.0'
    raw.lines[row] = prefix + text
    raw.styled![row].runs = [
      { text: prefix, fg: -1, bg: -1, dim: false, italic: false, inverse: false },
      { text, fg: -1, bg: -1, dim: style === 'dim', italic: style === 'italic', inverse: false }
    ]
    expect(h.adapter.ready(deliveryScreen(raw, 0, null)).ready).toBe(true)
    raw.styled![row].runs[1].dim = false
    raw.styled![row].runs[1].italic = false
    expect(h.adapter.ready(deliveryScreen(raw, 0, null)).ready).toBe(false)
  })

  it.each(['modal', 'draft', 'exited', 'generation'] as const)(`${provider}: %s before the first write produces exactly zero bytes`, async kind => {
    const h = scenario(provider, (raw, stage, sample) => {
      if (stage !== 'empty' || sample < 2) return
      if (kind === 'modal') raw.lines[0] = 'Enter to select'
      if (kind === 'draft') {
        const draft = provider === 'claude' ? pasted('human draft') : codexInspection('human draft')
        Object.assign(raw, draft)
      }
      if (kind === 'exited') raw.exited = true
      if (kind === 'generation') raw.generation++
    })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.bytes).toEqual([])
  })

  it(`${provider}: identity revoked synchronously after persistence cannot reach the PTY`, async () => {
    const h = scenario(provider)
    h.input.prepare = h.revoke
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.bytes).toEqual([])
  })

  it(`${provider}: a human keystroke after paste leaves unknown with exactly one paste and zero Enter`, async () => {
    const h = scenario(provider, (raw, stage) => {
      if (stage === 'pasted') raw.humanInputRevision++
    })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'unknown', reason: 'human_control' })
    expect(h.bytes).toEqual(['\x1b[200~' + envelope + '\x1b[201~'])
    expect(h.confirmations).toEqual([])
  })

  it(`${provider}: Enter consumed by a popup and an empty composer never prove a new turn`, async () => {
    const h = scenario(provider)
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'unknown', reason: 'confirmation_timeout' })
    expect(h.bytes).toEqual(['\x1b[200~' + envelope + '\x1b[201~', '\r'])
    expect(h.confirmations).toEqual([])
    expect(h.elapsed()).toBeGreaterThanOrEqual(10000)
  })

  it(`${provider}: wrong body and old-generation hooks cannot confirm an active attempt`, async () => {
    const h = scenario(provider)
    const submit = h.adapter.submit
    h.adapter.submit = ctx => {
      expect(h.host.confirm(hook({ prompt: envelope + ' changed' }))).toBe(false)
      expect(h.host.confirm(hook({ generation: binding.generation + 1 }))).toBe(false)
      return submit(ctx)
    }
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
    expect(h.confirmations).toEqual([])
  })

  it(`${provider}: repeated focus reports do not reset an already elapsed typing quiet period`, async () => {
    let focusTime = 100000
    const h = scenario(provider, raw => {
      raw.humanInputRevision = 1
      raw.lastHumanInputAt = ++focusTime
    })
    expect((await h.host.attempt(h.adapter, h.input)).reason).toBe('human_control')
    // ESC[I / ESC[O advance legacy activity only; Terminals leaves typing revision unchanged.
    h.advance(15000)
    expect((await h.host.attempt(h.adapter, h.input)).reason).toBe('confirmation_timeout')
    expect(h.bytes).toEqual(['\x1b[200~' + envelope + '\x1b[201~', '\r'])
  })
}

it.each(['prepare', 'write'] as const)('crash after %s persists unknown/app_restarted across Reabrir and refuses a stale resend target', event => {
  const db = new DatabaseSync(':memory:')
  try {
    const requests = new Requests(db)
    const origin = randomUUID()
    requests.grant(origin, binding.agentId, 'ask')
    const row = requests.delivery.send(origin, binding, 'body', randomUUID())
    requests.delivery.transition(row.id, 'prepare')
    if (event === 'write') requests.delivery.transition(row.id, 'write')
    const recovered = new Requests(db)
    expect(recovered.get(row.id)).toMatchObject({ delivery_phase: 'unknown', reason: 'app_restarted', outcome: 'unknown' })
    const reopened = { ...binding, cardId: randomUUID(), agentId: randomUUID(), generation: 2 }
    requests.grant(origin, reopened.agentId, 'ask')
    expect(recovered.delivery.blockedBy(reopened.workspaceId, reopened.nodeId)).toEqual([row.id])
    const newRequestId = randomUUID()
    expect(() => recovered.delivery.resolve({
      requestId: row.id,
      binding,
      resolutionId: randomUUID(),
      action: 'resend',
      acknowledgeDuplicateRisk: true,
      expectedTarget: binding,
      newRequestId
    }, { actor: origin, workspaceId: binding.workspaceId, source: 'cli', currentTarget: () => reopened })).toThrow('agent_changed')
    expect(recovered.get(row.id).resolution).toBeNull()
    expect(() => recovered.get(newRequestId)).toThrow()
    expect(recovered.delivery.blockedBy(reopened.workspaceId, reopened.nodeId)).toEqual([row.id])
  } finally {
    db.close()
  }
})
