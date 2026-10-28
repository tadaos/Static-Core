import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { DeliveryHost, type HostAttempt } from './host'
import { createClaudeAdapter } from './claude'
import type { DeliveryAdapter } from './adapter'
import type { Inspection } from '../terminals'
import { Requests } from '../requests'
import { binding, envelope, hook, inspection, pasted } from './test-screens'

function harness(options: { confirm?: boolean; collapsed?: boolean; change?: (raw: Inspection, stage: string, clock: number) => Inspection } = {}) {
  let clock = 100000
  let stage = 'empty'
  let permission: string | null = null
  const log: string[] = []
  const controller = new AbortController()
  const host = new DeliveryHost({
    now: () => clock,
    sleep: async ms => {
      clock += ms
      if (stage === 'entered' && options.confirm) host.confirm(hook())
    },
    pasteTimeoutMs: 450,
    confirmationTimeoutMs: 450,
    async inspect() {
      const raw = stage === 'empty' ? inspection() : pasted(options.collapsed ? '[Pasted text #2 +1 lines]' : envelope)
      return options.change?.(raw, stage, clock) ?? raw
    },
    write(_id, text) {
      log.push(text === '\r' ? 'enter' : 'paste')
      stage = text === '\r' ? 'entered' : 'pasted'
    }
  })
  const input: HostAttempt = {
    binding,
    requestId: 'test-request',
    envelope,
    signal: controller.signal,
    launch: { promptRevision: 1, promptSeq: 1 },
    hooks: true,
    shellPromptGuard: true, // This harness models an agent launched in a pwsh card.
    eligible: () => permission,
    prepare: () => { log.push('prepare') },
    written: () => { log.push('written') },
    confirmed: () => { log.push('confirmed') },
    unknown: reason => { log.push('unknown:' + reason) }
  }
  return {
    host, input, log, controller,
    adapter: createClaudeAdapter(),
    revoke: () => { permission = 'permission_revoked' },
    advance: (ms: number) => { clock += ms }
  }
}

describe('shared delivery host', () => {
  it('accepts exact proof after Enter even if permission or pause changed', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      h.revoke()
      h.controller.abort()
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      expect(h.host.confirm(hook())).toBe(true)
    } }
    expect(await h.host.attempt(adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('returns persisted confirmation when an eligibility change ends observation', async () => {
    const h = harness()
    let persisted = false
    h.input.isConfirmed = () => persisted
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      persisted = true
      h.revoke()
    } }
    expect(await h.host.attempt(adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('records before bracketed paste, waits two samples and confirms an exact hook without a human turn', async () => {
    const h = harness({ confirm: true })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'confirmed' })
    expect(h.log).toEqual(['prepare', 'written', 'paste', 'enter', 'confirmed'])
  })
  it('never interprets focus activity as typing', async () => {
    const h = harness({ confirm: true, change: raw => ({ ...raw, lastHumanInputAt: 100100 }) })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('confirmed')
  })
  for (const [label, change] of [
    ['modal', (raw: Inspection) => { raw.lines[0] = '❯ 1. Yes'; return raw }],
    ['styles absent', (raw: Inspection) => ({ ...raw, styled: undefined })],
    ['exited', (raw: Inspection) => ({ ...raw, exited: true })],
    ['new shell prompt', (raw: Inspection) => ({ ...raw, promptRevision: 2 })],
    ['bracketed paste disabled', (raw: Inspection) => ({ ...raw, bracketedPaste: false })],
    ['generation changed', (raw: Inspection) => ({ ...raw, generation: 2 })],
    ['recent typing', (raw: Inspection) => ({ ...raw, humanInputRevision: 1 })]
  ] as const) {
    it(`writes nothing when ${label}`, async () => {
      const h = harness({ change })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
      expect(h.log).toEqual([])
    })
  }
  it('writes nothing while the target still writes output, though two samples look idle (D41)', async () => {
    const h = harness({ confirm: true, change: (raw, _stage, clock) => ({ ...raw, lastOutputAt: clock - 400 }) })
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'not_ready', reason: 'output_active' })
    expect(h.log).toEqual([])
    const quiet = harness({ confirm: true, change: (raw, _stage, clock) => ({ ...raw, lastOutputAt: clock - 1200 }) })
    expect((await quiet.host.attempt(quiet.adapter, quiet.input)).state).toBe('confirmed')
  })
  it('revalidates a modal or human input appearing between stable samples', async () => {
    for (const typing of [false, true]) {
      const h = harness({ change: (raw, _stage, clock) => {
        if (clock > 100000) {
          if (typing) raw.humanInputRevision++
          else raw.lines[0] = '❯ 1. Yes'
        }
        return raw
      } })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
      expect(h.log).toEqual([])
    }
  })
  it('rejects unsafe envelopes and a failed persistence operation before writes', async () => {
    const h = harness()
    expect((await h.host.attempt(h.adapter, { ...h.input, envelope: 'x\x1b[201~' })).state).toBe('failed')
    h.input.prepare = () => { throw new Error('db_unavailable') }
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('rechecks permissions after synchronous persistence and does not send', async () => {
    const h = harness()
    h.input.prepare = h.revoke
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('distinguishes failed write-intent persistence from an actual PTY failure', async () => {
    const h = harness()
    h.input.written = () => { throw new Error('private database path') }
    expect(await h.host.attempt(h.adapter, h.input)).toEqual({ state: 'unknown', reason: 'persist_failed_before_write' })
    expect(h.log).toEqual(['prepare', 'unknown:persist_failed_before_write'])
  })
  it('does not send Enter for a truncated paste, modal, human key or prompt after paste', async () => {
    for (const kind of ['truncated', 'modal', 'typing', 'prompt']) {
      const h = harness({ change: (raw, stage) => {
        if (stage !== 'empty') {
          if (kind === 'truncated') return pasted('partial')
          if (kind === 'modal') raw.lines[0] = '❯ 1. Yes'
          if (kind === 'typing') raw.humanInputRevision++
          if (kind === 'prompt') raw.promptRevision++
        }
        return raw
      } })
      expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
      expect(h.log.filter(line => line === 'paste')).toHaveLength(1)
      expect(h.log).not.toContain('enter')
    }
  })
  it('submits a proved collapsed paste and waits for confirmation', async () => {
    const collapsed = harness({ collapsed: true })
    expect(await collapsed.host.attempt(collapsed.adapter, collapsed.input)).toEqual({ state: 'unknown', reason: 'confirmation_timeout' })
    expect(collapsed.log).toContain('enter')
    const exact = harness({ collapsed: true, confirm: true })
    expect((await exact.host.attempt(exact.adapter, exact.input)).state).toBe('confirmed')
  })
  it('serializes by card, even for different execution ids', async () => {
    const h = harness()
    const first = h.host.attempt(h.adapter, h.input)
    expect(await h.host.attempt(h.adapter, { ...h.input, binding: { ...binding, agentId: binding.nodeId } })).toEqual({ state: 'not_ready', reason: 'card_busy' })
    await first
  })
  it('disallows writes from asynchronous adapters using stale observations', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async paste(context) {
      await Promise.resolve()
      context.writePaste(context.envelope)
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('not_ready')
    expect(h.log).toEqual([])
  })
  it('rechecks the screen again after proof and before Enter', async () => {
    let inspectedPastes = 0
    const h = harness({ change: (raw, stage) => {
      if (stage === 'pasted' && ++inspectedPastes > 2) raw.lines[0] = '❯ 1. Yes'
      return raw
    } })
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
    expect(h.log).not.toContain('enter')
  })
  it('ignores nonexact/old-generation hooks and handles a failed confirmation persistence', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      expect(h.host.confirm(hook({ generation: 2 }))).toBe(false)
      expect(h.host.confirm(hook({ prompt: envelope + ' extra' }))).toBe(false)
      ctx.writeEnter()
      h.input.confirmed = () => { throw new Error('sqlite unavailable') }
      expect(h.host.confirm(hook())).toBe(false)
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('unknown')
  })
  it('never changes a confirmed attempt back to unknown when the adapter later throws', async () => {
    const h = harness()
    const adapter: DeliveryAdapter = { ...h.adapter, async submit(ctx) {
      ctx.writeEnter()
      h.host.confirm(hook())
      throw new Error('late adapter error')
    } }
    expect((await h.host.attempt(adapter, h.input)).state).toBe('confirmed')
    expect(h.log.some(line => line.startsWith('unknown:'))).toBe(false)
  })
  it('does not repeat Enter when a manual submit hook arrives synchronously during paste', async () => {
    const h = harness()
    h.input.written = () => { h.host.confirm(hook()) }
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('confirmed')
    expect(h.log).not.toContain('enter')
  })
  it('keeps unknown persistent and requires the caller to refuse a retry', async () => {
    const db = new DatabaseSync(':memory:')
    const requests = new Requests(db)
    const origin = binding.workspaceId
    const row = requests.delivery.send(origin, binding, 'body', 'test-request')
    const h = harness()
    h.input.prepare = () => { requests.delivery.transition(row.id, 'prepare') }
    h.input.written = () => { requests.delivery.transition(row.id, 'write') }
    h.input.unknown = reason => { requests.delivery.transition(row.id, 'ambiguous', reason) }
    h.input.eligible = () => requests.delivery.blockedBy(binding.workspaceId, binding.nodeId).length ? 'delivery_unknown' : null
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('unknown')
    expect(requests.get(row.id).delivery_phase).toBe('unknown')
    expect((await h.host.attempt(h.adapter, h.input)).state).toBe('not_ready')
    expect(h.log.filter(line => line === 'paste')).toHaveLength(1)
    db.close()
  })
})
