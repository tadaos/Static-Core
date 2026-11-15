import type { UsageReading } from './types'

// U5: what staticCore itself observed (plano-uso-das-ias decision 7): samples of each successful reading, and the two
// series the component draws from them. No source gives history; a day without a sample is absent, never zero.

export const SAMPLE_RETENTION_MS = 8 * 86400_000
/**
 * A run of equal readings keeps a point at least this often (under GAP_MS, so a steady value never looks like a gap,
 * and a day keeps its coverage); between those anchors only the newest repeat's time moves. The file stays small.
 */
export const SAMPLE_REPEAT_MS = 15 * 60_000
/** Two reset times closer than this are the same window (a source may move it by seconds between readings). */
export const RESET_TOLERANCE_MS = 2 * 60_000
/** Two consecutive samples further apart than this break the session line. */
export const GAP_MS = 20 * 60_000
/** A day whose first/last sample is this far from the day's start/end (or now), or with a hole this long, is partial. */
export const PARTIAL_MS = 60 * 60_000
export const SESSION_POINTS = 120

export interface UsageSample { at: string; usedPercent: number; resetsAt: string | null }
/** By window id (session and weekly windows only). */
export type ProviderSamples = Record<string, UsageSample[]>
export interface UsageDay { date: string; rise: number | null; partial: boolean }
export interface UsageHistory {
  since: string | null
  session: { windowId: string; points: ({ at: string; usedPercent: number } | null)[] } | null
  days: { windowId: string; items: UsageDay[] } | null
}

/** Local calendar helpers, injectable for tests. */
export interface Calendar { key(ms: number): string; start(key: string): number; next(key: string): string }
const pad = (n: number) => String(n).padStart(2, '0')
export const localCalendar: Calendar = {
  key: ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` },
  start: key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime() },
  next: key => { const [y, m, d] = key.split('-').map(Number); return localCalendar.key(new Date(y, m - 1, d + 1, 12).getTime()) },
}

const sameReset = (a: string | null, b: string | null) => {
  if (a === b) return true
  if (!a || !b) return false
  return Math.abs(Date.parse(a) - Date.parse(b)) < RESET_TOLERANCE_MS
}

/** Adds one reading's session/weekly windows to a provider's samples, dropping what is older than the retention. */
export function addSamples(samples: ProviderSamples, reading: UsageReading, at: string): ProviderSamples {
  const now = Date.parse(at), next: ProviderSamples = {}
  for (const [id, list] of Object.entries(samples)) {
    const kept = list.filter(sample => now - Date.parse(sample.at) <= SAMPLE_RETENTION_MS)
    if (kept.length) next[id] = kept
  }
  for (const window of reading.windows) {
    if (window.kind === 'extra') continue
    const list = next[window.id] ?? []
    const last = list.at(-1)
    if (last && Date.parse(last.at) >= now) continue
    const anchor = list.at(-2)
    const same = (a: UsageSample | undefined) => !!a && a.usedPercent === window.usedPercent && sameReset(a.resetsAt, window.resetsAt)
    // The newest of a run moves only while the anchor before it is under SAMPLE_REPEAT_MS old; then a new point stays.
    if (same(last) && same(anchor) && now - Date.parse(anchor!.at) < SAMPLE_REPEAT_MS) list[list.length - 1] = { at, usedPercent: window.usedPercent, resetsAt: window.resetsAt }
    else list.push({ at, usedPercent: window.usedPercent, resetsAt: window.resetsAt })
    next[window.id] = list
  }
  return next
}

function sorted(list: UsageSample[] | undefined) {
  return (list ?? []).filter(s => Number.isFinite(Date.parse(s.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** The current short window's line: its samples since the last reset, a gap (null) where readings are missing. */
export function sessionSeries(list: UsageSample[] | undefined, now: number) {
  const all = sorted(list)
  if (!all.length) return []
  let start = all.length - 1
  while (start > 0 && sameReset(all[start - 1].resetsAt, all[start].resetsAt) && all[start - 1].usedPercent <= all[start].usedPercent) start--
  const points: ({ at: string; usedPercent: number } | null)[] = []
  let previous: number | null = null
  for (const sample of all.slice(start)) {
    const at = Date.parse(sample.at)
    if (previous !== null && at - previous > GAP_MS) points.push(null)
    points.push({ at: sample.at, usedPercent: sample.usedPercent })
    previous = at
  }
  if (previous !== null && now - previous > GAP_MS) points.push(null)
  return points.slice(-SESSION_POINTS)
}

/**
 * The last 7 local days of the weekly window: per day, the sum of the rises between consecutive samples (attributed to
 * the later sample's day); a drop or a new reset time is a reset, and the rise restarts from zero (the new value is
 * what was used since). A day without a sample is absent (rise null); one covered only in part is marked.
 */
export function dailyRises(list: UsageSample[] | undefined, now: number, calendar: Calendar = localCalendar): UsageDay[] {
  const all = sorted(list)
  const today = calendar.key(now)
  // Today and the six local days before it (noon of the day before each start, so a DST day never skips or repeats).
  const keys = [today]
  while (keys.length < 7) keys.unshift(calendar.key(calendar.start(keys[0]) - 12 * 3600_000))
  const rise = new Map<string, number>(), seen = new Map<string, { first: number; last: number; hole: boolean }>()
  for (let index = 0; index < all.length; index++) {
    const sample = all[index], at = Date.parse(sample.at), day = calendar.key(at)
    const span = seen.get(day)
    // A hole: more than PARTIAL_MS between two samples of the same day.
    seen.set(day, span ? { first: span.first, last: at, hole: span.hole || at - span.last > PARTIAL_MS } : { first: at, last: at, hole: false })
    if (index === 0) { rise.set(day, rise.get(day) ?? 0); continue }
    const before = all[index - 1]
    const reset = sample.usedPercent < before.usedPercent || !sameReset(before.resetsAt, sample.resetsAt)
    const delta = reset ? sample.usedPercent : sample.usedPercent - before.usedPercent
    rise.set(day, (rise.get(day) ?? 0) + Math.max(0, delta))
  }
  return keys.map(date => {
    const span = seen.get(date)
    if (!span) return { date, rise: null, partial: false }
    const start = calendar.start(date), end = date === today ? now : calendar.start(calendar.next(date))
    const partial = span.hole || span.first - start > PARTIAL_MS || end - span.last > PARTIAL_MS
    return { date, rise: Math.round((rise.get(date) ?? 0) * 10) / 10, partial }
  })
}

/** The history a provider shows, from its samples and the windows of its current reading. */
export function usageHistory(samples: ProviderSamples, windows: { id: string; kind: string }[], now: number, calendar: Calendar = localCalendar): UsageHistory {
  const session = windows.find(w => w.kind === 'session'), weekly = windows.find(w => w.kind === 'weekly')
  const times = Object.values(samples).flat().map(s => Date.parse(s.at)).filter(Number.isFinite)
  return {
    since: times.length ? new Date(Math.min(...times)).toISOString() : null,
    session: session ? { windowId: session.id, points: sessionSeries(samples[session.id], now) } : null,
    days: weekly ? { windowId: weekly.id, items: dailyRises(samples[weekly.id], now, calendar) } : null,
  }
}
