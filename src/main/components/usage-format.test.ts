import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ComponentManifest } from '../../../packages/protocol/components'

// The factory component's pure rules (components/usage/format.js, a classic script that sets globalThis.UsageFormat).
type Format = {
  level(p: number): string; remaining(p: number): number; near(p: unknown): boolean; ringLabel(w: unknown): string
  reset(at: string | null, now: number): string; ago(at: string | null, now: number): string
  notice(p: unknown): { tone: string; text: string } | null; latest(ps: unknown[]): string | null
  sparkPaths(points: unknown[]): string[]; bars(items: unknown[]): { absent: boolean; partial: boolean; height: number }[]
  collecting(history: unknown): string; dayLabel(day: unknown): string
}
const root = join(__dirname, '..', '..', '..', 'components', 'usage')
let F: Format
beforeAll(async () => {
  new Function(readFileSync(join(root, 'format.js'), 'utf8'))()
  F = (globalThis as unknown as { UsageFormat: Format }).UsageFormat
})
const provider = (over: Record<string, unknown> = {}) => ({ id: 'claude', name: 'Claude Code', state: 'ready', limitsApply: true, windows: [], sampledAt: '2026-11-15T10:00:00.000Z', ...over })
const now = Date.parse('2026-11-15T10:00:00.000Z')

describe('components/usage', () => {
  it('the manifest is valid and asks only for usage', () => {
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.requests).toEqual({ usage: true })
  })
  it('the page loads no external font or script, has no postMessage of its own, and never uses innerHTML', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8'), js = readFileSync(join(root, 'usage.js'), 'utf8') + readFileSync(join(root, 'format.js'), 'utf8')
    expect(html).not.toMatch(/https?:\/\//)
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|postMessage|kaspersky/i)
    expect(readFileSync(join(root, 'style.css'), 'utf8')).not.toMatch(/@import|https?:\/\//)
  })
  it('thresholds 60/85 and "perto do limite" only where plan limits apply', () => {
    expect([F.level(59), F.level(60), F.level(84), F.level(85)]).toEqual(['', 'mid', 'mid', 'hi'])
    const hot = [{ id: 'w', kind: 'session', usedPercent: 90, resetsAt: null, durationSeconds: null }]
    expect(F.near(provider({ windows: hot }))).toBe(true)
    expect(F.near(provider({ windows: hot, limitsApply: false }))).toBe(false)
  })
  it('the ring shows what is left, never below zero', () => {
    expect([0, 20, 99.6, 100, 130].map(F.remaining)).toEqual([100, 80, 0, 0, 0])
  })
  it('ring labels come from the kind, an extra one from the source', () => {
    expect([F.ringLabel({ kind: 'session' }), F.ringLabel({ kind: 'weekly' }), F.ringLabel({ kind: 'extra', label: 'Fable' })]).toEqual(['sessão', 'semana', 'Fable'])
  })
  it('reset countdown under a day, weekday and time beyond; "atualizado há" from sampledAt', () => {
    expect(F.reset(new Date(now + 2 * 3600e3 + 5 * 60e3).toISOString(), now)).toBe('reseta em 2h 05m')
    expect(F.reset(new Date(now + 249e3).toISOString(), now)).toBe('reseta em 4m 09s')
    expect(F.reset(new Date(now + 3 * 86400e3).toISOString(), now)).toMatch(/^reseta (dom|seg|ter|qua|qui|sex|sáb) \d\d:\d\d$/)
    expect(F.reset(null, now)).toBe('')
    expect([F.ago('2026-11-15T10:00:00.000Z', now), F.ago('2026-11-15T09:59:15.000Z', now), F.ago(null, now)]).toEqual(['atualizado agora', 'atualizado há 45s', ''])
    expect(F.latest([provider({ sampledAt: null }), provider({ sampledAt: '2026-11-15T09:00:00.000Z' }), provider()])).toBe('2026-11-15T10:00:00.000Z')
  })
  it('U5 sparkline: one path per run of points, a gap splits it, x by time', () => {
    const p = (at: string, usedPercent: number) => ({ at, usedPercent })
    const paths = F.sparkPaths([p('2026-11-15T10:00:00.000Z', 0), p('2026-11-15T10:30:00.000Z', 50), null, p('2026-11-15T11:00:00.000Z', 100)])
    expect(paths).toEqual(['M0.0,27.0L50.0,14.0', 'M100.0,1.0h0.01'])
    expect(F.sparkPaths([])).toEqual([])
  })
  it('U5 bars: relative to the busiest observed day; absent and partial marked; never a zero bar for no sample', () => {
    const items = [{ date: '2026-11-14', rise: null, partial: false }, { date: '2026-11-15', rise: 2, partial: true }, { date: '2026-11-16', rise: 8, partial: false }]
    expect(F.bars(items).map(b => [b.absent, b.partial, b.height])).toEqual([[true, false, 100], [false, true, 25], [false, false, 100]])
    expect(F.dayLabel(items[0])).toBe('14/11: sem amostra')
    expect(F.dayLabel(items[1])).toBe('15/11: +2% (parcial)')
  })
  it('U5 first day: "coletando desde HH:MM" while every day before today is absent', () => {
    const days = (before: number | null) => ({ windowId: 'w', items: [{ date: '2026-11-14', rise: before, partial: false }, { date: '2026-11-15', rise: 1, partial: true }] })
    expect(F.collecting({ since: '2026-11-15T10:05:00.000Z', session: null, days: days(null) })).toMatch(/^coletando desde \d\d:\d\d$/)
    expect(F.collecting({ since: '2026-11-14T10:05:00.000Z', session: null, days: days(3) })).toBe('')
    expect(F.collecting({ since: null, session: null, days: null })).toBe('')
  })
  it('one notice per state: not signed in, API, stale with time, error, unavailable, reading; ready has none', () => {
    expect(F.notice(provider({ state: 'not_signed_in' }))?.text).toMatch(/^Não logado/)
    expect(F.notice(provider({ limitsApply: false }))?.text).toBe('API, sem limite de plano.')
    expect(F.notice(provider({ state: 'stale', error: 'timeout' }))?.text).toMatch(/^Desatualizado: última leitura às \d\d:\d\d \(a CLI não respondeu a tempo\)\.$/)
    expect(F.notice(provider({ state: 'error', error: 'invalid_output' }))?.text).toBe('Erro de leitura: resposta fora do formato esperado.')
    expect(F.notice(provider({ state: 'unavailable' }))?.text).toMatch(/^Indisponível/)
    expect(F.notice(provider({ state: 'reading' }))?.text).toBe('Lendo…')
    expect(F.notice(provider())).toBeNull()
  })
})
