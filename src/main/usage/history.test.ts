import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComponentUsageHistory } from '../../../packages/protocol/components'
import { addSamples, dailyRises, GAP_MS, SAMPLE_RETENTION_MS, sessionSeries, usageHistory, type Calendar, type UsageSample } from './history'
import { SharedUsage } from './shared'
import type { UsageReading } from './types'

// A UTC-3 calendar, independent of the machine's zone: local midnight is 03:00Z.
const OFFSET = -3 * 3600_000
const pad = (n: number) => String(n).padStart(2, '0')
const brt: Calendar = {
  key: ms => { const d = new Date(ms + OFFSET); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` },
  start: key => Date.parse(`${key}T00:00:00.000Z`) - OFFSET,
  next: key => brt.key(brt.start(key) + 36 * 3600_000),
}
const at = (iso: string) => new Date(Date.parse(iso)).toISOString()
const s = (iso: string, usedPercent: number, resetsAt: string | null = '2026-11-19T22:00:00.000Z'): UsageSample => ({ at: at(iso), usedPercent, resetsAt })
const reading = (session: number, weekly: number, sessionReset = '2026-11-15T13:00:00.000Z'): UsageReading => ({ limitsApply: true, windows: [
  { id: 'five_hour', kind: 'session', usedPercent: session, resetsAt: sessionReset, durationSeconds: 18000 },
  { id: 'seven_day', kind: 'weekly', usedPercent: weekly, resetsAt: '2026-11-19T22:00:00.000Z', durationSeconds: 604800 },
  { id: 'model:Fable', kind: 'extra', label: 'Fable', usedPercent: 3, resetsAt: null, durationSeconds: null }] })

describe('samples', () => {
  it('keeps session and weekly windows (not extra), drops what is older than 8 days, and folds repeats', () => {
    let samples = addSamples({}, reading(1, 2), at('2026-11-15T10:00:00Z'))
    expect(Object.keys(samples)).toEqual(['five_hour', 'seven_day'])
    samples = addSamples(samples, reading(1, 2), at('2026-11-15T10:05:00Z'))
    samples = addSamples(samples, reading(1, 2), at('2026-11-15T10:10:00Z'))
    // Three equal readings: the first stays, the repeat's time moves to the newest.
    expect(samples.five_hour.map(x => x.at)).toEqual([at('2026-11-15T10:00:00Z'), at('2026-11-15T10:10:00Z')])
    samples = addSamples(samples, reading(4, 2), at('2026-11-15T10:15:00Z'))
    expect(samples.five_hour.map(x => x.usedPercent)).toEqual([1, 1, 4])
    const later = new Date(Date.parse('2026-11-15T10:15:00Z') + SAMPLE_RETENTION_MS + 60_000).toISOString()
    samples = addSamples(samples, reading(9, 9), later)
    expect(samples.five_hour).toEqual([{ at: later, usedPercent: 9, resetsAt: '2026-11-15T13:00:00.000Z' }])
  })
  it('a steady value polled every 5 min keeps an anchor at least every 15 min: no false gap, both days covered', () => {
    let samples = {} as ReturnType<typeof addSamples>
    const start = Date.parse('2026-11-15T01:00:00Z'), end = Date.parse('2026-11-15T05:00:00Z')
    for (let t = start; t <= end; t += 5 * 60_000) samples = addSamples(samples, reading(7, 7, '2026-11-15T06:00:00.000Z'), new Date(t).toISOString())
    const times = samples.five_hour.map(x => Date.parse(x.at))
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeLessThan(GAP_MS)
    // 49 readings fold to about half (an anchor roughly every 10–15 min).
    expect(samples.five_hour.length).toBeLessThanOrEqual(25)
    expect(sessionSeries(samples.five_hour, end)).not.toContain(null)
    // 01:00Z–05:00Z crosses local midnight (03:00Z): both local days have samples.
    const days = dailyRises(samples.seven_day, end, brt)
    expect(days.slice(-2).map(d => d.rise)).toEqual([0, 0])
  })
  it('two instances writing to the same folder keep every sample (same lock as the state)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-samples-'))
    const stable = new SharedUsage(root), dev = new SharedUsage(root)
    const entry = (when: string) => ({ attemptedAt: when, sampledAt: when, outcome: 'ready' as const, reading: reading(1, 1) })
    await Promise.all([
      stable.write('claude', entry(at('2026-11-15T10:00:00Z')), { reading: reading(1, 1), at: at('2026-11-15T10:00:00Z') }),
      dev.write('codex', entry(at('2026-11-15T10:00:01Z')), { reading: reading(2, 2), at: at('2026-11-15T10:00:01Z') }),
    ])
    await stable.write('claude', entry(at('2026-11-15T10:06:00Z')), { reading: reading(3, 1), at: at('2026-11-15T10:06:00Z') })
    await dev.write('claude', entry(at('2026-11-15T10:06:30Z')))
    expect(stable.samples('claude').five_hour.map(x => x.usedPercent)).toEqual([1, 3])
    expect(dev.samples('codex').seven_day.map(x => x.usedPercent)).toEqual([2])
  })
})

describe('session series', () => {
  it('starts at the last reset (a drop or a new reset time) and breaks the line at a gap', () => {
    const now = Date.parse('2026-11-15T12:00:00Z')
    const list = [
      s('2026-11-15T08:00:00Z', 80, '2026-11-15T09:00:00.000Z'),
      s('2026-11-15T09:05:00Z', 2, '2026-11-15T14:00:00.000Z'),
      s('2026-11-15T09:10:00Z', 5, '2026-11-15T14:00:00.000Z'),
      s('2026-11-15T11:00:00Z', 30, '2026-11-15T14:00:00.000Z'),
      s('2026-11-15T11:15:00Z', 35, '2026-11-15T14:00:00.000Z'),
    ]
    expect(sessionSeries(list, now)).toEqual([
      { at: at('2026-11-15T09:05:00Z'), usedPercent: 2 }, { at: at('2026-11-15T09:10:00Z'), usedPercent: 5 }, null,
      { at: at('2026-11-15T11:00:00Z'), usedPercent: 30 }, { at: at('2026-11-15T11:15:00Z'), usedPercent: 35 }, null])
    // 45 min since the last reading at noon: the line stops there; right after the reading it does not.
    expect(sessionSeries(list, Date.parse('2026-11-15T11:20:00Z')).at(-1)).toEqual({ at: at('2026-11-15T11:15:00Z'), usedPercent: 35 })
    expect(GAP_MS).toBe(20 * 60_000)
    // A reset time that moves by 30 min (rising value) is a new window: the line starts again; seconds of drift are not.
    const moved = [s('2026-11-15T11:00:00Z', 10, '2026-11-15T14:00:00.000Z'), s('2026-11-15T11:05:00Z', 12, '2026-11-15T14:30:00.000Z')]
    expect(sessionSeries(moved, Date.parse('2026-11-15T11:06:00Z'))).toEqual([{ at: at('2026-11-15T11:05:00Z'), usedPercent: 12 }])
    const drift = [s('2026-11-15T11:00:00Z', 10, '2026-11-15T14:00:00.000Z'), s('2026-11-15T11:05:00Z', 12, '2026-11-15T14:00:03.000Z')]
    expect(sessionSeries(drift, Date.parse('2026-11-15T11:06:00Z')).length).toBe(2)
    expect(sessionSeries([], now)).toEqual([])
  })
})

describe('daily rises (weekly window, local days)', () => {
  it('sums the rises per local day; a reset mid-day restarts from zero; a day without samples is absent', () => {
    const now = Date.parse('2026-11-15T20:00:00Z') // 17:00 local on the 15th
    const list = [
      // 13th local: 10 → 14 (+4)
      s('2026-11-13T03:30:00Z', 10), s('2026-11-14T02:30:00Z', 14),
      // 14th local (from 03:00Z): nothing
      // 15th local: 14 → 20 (+6), reset (drop to 1, new reset time): +1, then 1 → 4 (+3) = 10
      s('2026-11-15T03:30:00Z', 20), s('2026-11-15T10:00:00Z', 1, '2026-11-22T22:00:00.000Z'), s('2026-11-15T19:30:00Z', 4, '2026-11-22T22:00:00.000Z'),
    ]
    const days = dailyRises(list, now, brt)
    expect(days.map(d => d.date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'])
    expect(days.map(d => d.rise)).toEqual([null, null, null, null, 4, null, 10])
    // Both days have samples near their ends but holes of hours between them: partial.
    expect(days.at(-3)!.partial).toBe(true)
    expect(days.at(-1)!.partial).toBe(true)
  })
  it('a day observed every few minutes from start to end is complete; 00:30 and 23:30 alone is partial', () => {
    const steady: UsageSample[] = []
    for (let t = Date.parse('2026-11-14T03:10:00Z'); t < Date.parse('2026-11-15T02:55:00Z'); t += 10 * 60_000) steady.push(s(new Date(t).toISOString(), 5))
    const now = Date.parse('2026-11-15T12:00:00Z')
    expect(dailyRises(steady, now, brt).find(d => d.date === '2026-11-14')).toEqual({ date: '2026-11-14', rise: 0, partial: false })
    expect(dailyRises([s('2026-11-14T03:30:00Z', 5), s('2026-11-15T02:30:00Z', 6)], now, brt).find(d => d.date === '2026-11-14')).toEqual({ date: '2026-11-14', rise: 1, partial: true })
  })
  it('the day boundary is the local one, not UTC; a day covered only in part is marked', () => {
    const now = Date.parse('2026-11-16T12:00:00Z')
    // 01:00Z on the 16th is still the 15th in UTC-3.
    const list = [s('2026-11-15T22:00:00Z', 5), s('2026-11-16T01:00:00Z', 8), s('2026-11-16T04:00:00Z', 9), s('2026-11-16T11:30:00Z', 12)]
    const days = dailyRises(list, now, brt)
    expect(days.at(-2)).toEqual({ date: '2026-11-15', rise: 3, partial: true })
    // The 16th: 01:00 and 08:30 local, a hole of 7 h between them.
    expect(days.at(-1)).toEqual({ date: '2026-11-16', rise: 4, partial: true })
  })
})

describe('usageHistory', () => {
  it('names the windows it used and the oldest sample, and fits the protocol schema', () => {
    const now = Date.parse('2026-11-15T12:00:00Z')
    let samples = addSamples({}, reading(1, 2), at('2026-11-15T11:00:00Z'))
    samples = addSamples(samples, reading(6, 3), at('2026-11-15T11:05:00Z'))
    const history = usageHistory(samples, reading(6, 3).windows, now, brt)
    expect(history.since).toBe(at('2026-11-15T11:00:00Z'))
    expect(history.session?.windowId).toBe('five_hour')
    expect(history.days?.items.at(-1)).toMatchObject({ date: '2026-11-15', rise: 1 })
    expect(ComponentUsageHistory.parse(history)).toEqual(history)
    expect(usageHistory({}, [{ id: 'x', kind: 'extra' }], now, brt)).toEqual({ since: null, session: null, days: null })
  })
})
