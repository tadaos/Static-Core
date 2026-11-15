import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { antigravity, mapAntigravity } from './providers/antigravity'
import { claude, CLAUDE_ARGS, mapClaude } from './providers/claude'
import { codex, mapCodex } from './providers/codex'
import type { LineIO, RunOutcome, RunSpec, Runner } from './run'
import { USAGE_PROVIDERS } from './registry'

const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'usage', name), 'utf8')) as Record<string, unknown>
const exe = { path: 'C:\\bin\\cli.exe', mtimeMs: 1 }

/** A runner whose line script talks to canned replies; records what was sent. */
function scripted(replies: unknown[] | ((sent: unknown[]) => unknown[]), sent: unknown[] = []): { runner: Runner; specs: RunSpec[] } {
  const specs: RunSpec[] = []
  const runner: Runner = async spec => {
    specs.push(spec)
    if (!spec.script) return { ok: false, error: 'exit_failed' }
    const io: LineIO = {
      send: message => { sent.push(message) },
      next: async match => {
        const pool = typeof replies === 'function' ? replies(sent) : replies
        const found = pool.find(match)
        if (found === undefined) throw new Error('no reply')
        return found
      },
    }
    return { ok: true, value: await spec.script(io) }
  }
  return { runner, specs }
}
const document = (stdout: string): Runner => async () => ({ ok: true, stdout })
const failing = (error: Extract<RunOutcome, { ok: false }>['error']): Runner => async () => ({ ok: false, error })

describe('registry', () => {
  it('lists claude, codex and antigravity only (CLIs without a source stay out)', () => {
    expect(USAGE_PROVIDERS.map(p => [p.id, p.binary, p.intervalSeconds, p.defaultEnabled !== false])).toEqual([['claude', 'claude', 300, true], ['codex', 'codex', 300, true], ['antigravity', 'agy', 600, false]])
  })
})

describe('claude get_usage', () => {
  it('maps the real response: plan, 5 h, 7 days and the model-scoped ring', async () => {
    const response = fixture('claude-2.1.322.json')
    ;(response.response as Record<string, unknown>).request_id = 'stcore-usage'
    const sent: unknown[] = []
    const { runner, specs } = scripted([{ type: 'system' }, response], sent)
    expect(await claude.read({ exe, runner, stateDir: 'x' })).toEqual({ ok: true, reading: { plan: 'Max', limitsApply: true, windows: [
      { id: 'five_hour', kind: 'session', usedPercent: 2, resetsAt: '2026-11-15T08:50:00.145Z', durationSeconds: 18000 },
      { id: 'seven_day', kind: 'weekly', usedPercent: 3, resetsAt: '2026-11-19T22:00:00.145Z', durationSeconds: 604800 },
      { id: 'model:Fable', kind: 'extra', label: 'Fable', usedPercent: 5, resetsAt: '2026-11-19T22:00:00.145Z', durationSeconds: null },
    ] } })
    expect(specs[0].args).toEqual(CLAUDE_ARGS)
    expect(CLAUDE_ARGS).toEqual(expect.arrayContaining(['--setting-sources', '', '--strict-mcp-config', '--no-session-persistence']))
    expect(CLAUDE_ARGS).not.toContain('--bare')
    expect(sent).toEqual([{ type: 'control_request', request_id: 'stcore-usage', request: { subtype: 'get_usage', skip_behaviors: true } }])
  })
  it('ignores a control_response for another request id', async () => {
    const other = fixture('claude-2.1.322.json')
    const { runner } = scripted([other])
    await expect(claude.read({ exe, runner, stateDir: 'x' })).rejects.toThrow('no reply')
  })
  it('API mode: rate_limits_available false is "no plan limits", not numbers', () => {
    expect(mapClaude({ type: 'control_response', response: { subtype: 'success', response: { subscription_type: null, rate_limits_available: false } } }))
      .toEqual({ ok: true, reading: { plan: undefined, limitsApply: false, windows: [] } })
  })
  it('not signed in and malformed answers are error codes, never numbers', () => {
    expect(mapClaude({ response: { subtype: 'error', error: 'Not logged in · Please run /login' } })).toEqual({ ok: false, error: 'not_signed_in' })
    expect(mapClaude({ response: { subtype: 'error', error: 'boom' } })).toEqual({ ok: false, error: 'invalid_output' })
    const bad = (rate_limits: unknown) => mapClaude({ response: { subtype: 'success', response: { rate_limits_available: true, rate_limits } } })
    expect(bad({ five_hour: { utilization: 'x' } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(bad({ five_hour: { utilization: -1 } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(bad({ five_hour: { utilization: 1, resets_at: 'nope' } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(bad({})).toEqual({ ok: false, error: 'invalid_output' })
    expect(bad({ model_scoped: 'x', five_hour: { utilization: 1 } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapClaude(null)).toEqual({ ok: false, error: 'invalid_output' })
  })
  it('passes a runner failure through', async () => {
    expect(await claude.read({ exe, runner: failing('timeout'), stateDir: 'x' })).toEqual({ ok: false, error: 'timeout' })
  })
})

describe('codex account/rateLimits/read', () => {
  it('runs initialize → initialized → read with its own CODEX_SQLITE_HOME and maps the real reply', async () => {
    const sent: unknown[] = []
    const { runner, specs } = scripted([{ id: 1, result: {} }, fixture('codex-0.167.1.json')], sent)
    expect(await codex.read({ exe, runner, stateDir: 'C:\\state\\codex' })).toEqual({ ok: true, reading: { plan: 'Plus', limitsApply: true, windows: [
      { id: 'primary', kind: 'session', usedPercent: 1, resetsAt: new Date(1794730622000).toISOString(), durationSeconds: 18000 },
      { id: 'secondary', kind: 'weekly', usedPercent: 3, resetsAt: new Date(1795027120000).toISOString(), durationSeconds: 604800 },
    ] } })
    expect(specs[0].args).toEqual(['app-server', '--stdio'])
    expect(specs[0].env).toEqual({ CODEX_SQLITE_HOME: join('C:\\state\\codex', 'codex-sqlite') })
    expect(sent.map(m => (m as { method: string }).method)).toEqual(['initialize', 'initialized', 'account/rateLimits/read'])
  })
  it('the reply never carries the account id out', () => {
    const result = mapCodex({ id: 2, result: { ...fixture('codex-0.167.1.json').result as object, accountId: 'secret-account' } })
    expect(JSON.stringify(result)).not.toContain('secret-account')
  })
  it('an auth error is not_signed_in; other errors, bad shapes and absent limits are invalid_output', async () => {
    expect(mapCodex({ id: 2, error: { message: 'not logged in: run codex login' } })).toEqual({ ok: false, error: 'not_signed_in' })
    expect(mapCodex({ id: 2, error: { message: 'weird' } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapCodex({ id: 2, result: { rateLimits: { primary: { usedPercent: null } } } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapCodex({ id: 2, result: { rateLimits: null } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapCodex({ id: 2, result: {} })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapCodex({ id: 2, result: { rateLimits: { planType: 'plus', primary: null, secondary: null } } })).toEqual({ ok: false, error: 'invalid_output' })
    const { runner } = scripted([{ id: 1, error: { message: 'unauthorized' } }])
    expect(await codex.read({ exe, runner, stateDir: 'x' })).toEqual({ ok: false, error: 'not_signed_in' })
  })
})

describe('antigravity /usage', () => {
  it('maps groups and buckets (remaining fraction → used percent); later groups are extra rings', async () => {
    expect(await antigravity.read({ exe, runner: document(JSON.stringify(fixture('antigravity-1.5.5.json'))), stateDir: 'x' })).toEqual({ ok: true, reading: { limitsApply: true, windows: [
      { id: 'Gemini Models:gemini-weekly', kind: 'weekly', usedPercent: 12, resetsAt: '2026-11-22T03:57:29.000Z', durationSeconds: 604800 },
      { id: 'Claude and GPT models:3p-weekly', kind: 'extra', label: 'Claude and GPT models', usedPercent: 0, resetsAt: '2026-11-22T03:57:29.000Z', durationSeconds: 604800 },
    ] } })
  })
  it('refuses the answer of a run that treated /usage as a prompt, invalid JSON and bad fractions', async () => {
    expect(mapAntigravity(fixture('antigravity-1.5.5-prompt.json'))).toEqual({ ok: false, error: 'invalid_output' })
    expect(await antigravity.read({ exe, runner: document('{not json'), stateDir: 'x' })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapAntigravity({ status: 'SUCCESS', command: { data: { groups: [{ name: 'g', buckets: [{ remaining_fraction: 2 }] }] } } })).toEqual({ ok: false, error: 'invalid_output' })
    expect(mapAntigravity({ status: 'FAILED' })).toEqual({ ok: false, error: 'invalid_output' })
  })
})
