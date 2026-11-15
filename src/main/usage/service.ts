import { join } from 'node:path'
import { parseVersion, resolveExe, VersionCache, type ResolvedExe } from './exe'
import { usageHistory, type Calendar } from './history'
import type { UsageProviderDef } from './providers/common'
import type { Runner } from './run'
import type { SharedEntry, SharedUsage } from './shared'
import type { ReadResult, UsageProvider, UsageReading, UsageState } from './types'

// Reads usage only while someone is interested (retain/release). One reading in flight per provider, at most two
// at once, at least 60 s between readings of a provider across every instance (the shared cache), interval with
// jitter, backoff up to 30 min, a sign-in failure does not repeat by itself, a failure keeps the last value as stale.

export const COOLDOWN_MS = 60_000
export const MAX_BACKOFF_MS = 30 * 60_000
export const MAX_PARALLEL = 2
const VERSION_TIMEOUT_MS = 10_000
const LOCK_RETRY_MS = 60_000
export const DETECT_MS = 5 * 60_000

export interface UsageServiceOptions {
  providers: readonly UsageProviderDef[]
  runner: Runner
  shared: SharedUsage
  /** Folder for CLI startup state (e.g. CODEX_SQLITE_HOME), inside the shared usage folder. */
  stateDir?: string
  resolve?: (def: UsageProviderDef) => ResolvedExe | null
  isEnabled?: (id: string) => boolean
  /** Local days for the history (tests); the system's local calendar by default. */
  calendar?: Calendar
  now?: () => number
  random?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

interface Slot {
  def: UsageProviderDef
  exe: ResolvedExe
  version?: string
  view: UsageProvider
  good?: { reading: UsageReading; sampledAt: string }
  nextAt: number
  lastAttemptAt: number
  failures: number
  inFlight: Promise<void> | null
}

export class UsageService {
  private readonly slots = new Map<string, Slot>()
  private readonly listeners = new Set<(state: UsageState) => void>()
  private readonly versions = new VersionCache()
  private readonly waiting: Array<() => void> = []
  private interested = 0
  private running = 0
  private timer: unknown = null
  private scannedAt: string | null = null
  private readonly now: () => number
  private readonly random: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly resolveDef: (def: UsageProviderDef) => ResolvedExe | null
  private readonly stateDir: string

  constructor(private readonly options: UsageServiceOptions) {
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>))
    this.resolveDef = options.resolve ?? (def => resolveExe(def.binary, { extraDirs: def.extraDirs?.(process.env) }))
    this.stateDir = options.stateDir ?? join(options.shared.dir, 'cli-state')
  }

  get(): UsageState {
    return { providers: [...this.slots.values()].map(slot => ({ ...slot.view, windows: slot.view.windows.map(window => ({ ...window })) })), scannedAt: this.scannedAt }
  }

  /**
   * The state for a viewer that does not hold a retain (the studio's preview, a card not yet visible): detection
   * (file lookups only) and the shared cache, never a CLI run.
   */
  snapshot(): UsageState {
    // Detection again (file lookups only): a preference changed in another instance shows here too.
    this.scan()
    if (this.interested === 0) {
      for (const slot of this.slots.values()) {
        if (slot.inFlight) continue
        const cached = this.options.shared.entry(slot.def.id)
        if (!cached) continue
        if (cached.reading && cached.sampledAt && (!slot.good || slot.good.sampledAt < cached.sampledAt)) slot.good = { reading: cached.reading, sampledAt: cached.sampledAt }
        this.adopt(slot, cached)
      }
    }
    return this.get()
  }

  /** The preference changed: detect again (a provider turned off leaves the list, one turned on joins it). */
  rescan() {
    this.scan()
    if (this.interested > 0) for (const slot of this.slots.values()) if (Number.isFinite(slot.nextAt)) slot.nextAt = Math.min(slot.nextAt, this.now())
    this.schedule()
    this.emit()
  }

  private dropIfDisabled(slot: Slot) {
    if (this.enabled(slot.def)) return false
    if (this.slots.get(slot.def.id) === slot) this.slots.delete(slot.def.id)
    this.emit()
    return true
  }

  private enabled(def: UsageProviderDef) { return this.options.isEnabled ? this.options.isEnabled(def.id) : def.defaultEnabled !== false }

  onChange(listener: (state: UsageState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** An interested viewer; the returned function releases it (idempotent). */
  retain(): () => void {
    this.interested++
    if (this.interested === 1) {
      this.scan()
      // A sign-in failure (nextAt Infinity) stays waiting for a manual refresh.
      for (const slot of this.slots.values()) if (Number.isFinite(slot.nextAt)) slot.nextAt = Math.min(slot.nextAt, this.now())
      this.schedule()
    }
    let released = false
    return () => {
      if (released) return
      released = true
      this.interested--
      if (this.interested === 0) this.cancelTimer()
    }
  }

  /** Manual reading of every provider; the cooldown still applies (a recent reading is reused). */
  async refresh(): Promise<UsageState> {
    this.scan()
    await Promise.all([...this.slots.values()].map(slot => this.read(slot, true)))
    this.schedule()
    return this.get()
  }

  private emit() {
    const state = this.get()
    for (const listener of this.listeners) { try { listener(state) } catch { /* a listener's failure stays its own */ } }
  }

  private scan() {
    const seen = new Set<string>()
    for (const def of this.options.providers) {
      if (!this.enabled(def)) continue
      const exe = this.resolveDef(def)
      if (!exe) continue
      seen.add(def.id)
      const slot = this.slots.get(def.id)
      if (slot) { slot.exe = exe; continue }
      this.slots.set(def.id, {
        def, exe, nextAt: this.now(), lastAttemptAt: -Infinity, failures: 0, inFlight: null,
        // Detected, nothing read yet: no numbers until a reading or the shared cache gives them.
        view: { id: def.id, name: def.name, state: 'unavailable', limitsApply: true, windows: [], sampledAt: null },
      })
    }
    for (const id of [...this.slots.keys()]) if (!seen.has(id) && !this.slots.get(id)!.inFlight) this.slots.delete(id)
    this.scannedAt = new Date(this.now()).toISOString()
  }

  private cancelTimer() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }

  private schedule() {
    this.cancelTimer()
    if (this.interested === 0) return
    const due = [...this.slots.values()].filter(slot => !slot.inFlight && Number.isFinite(slot.nextAt)).map(slot => slot.nextAt)
    // At least every DETECT_MS while someone is interested, so a provider turned on elsewhere is detected even when
    // nothing here is due (all off, signed out or backing off).
    const delay = Math.min(due.length ? Math.max(0, Math.min(...due) - this.now()) : DETECT_MS, DETECT_MS)
    this.timer = this.setTimer(() => {
      this.timer = null
      if (this.interested === 0) return
      // Detection on every tick: a provider turned on or off in another instance joins or leaves here.
      const before = [...this.slots.keys()].join()
      this.scan()
      if ([...this.slots.keys()].join() !== before) this.emit()
      const now = this.now()
      const ready = [...this.slots.values()].filter(slot => !slot.inFlight && slot.nextAt <= now)
      for (const slot of ready) void this.read(slot, false).then(() => this.schedule())
      this.schedule()
    }, delay)
  }

  private interval(slot: Slot) { return slot.def.intervalSeconds * 1000 * (0.9 + 0.2 * this.random()) }

  private read(slot: Slot, manual: boolean): Promise<void> {
    if (slot.inFlight) return slot.inFlight
    if (!manual && this.interested === 0) return Promise.resolve()
    // The preference is read again before any process (it may have changed here or in another instance).
    if (this.dropIfDisabled(slot)) return Promise.resolve()
    if (this.fromCache(slot)) return Promise.resolve()
    if (this.now() - slot.lastAttemptAt < COOLDOWN_MS) { slot.nextAt = Math.max(slot.nextAt, slot.lastAttemptAt + COOLDOWN_MS); return Promise.resolve() }
    slot.inFlight = (async () => {
      const release = await this.options.shared.lock(slot.def.id)
      if (!release) { slot.nextAt = this.now() + LOCK_RETRY_MS; return }
      try {
        // Another instance may have finished a reading between the first look and the lock.
        if (this.fromCache(slot)) return
        slot.lastAttemptAt = this.now()
        await this.run(slot, manual)
      } finally { release() }
    })().finally(() => {
      slot.inFlight = null
      // Turned off while it was reading: it leaves the list now.
      if (!this.enabled(slot.def) && this.slots.get(slot.def.id) === slot) this.slots.delete(slot.def.id)
      this.emit()
    })
    return slot.inFlight
  }

  /** Reuses a shared reading under 60 s old; also keeps an older good value for a failure to show as stale. */
  private fromCache(slot: Slot): boolean {
    const cached = this.options.shared.entry(slot.def.id)
    if (!cached) return false
    if (!slot.good && cached.reading && cached.sampledAt) slot.good = { reading: cached.reading, sampledAt: cached.sampledAt }
    const cachedAt = Date.parse(cached.attemptedAt)
    if (!(this.now() - cachedAt < COOLDOWN_MS)) return false
    this.adopt(slot, cached)
    slot.nextAt = cached.outcome === 'not_signed_in' ? Infinity : cachedAt + this.interval(slot)
    this.emit()
    return true
  }

  private async run(slot: Slot, manual: boolean) {
    const before = slot.view
    slot.view = { ...slot.view, state: 'reading' }
    this.emit()
    await this.acquire()
    // Checked before each process (--version, then the usage reading): the last viewer gone (automatic readings only)
    // or the provider turned off while it waited means no process; the finally drops a turned-off one from the list.
    const stop = () => (!manual && this.interested === 0) || !this.enabled(slot.def)
    try {
      if (stop()) { if (!manual && this.interested === 0) slot.lastAttemptAt = -Infinity; slot.view = before; return }
      const { runner } = this.options
      const version = await this.versions.get(slot.exe, async () => {
        const outcome = await runner({ exe: slot.exe.path, args: ['--version'], timeoutMs: VERSION_TIMEOUT_MS })
        return outcome.ok ? parseVersion(outcome.stdout ?? '') : undefined
      })
      if (stop()) { if (!manual && this.interested === 0) slot.lastAttemptAt = -Infinity; slot.view = before; return }
      let result: ReadResult
      try { result = await slot.def.read({ exe: slot.exe, runner, stateDir: join(this.stateDir, slot.def.id) }) } catch { result = { ok: false, error: 'invalid_output' } }
      const at = new Date(this.now()).toISOString()
      const entry: SharedEntry = result.ok
        ? { attemptedAt: at, sampledAt: at, version, outcome: 'ready', reading: result.reading }
        : { attemptedAt: at, sampledAt: slot.good?.sampledAt ?? null, version, outcome: result.error === 'not_signed_in' ? 'not_signed_in' : 'error', error: result.error, reading: slot.good?.reading }
      // Only a reading this instance ran is sampled (U5); the cache path (fromCache) never writes.
      try { await this.options.shared.write(slot.def.id, entry, result.ok ? { reading: result.reading, at } : undefined) } catch { /* the instance still shows its own reading */ }
      this.adopt(slot, entry)
      const now = this.now()
      if (entry.outcome === 'ready') { slot.failures = 0; slot.nextAt = now + this.interval(slot) }
      else if (entry.outcome === 'not_signed_in') { slot.nextAt = Infinity }
      else { slot.failures++; slot.nextAt = now + Math.min(MAX_BACKOFF_MS, slot.def.intervalSeconds * 1000 * 2 ** (slot.failures - 1)) }
    } finally {
      this.release()
    }
  }

  /** Applies a cache entry (own or another instance's) to the view. */
  private adopt(slot: Slot, entry: SharedEntry) {
    if (entry.version) slot.version = entry.version
    if (entry.outcome === 'ready' && entry.reading && entry.sampledAt) slot.good = { reading: entry.reading, sampledAt: entry.sampledAt }
    else if (entry.outcome === 'error' && !slot.good && entry.reading && entry.sampledAt) slot.good = { reading: entry.reading, sampledAt: entry.sampledAt }
    const base = { id: slot.def.id, name: slot.def.name, ...(slot.version ? { version: slot.version } : {}) }
    if (entry.outcome === 'ready' && slot.good) {
      const { plan, limitsApply, windows } = slot.good.reading
      slot.view = { ...base, state: 'ready', ...(plan ? { plan } : {}), limitsApply, windows, sampledAt: slot.good.sampledAt }
    } else if (entry.outcome === 'not_signed_in') {
      slot.view = { ...base, state: 'not_signed_in', limitsApply: true, windows: [], sampledAt: null, error: 'not_signed_in' }
    } else if (slot.good) {
      const { plan, limitsApply, windows } = slot.good.reading
      slot.view = { ...base, state: 'stale', ...(plan ? { plan } : {}), limitsApply, windows, sampledAt: slot.good.sampledAt, ...(entry.error ? { error: entry.error } : {}) }
    } else {
      slot.view = { ...base, state: entry.error === 'spawn_failed' ? 'unavailable' : 'error', limitsApply: true, windows: [], sampledAt: null, ...(entry.error ? { error: entry.error } : {}) }
    }
    // U5: the observed history of the windows shown (any instance's samples, in the shared folder).
    if (slot.view.windows.length && slot.view.limitsApply) {
      let samples = {}
      try { samples = this.options.shared.samples(slot.def.id) } catch { /* no history then */ }
      slot.view = { ...slot.view, history: usageHistory(samples, slot.view.windows, this.now(), this.options.calendar) }
    }
  }

  private acquire(): Promise<void> {
    if (this.running < MAX_PARALLEL) { this.running++; return Promise.resolve() }
    return new Promise(resolve => this.waiting.push(() => { this.running++; resolve() }))
  }

  private release() {
    this.running--
    this.waiting.shift()?.()
  }
}
