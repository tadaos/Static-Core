import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { UsagePreferences } from './preferences'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UsageProviderDef } from './providers/common'
import type { RunSpec, Runner } from './run'
import { COOLDOWN_MS, DETECT_MS, MAX_BACKOFF_MS, UsageService } from './service'
import { SharedUsage } from './shared'
import type { ReadResult } from './types'

// The same lock semantics as the named pipes (one holder per name and folder, across objects), in memory, so the
// fake clock can run hours without waiting for real pipe I/O. The pipes themselves are tested in shared.test.ts.
const held = new Set<string>()
class MemoryShared extends SharedUsage {
  override lock(name: string) {
    const address = this.lockAddress(name)
    if (held.has(address)) return Promise.resolve(null)
    held.add(address)
    let done = false
    return Promise.resolve(() => { if (!done) { done = true; held.delete(address) } })
  }
}

const ok = (used: number): ReadResult => ({ ok: true, reading: { plan: 'Max', limitsApply: true, windows: [{ id: 'five_hour', kind: 'session', usedPercent: used, resetsAt: null, durationSeconds: 18000 }] } })

function harness(options: { results?: Record<string, ReadResult[]>; ids?: string[]; detected?: string[]; root?: string; instance?: string; pid?: number; clock?: { now: number }; hold?: boolean } = {}) {
  const clock = options.clock ?? { now: Date.parse('2026-11-15T10:00:00Z') }
  const timers: Array<{ fn: () => void; at: number; id: number }> = []
  let nextId = 0
  const reads: string[] = []
  const versionRuns: string[] = []
  let active = 0, peak = 0
  const gates: Array<() => void> = []
  const providers: UsageProviderDef[] = (options.ids ?? ['claude']).map(id => ({
    id, name: id.toUpperCase(), binary: id, intervalSeconds: 300, timeoutMs: 1000,
    async read() {
      reads.push(id)
      active++; peak = Math.max(peak, active)
      if (options.hold) await new Promise<void>(resolve => gates.push(resolve))
      active--
      const queue = options.results?.[id]
      return queue && queue.length > 1 ? queue.shift()! : queue?.[0] ?? ok(10)
    },
  }))
  const runner: Runner = async (spec: RunSpec) => { versionRuns.push(spec.exe); return { ok: true, stdout: 'x 1.2.3' } }
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'stcore-usage-svc-'))
  const detected = new Set(options.detected ?? options.ids ?? ['claude'])
  const shared = new MemoryShared(root)
  const service = new UsageService({
    providers, runner, shared, now: () => clock.now, random: () => 0.5,
    resolve: def => detected.has(def.id) ? { path: `C:\\bin\\${def.id}.exe`, mtimeMs: 1 } : null,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ fn, at: clock.now + ms, id }); return id },
    clearTimer: handle => { const index = timers.findIndex(t => t.id === handle); if (index >= 0) timers.splice(index, 1) },
  })
  // The locks are real named pipes: let their I/O callbacks run, not only microtasks.
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
  const advance = async (ms: number) => {
    const target = clock.now + ms
    for (;;) {
      await flush()
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > target) break
      timers.shift()
      clock.now = Math.max(clock.now, next.at)
      next.fn()
    }
    clock.now = target
    await flush()
    // A write that met the state lock busy retries after 20 ms of real time.
    await new Promise(resolve => setTimeout(resolve, 50))
    await flush()
  }
  return { service, reads, versionRuns, clock, timers, advance, flush, root, gates, peak: () => peak, detected }
}

describe('UsageService', () => {
  it('reads nothing without an interested viewer, and only detected providers are listed', async () => {
    const h = harness({ ids: ['claude', 'codex'], detected: ['claude'] })
    await h.advance(10 * 60_000)
    expect(h.reads).toEqual([])
    const release = h.service.retain()
    await h.advance(0)
    expect(h.reads).toEqual(['claude'])
    expect(h.service.get().providers.map(p => [p.id, p.state, p.version, p.plan, p.sampledAt])).toEqual([['claude', 'ready', '1.2.3', 'Max', '2026-11-15T10:10:00.000Z']])
    release()
    expect(h.timers).toEqual([])
    await h.advance(60 * 60_000)
    expect(h.reads).toEqual(['claude'])
  })
  it('repeats on the interval with jitter, and --version runs once for the same mtime', async () => {
    const h = harness()
    h.service.retain()
    await h.advance(0)
    await h.advance(299_000)
    expect(h.reads.length).toBe(1)
    await h.advance(2000)
    expect(h.reads.length).toBe(2)
    expect(h.versionRuns.length).toBe(1)
  })
  it('manual refresh respects the 60 s cooldown', async () => {
    const h = harness()
    h.service.retain()
    await h.advance(0)
    await h.service.refresh()
    expect(h.reads.length).toBe(1)
    await h.advance(COOLDOWN_MS)
    await h.service.refresh()
    expect(h.reads.length).toBe(2)
  })
  it('a failure keeps the last value as stale with its time and backs off up to 30 min', async () => {
    const h = harness({ results: { claude: [ok(40), { ok: false, error: 'timeout' }, { ok: false, error: 'timeout' }] } })
    h.service.retain()
    await h.advance(0)
    await h.advance(300_000)
    const view = h.service.get().providers[0]
    expect([view.state, view.error, view.windows[0].usedPercent, view.sampledAt]).toEqual(['stale', 'timeout', 40, '2026-11-15T10:00:00.000Z'])
    const counts: number[] = []
    for (let i = 0; i < 8; i++) { await h.advance(MAX_BACKOFF_MS); counts.push(h.reads.length) }
    expect(counts.at(-1)! - counts.at(-2)!).toBe(1)
  })
  it('an error without any previous value is error; a sign-in failure does not repeat by itself', async () => {
    const h = harness({ results: { claude: [{ ok: false, error: 'not_signed_in' }] } })
    h.service.retain()
    await h.advance(0)
    expect(h.service.get().providers[0]).toMatchObject({ state: 'not_signed_in', windows: [], sampledAt: null })
    await h.advance(5 * 60 * 60_000)
    expect(h.reads.length).toBe(1)
    const e = harness({ results: { claude: [{ ok: false, error: 'invalid_output' }] } })
    e.service.retain()
    await e.advance(0)
    expect(e.service.get().providers[0]).toMatchObject({ state: 'error', error: 'invalid_output', windows: [] })
  })
  it('one reading in flight per provider and at most two at once', async () => {
    const h = harness({ ids: ['a', 'b', 'c'], hold: true })
    h.service.retain()
    await h.advance(0)
    void h.service.refresh()
    await h.flush()
    expect(h.reads).toEqual(['a', 'b'])
    expect(h.service.get().providers.map(p => p.state)).toEqual(['reading', 'reading', 'reading'])
    h.gates.shift()!()
    await h.flush()
    expect(h.reads).toEqual(['a', 'b', 'c'])
    while (h.gates.length) { h.gates.shift()!(); await h.flush() }
    expect(h.peak()).toBe(2)
  })
  it('two instances share the cache: the second reuses a reading under 60 s old instead of running the CLI', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-two-'))
    const stable = harness({ root, clock, instance: 'stable', pid: 1, results: { claude: [ok(33)] } })
    const dev = harness({ root, clock, instance: 'dev', pid: 2 })
    stable.service.retain()
    await stable.advance(0)
    clock.now += 30_000
    dev.service.retain()
    await dev.advance(0)
    expect(dev.reads).toEqual([])
    expect(dev.service.get().providers[0]).toMatchObject({ state: 'ready', version: '1.2.3', windows: [{ usedPercent: 33 }] })
  })
  it('U5: only the instance that ran the reading samples it; the other shows the same history without a duplicate', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-hist-'))
    const stable = harness({ root, clock, instance: 'stable', pid: 1, results: { claude: [ok(33)] } })
    const dev = harness({ root, clock, instance: 'dev', pid: 2 })
    stable.service.retain()
    await stable.advance(0)
    clock.now += 30_000
    dev.service.retain()
    await dev.advance(0)
    expect(dev.reads).toEqual([])
    expect(new MemoryShared(root).samples('claude').five_hour.length).toBe(1)
    expect(dev.service.get().providers[0].history?.session?.points).toEqual([{ at: '2026-11-15T10:00:00.000Z', usedPercent: 33 }])
    expect(dev.service.get().providers[0].history?.since).toBe('2026-11-15T10:00:00.000Z')
  })
  it('a provider locked by another live instance is not read; it retries later', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-lock-'))
    const other = await new MemoryShared(root).lock('claude')
    expect(other).toBeTypeOf('function')
    const h = harness({ root, clock })
    h.service.retain()
    await h.advance(0)
    expect(h.reads).toEqual([])
    other!()
    await h.advance(60_000)
    expect(h.reads).toEqual(['claude'])
  })
  it('a sign-in failure stays put across release/retain and when adopted from another instance', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-login-'))
    const h = harness({ root, clock, results: { claude: [{ ok: false, error: 'not_signed_in' }] } })
    const release = h.service.retain()
    await h.advance(0)
    release()
    h.service.retain()
    await h.advance(2 * 60 * 60_000)
    expect(h.reads.length).toBe(1)
    clock.now = Date.parse('2026-11-15T13:00:00Z')
    const other = harness({ root, clock, instance: 'dev', pid: 2, results: { claude: [{ ok: false, error: 'not_signed_in' }] } })
    other.service.retain()
    await other.advance(0)
    clock.now += 30_000
    const third = harness({ root, clock, instance: 'third', pid: 3 })
    third.service.retain()
    await third.advance(0)
    expect(third.reads).toEqual([])
    await third.advance(5 * 60 * 60_000)
    expect(third.reads).toEqual([])
    expect(third.service.get().providers[0].state).toBe('not_signed_in')
  })
  it('a reading queued for a free place does not start a process after the last viewer left', async () => {
    const h = harness({ ids: ['a', 'b', 'c'], hold: true })
    const release = h.service.retain()
    await h.advance(0)
    expect(h.reads).toEqual(['a', 'b'])
    release()
    while (h.gates.length) { h.gates.shift()!(); await h.flush() }
    expect(h.reads).toEqual(['a', 'b'])
  })
  it('after a restart, an old cached value (over 60 s) is kept as stale when the new reading fails', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-restart-'))
    const first = harness({ root, clock, results: { claude: [ok(55)] } })
    const release = first.service.retain()
    await first.advance(0)
    release()
    clock.now += 10 * 60_000
    const second = harness({ root, clock, results: { claude: [{ ok: false, error: 'timeout' }] } })
    second.service.retain()
    await second.advance(0)
    expect(second.reads).toEqual(['claude'])
    expect(second.service.get().providers[0]).toMatchObject({ state: 'stale', error: 'timeout', windows: [{ usedPercent: 55 }], sampledAt: '2026-11-15T10:00:00.000Z' })
    const third = harness({ root, clock: { now: clock.now + 60_000 }, instance: 'x', pid: 4, results: { claude: [{ ok: false, error: 'timeout' }] } })
    third.service.retain()
    await third.advance(0)
    expect(third.service.get().providers[0]).toMatchObject({ state: 'stale', windows: [{ usedPercent: 55 }] })
  })
  it('antigravity is off by default (its reading is not proven free of model calls)', async () => {
    const h = harness({ ids: ['claude', 'antigravity'] })
    const providers = (h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options.providers as UsageProviderDef[]
    providers[1].defaultEnabled = false
    h.service.retain()
    await h.advance(0)
    expect(h.service.get().providers.map(p => p.id)).toEqual(['claude'])
  })
  it('U3 preview: snapshot without a retain detects and shows the shared cache, never runs a CLI', async () => {
    const clock = { now: Date.parse('2026-11-15T10:00:00Z') }
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-snap-'))
    const empty = harness({ root, clock })
    expect(empty.service.snapshot().providers).toMatchObject([{ id: 'claude', state: 'unavailable', windows: [] }])
    const writer = harness({ root, clock, results: { claude: [ok(42)] } })
    const release = writer.service.retain()
    await writer.advance(0)
    release()
    clock.now += 2 * 60 * 60_000
    expect(empty.service.snapshot().providers[0]).toMatchObject({ state: 'ready', windows: [{ usedPercent: 42 }], sampledAt: '2026-11-15T10:00:00.000Z' })
    await empty.advance(60 * 60_000)
    expect(empty.reads).toEqual([])
    expect(empty.versionRuns).toEqual([])
  })
  it('U3 preference: rescan drops a provider turned off (also one reading) and detects one turned on', async () => {
    const enabled = new Set(['claude', 'codex'])
    const h = harness({ ids: ['claude', 'codex'] })
    const options = (h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options
    const service = new UsageService({ ...options, isEnabled: id => enabled.has(id) })
    service.retain()
    await h.advance(0)
    expect(service.get().providers.map(p => p.id)).toEqual(['claude', 'codex'])
    enabled.delete('codex')
    service.rescan()
    await h.advance(0)
    expect(service.get().providers.map(p => p.id)).toEqual(['claude'])
    enabled.add('codex')
    service.rescan()
    expect(service.get().providers.map(p => p.id)).toEqual(['claude', 'codex'])
  })
  it('U3 preferences file: default from the reader, saved choice wins, unknown format ignored', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-pref-'))
    const shared = new MemoryShared(root)
    const prefs = new UsagePreferences(root, name => shared.lock(name))
    expect(prefs.enabled({ id: 'claude' })).toBe(true)
    expect(prefs.enabled({ id: 'antigravity', defaultEnabled: false })).toBe(false)
    await prefs.set('antigravity', true); await prefs.set('claude', false)
    expect([prefs.enabled({ id: 'antigravity', defaultEnabled: false }), prefs.enabled({ id: 'claude' })]).toEqual([true, false])
    expect(new UsagePreferences(root, name => shared.lock(name)).saved()).toEqual({ antigravity: true, claude: false })
    writeFileSync(join(root, 'preferences.json'), JSON.stringify({ format: 2, enabled: { claude: false } }))
    expect(prefs.enabled({ id: 'claude' })).toBe(true)
  })
  it('U3: two instances changing different providers at once lose neither choice', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-usage-pref2-'))
    const stable = new MemoryShared(root), dev = new MemoryShared(root)
    const a = new UsagePreferences(root, name => stable.lock(name)), b = new UsagePreferences(root, name => dev.lock(name))
    await Promise.all([a.set('claude', false), b.set('codex', false), a.set('antigravity', true), b.set('extra', true)])
    expect(a.saved()).toEqual({ claude: false, codex: false, antigravity: true, extra: true })
  })
  it('U3: a provider turned off while queued (here or in another instance) starts no process and leaves the list', async () => {
    const enabled = new Set(['a', 'b', 'c'])
    const h = harness({ ids: ['a', 'b', 'c'], hold: true })
    const options = (h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options
    const service = new UsageService({ ...options, isEnabled: id => enabled.has(id) })
    service.retain()
    await h.advance(0)
    expect(h.reads).toEqual(['a', 'b'])
    enabled.delete('c')
    while (h.gates.length) { h.gates.shift()!(); await h.flush() }
    expect(h.reads).toEqual(['a', 'b'])
    expect(service.get().providers.map(p => p.id)).toEqual(['a', 'b'])
  })
  it('U3: turned off, or the last viewer gone, while --version runs: the usage reading does not start', async () => {
    for (const mode of ['disable', 'release'] as const) {
      const enabled = new Set(['claude'])
      const h = harness()
      const options = (h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options
      let finish: (() => void) | undefined
      const runner: Runner = spec => new Promise(resolve => { finish = () => resolve({ ok: true, stdout: '1.0.0' }); void spec })
      const service = new UsageService({ ...options, runner, isEnabled: id => enabled.has(id) })
      const release = service.retain()
      await h.advance(0)
      expect(finish).toBeTypeOf('function')
      if (mode === 'disable') enabled.delete('claude'); else release()
      finish!()
      await h.advance(0)
      expect(h.reads).toEqual([])
      if (mode === 'disable') expect(service.get().providers).toEqual([])
    }
  })
  it('U3: a provider turned on in another instance is detected at the next tick, even with nothing due', async () => {
    const enabled = new Set<string>()
    const h = harness({ ids: ['claude'] })
    const options = (h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options
    const service = new UsageService({ ...options, isEnabled: id => enabled.has(id) })
    service.retain()
    await h.advance(0)
    expect(service.get().providers).toEqual([])
    enabled.add('claude')
    await h.advance(DETECT_MS)
    expect(service.get().providers.map(p => p.id)).toEqual(['claude'])
    await h.advance(0)
    expect(h.reads).toEqual(['claude'])
    enabled.delete('claude')
    expect(service.snapshot().providers).toEqual([])
  })
  it('a disabled provider is neither detected nor read', async () => {
    const h = harness({ ids: ['claude', 'codex'] })
    const service = new UsageService({ ...(h.service as unknown as { options: ConstructorParameters<typeof UsageService>[0] }).options, isEnabled: id => id !== 'codex' })
    service.retain()
    await h.advance(0)
    expect(service.get().providers.map(p => p.id)).toEqual(['claude'])
    expect(h.reads.filter(id => id === 'codex')).toEqual([])
  })
  it('emits the state on change and never exposes the executable path', async () => {
    const h = harness()
    const states: string[] = []
    h.service.onChange(state => states.push(state.providers[0]?.state))
    h.service.retain()
    await h.advance(0)
    expect(states).toContain('reading')
    expect(states.at(-1)).toBe('ready')
    expect(JSON.stringify(h.service.get())).not.toContain('C:\\bin')
  })
})
