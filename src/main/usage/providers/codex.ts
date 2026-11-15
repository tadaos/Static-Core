import { join } from 'node:path'
import { codexPackageDirs } from '../exe'
import type { ReadResult, UsageWindow } from '../types'
import { isObject, isoOrNull, mapped, object, percent, planName, sessionOrWeekly, signInText, type UsageProviderDef } from './common'

// Codex: app-server JSON-RPC, initialize → initialized → account/rateLimits/read. CODEX_SQLITE_HOME points to a
// folder of staticCore's own, so a reading never touches the database the user's sessions use.

const isReply = (id: number) => (message: unknown) => isObject(message) && message.id === id

function errorOf(message: Record<string, unknown>): ReadResult | null {
  if (message.error === undefined) return null
  const text = isObject(message.error) && typeof message.error.message === 'string' ? message.error.message : ''
  return { ok: false, error: signInText.test(text) ? 'not_signed_in' : 'invalid_output' }
}

/** Maps the reply (id 2) of account/rateLimits/read. */
export function mapCodex(message: unknown): ReadResult {
  return mapped(() => {
    const reply = object(message)
    const failed = errorOf(reply)
    if (failed) return failed
    const result = object(reply.result)
    // An absent field does not prove API mode: no limits or no windows is invalid_output, never "no plan limits".
    const limits = object(result.rateLimits)
    const plan = planName(limits.planType)
    const windows: UsageWindow[] = []
    for (const key of ['primary', 'secondary'] as const) {
      const window = limits[key]
      if (window === null || window === undefined) continue
      const value = object(window)
      const minutes = value.windowDurationMins
      const durationSeconds = typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : null
      windows.push({ id: key, kind: sessionOrWeekly(durationSeconds), usedPercent: percent(value.usedPercent), resetsAt: isoOrNull(value.resetsAt), durationSeconds })
    }
    if (!windows.length) return { ok: false, error: 'invalid_output' }
    return { ok: true, reading: { plan, limitsApply: true, windows } }
  })
}

export const codex: UsageProviderDef = {
  id: 'codex',
  name: 'Codex CLI',
  binary: 'codex',
  intervalSeconds: 300,
  timeoutMs: 20_000,
  extraDirs: codexPackageDirs,
  async read({ exe, runner, stateDir }) {
    const outcome = await runner({
      exe: exe.path, args: ['app-server', '--stdio'], timeoutMs: this.timeoutMs,
      env: { CODEX_SQLITE_HOME: join(stateDir, 'codex-sqlite') },
      script: async io => {
        io.send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'staticcore', title: 'staticCore', version: '1' } } })
        const init = await io.next(isReply(1))
        if (isObject(init) && init.error !== undefined) return init
        io.send({ method: 'initialized' })
        io.send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } })
        return io.next(isReply(2))
      },
    })
    return outcome.ok ? mapCodex(outcome.value) : outcome
  },
}
