import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { UsageProviderDef } from './providers/common'
import type { Release } from './shared'

// Which providers the user turned on or off (Configurações), kept next to the shared usage state so stable and dev
// agree; read from the file on every check, so a change in one instance holds in the other at its next check. No
// entry: the provider's default (defaultEnabled, true unless the reader says otherwise). Writes are read-modify-write
// under the shared lock (a named pipe, see shared.ts), so two instances changing different providers lose neither.

export const PREFERENCES_FORMAT = 1
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export class UsagePreferences {
  private serial = 0
  constructor(readonly dir: string, private readonly lock: (name: string) => Promise<Release | null>) {}
  private get path() { return join(this.dir, 'preferences.json') }

  saved(): Record<string, boolean> {
    try {
      const data = JSON.parse(readFileSync(this.path, 'utf8')) as { format?: unknown; enabled?: unknown }
      if (data.format !== PREFERENCES_FORMAT || typeof data.enabled !== 'object' || data.enabled === null || Array.isArray(data.enabled)) return {}
      return Object.fromEntries(Object.entries(data.enabled).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'))
    } catch { return {} }
  }

  enabled(def: Pick<UsageProviderDef, 'id' | 'defaultEnabled'>): boolean {
    return this.saved()[def.id] ?? def.defaultEnabled !== false
  }

  async set(id: string, enabled: boolean): Promise<void> {
    mkdirSync(this.dir, { recursive: true })
    let release: Release | null = null
    for (let attempt = 0; attempt < 100 && !release; attempt++) {
      release = await this.lock('preferences')
      if (!release) await delay(20)
    }
    if (!release) throw new Error('usage_shared_busy')
    try {
      const temp = join(this.dir, `preferences.${process.pid}.${++this.serial}.tmp`)
      const fd = openSync(temp, 'w')
      try { writeSync(fd, JSON.stringify({ format: PREFERENCES_FORMAT, enabled: { ...this.saved(), [id]: enabled } })) } finally { closeSync(fd) }
      renameSync(temp, this.path)
    } finally { release() }
  }
}
