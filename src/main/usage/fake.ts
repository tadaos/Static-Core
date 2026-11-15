import { readFileSync, unwatchFile, watchFile } from 'node:fs'
import type { UsageState } from './types'

// The smoke's usage source (STCORE_USAGE_FAKE=<file>, honoured only in an unpackaged app): the state is the JSON in
// that file and every change to it is an onChange. No CLI, no shared folder, no lock: the smoke never runs a real CLI.
export class FakeUsage {
  private listeners = new Set<(state: UsageState) => void>()
  constructor(private readonly path: string) {
    watchFile(path, { interval: 100 }, () => { const state = this.get(); for (const listener of this.listeners) listener(state) })
  }
  get(): UsageState {
    try { return JSON.parse(readFileSync(this.path, 'utf8')) as UsageState } catch { return { providers: [], scannedAt: null } }
  }
  snapshot() { return this.get() }
  async refresh() { return this.get() }
  retain() { return () => {} }
  rescan() {}
  onChange(listener: (state: UsageState) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  close() { unwatchFile(this.path) }
}
