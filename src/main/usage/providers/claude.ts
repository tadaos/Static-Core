import type { ReadResult, UsageWindow } from '../types'
import { isObject, isoOrNull, mapped, object, percent, planName, signInText, type UsageProviderDef } from './common'

// Claude Code: get_usage over stream-json; no model call. --bare does not read the OAuth login, so it is not used;
// --setting-sources "" and --strict-mcp-config keep the user's hooks, plugins and MCP servers out of the run.

export const CLAUDE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands']
const REQUEST_ID = 'stcore-usage'

/** Maps a control_response message of get_usage. */
export function mapClaude(message: unknown): ReadResult {
  return mapped(() => {
    const outer = object(object(message).response)
    if (outer.subtype !== 'success') {
      const text = typeof outer.error === 'string' ? outer.error : ''
      return { ok: false, error: signInText.test(text) ? 'not_signed_in' : 'invalid_output' }
    }
    const body = object(outer.response)
    const plan = planName(body.subscription_type)
    if (body.rate_limits_available === false) return { ok: true, reading: { plan, limitsApply: false, windows: [] } }
    if (body.rate_limits_available !== true) return { ok: false, error: 'invalid_output' }
    const limits = object(body.rate_limits)
    const windows: UsageWindow[] = []
    const fixed = [['five_hour', 'session', 18000], ['seven_day', 'weekly', 604800]] as const
    for (const [key, kind, durationSeconds] of fixed) {
      const window = limits[key]
      if (window === null || window === undefined) continue
      const value = object(window)
      windows.push({ id: key, kind, usedPercent: percent(value.utilization), resetsAt: isoOrNull(value.resets_at), durationSeconds })
    }
    const scoped = limits.model_scoped ?? []
    if (!Array.isArray(scoped)) return { ok: false, error: 'invalid_output' }
    for (const entry of scoped) {
      const value = object(entry)
      if (typeof value.display_name !== 'string' || !value.display_name.trim()) return { ok: false, error: 'invalid_output' }
      const label = value.display_name.trim().slice(0, 40)
      windows.push({ id: `model:${label}`, kind: 'extra', label, usedPercent: percent(value.utilization), resetsAt: isoOrNull(value.resets_at), durationSeconds: null })
    }
    if (!windows.length) return { ok: false, error: 'invalid_output' }
    return { ok: true, reading: { plan, limitsApply: true, windows } }
  })
}

export const claude: UsageProviderDef = {
  id: 'claude',
  name: 'Claude Code',
  binary: 'claude',
  intervalSeconds: 300,
  timeoutMs: 20_000,
  async read({ exe, runner }) {
    const outcome = await runner({
      exe: exe.path, args: CLAUDE_ARGS, timeoutMs: this.timeoutMs,
      script: async io => {
        io.send({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'get_usage', skip_behaviors: true } })
        return io.next(message => isObject(message) && message.type === 'control_response' && isObject(message.response) && message.response.request_id === REQUEST_ID)
      },
    })
    return outcome.ok ? mapClaude(outcome.value) : outcome
  },
}
