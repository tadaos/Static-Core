import type { ReadResult, UsageWindow } from '../types'
import { isoOrNull, mapped, object, percent, sessionOrWeekly, type UsageProviderDef } from './common'

// Antigravity: `agy -p /usage --output-format json`. A run that answered as a prompt (no /command/data/groups)
// is refused as invalid_output, never mapped.

const WINDOW_SECONDS: Record<string, number> = { hourly: 3600, daily: 86400, weekly: 604800, monthly: 2592000 }

function windowSeconds(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const name = value.toLowerCase()
  if (WINDOW_SECONDS[name]) return WINDOW_SECONDS[name]
  const hours = /^(\d+)\s*h/.exec(name)
  return hours ? Number(hours[1]) * 3600 : null
}

export function mapAntigravity(document: unknown): ReadResult {
  return mapped(() => {
    const root = object(document)
    if (root.status !== 'SUCCESS') return { ok: false, error: 'invalid_output' }
    const groups = object(object(root.command).data).groups
    if (!Array.isArray(groups) || !groups.length) return { ok: false, error: 'invalid_output' }
    const windows: UsageWindow[] = []
    for (const [index, entry] of groups.entries()) {
      const group = object(entry)
      if (typeof group.name !== 'string' || !group.name.trim() || !Array.isArray(group.buckets)) return { ok: false, error: 'invalid_output' }
      const name = group.name.trim().slice(0, 40)
      for (const item of group.buckets) {
        const bucket = object(item)
        const remaining = bucket.remaining_fraction
        if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) return { ok: false, error: 'invalid_output' }
        const durationSeconds = windowSeconds(bucket.window)
        const id = `${name}:${typeof bucket.id === 'string' ? bucket.id : windows.length}`
        const base = { id, usedPercent: percent((1 - remaining) * 100), resetsAt: isoOrNull(bucket.reset_time), durationSeconds }
        windows.push(index === 0 ? { ...base, kind: sessionOrWeekly(durationSeconds) } : { ...base, kind: 'extra', label: name })
      }
    }
    if (!windows.length) return { ok: false, error: 'invalid_output' }
    return { ok: true, reading: { limitsApply: true, windows } }
  })
}

export const antigravity: UsageProviderDef = {
  id: 'antigravity',
  name: 'Antigravity',
  binary: 'agy',
  intervalSeconds: 600,
  timeoutMs: 90_000,
  // Run by hand on 2026-11-15 this answered /usage as a prompt and called the model (~9k tokens); refusing the
  // answer afterwards does not undo the cost. Off until a real acceptance proves the reading free.
  defaultEnabled: false,
  async read({ exe, runner }) {
    const outcome = await runner({ exe: exe.path, args: ['-p', '/usage', '--output-format', 'json'], timeoutMs: this.timeoutMs })
    if (!outcome.ok) return outcome
    let document: unknown
    try { document = JSON.parse(outcome.stdout ?? '') } catch { return { ok: false, error: 'invalid_output' } }
    return mapAntigravity(document)
  },
}
