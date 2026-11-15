import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { UsageErrorCode, UsageReading } from './types'

// State shared by every staticCore instance on this account (stable and dev): the last reading of each provider in
// %APPDATA%/staticCore/shared/usage/state.json, outside each instance's userData, and a lock per provider.
//
// The lock is a named pipe, not a file: only one process can listen on a pipe name (libuv opens the first instance
// with FILE_FLAG_FIRST_PIPE_INSTANCE), taking it is one atomic call, and Windows frees the name when its owner
// closes it or dies. No lock is ever judged stale and removed by someone else, so there is no take-over race.

export const CACHE_FORMAT = 1

export interface SharedEntry {
  attemptedAt: string
  sampledAt: string | null
  version?: string
  outcome: 'ready' | 'not_signed_in' | 'error'
  error?: UsageErrorCode
  reading?: UsageReading
}

export type Release = () => void

export function sharedUsageDir(env: NodeJS.ProcessEnv = process.env): string {
  const roaming = env.APPDATA ?? join(env.USERPROFILE ?? env.HOME ?? '.', 'AppData', 'Roaming')
  return join(roaming, 'staticCore', 'shared', 'usage')
}

const safeId = (id: string) => id.replace(/[^a-z0-9_-]/gi, '_')
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export class SharedUsage {
  private readonly prefix: string
  private serial = 0
  /** The pipe names derive from the shared folder, so every instance using the same folder meets on the same locks. */
  constructor(readonly dir: string) {
    this.prefix = `stcore-usage-${createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16)}`
  }

  private get statePath() { return join(this.dir, 'state.json') }

  lockAddress(name: string): string {
    return process.platform === 'win32' ? `\\\\.\\pipe\\${this.prefix}-${safeId(name)}` : join(this.dir, `${safeId(name)}.sock`)
  }

  /** Takes the named lock, or null when anyone (this or another process) holds it. */
  lock(name: string): Promise<Release | null> {
    return new Promise(resolve => {
      const server = createServer(socket => socket.destroy())
      server.once('error', () => resolve(null))
      server.listen(this.lockAddress(name), () => {
        server.removeAllListeners('error')
        server.on('error', () => {})
        let released = false
        resolve(() => { if (!released) { released = true; server.close() } })
      })
    })
  }

  /** Entries of a known format; an unknown format, unreadable or invalid file is ignored. */
  read(): Record<string, SharedEntry> {
    try {
      const data = JSON.parse(readFileSync(this.statePath, 'utf8')) as unknown
      if (typeof data !== 'object' || data === null || (data as { format?: unknown }).format !== CACHE_FORMAT) return {}
      const providers = (data as { providers?: unknown }).providers
      return typeof providers === 'object' && providers !== null && !Array.isArray(providers) ? providers as Record<string, SharedEntry> : {}
    } catch { return {} }
  }

  entry(id: string): SharedEntry | undefined { return this.read()[id] }

  /** Read-modify-write of one provider's entry under the state lock, written atomically (temp + rename). */
  async write(id: string, entry: SharedEntry): Promise<void> {
    mkdirSync(this.dir, { recursive: true })
    let release: Release | null = null
    for (let attempt = 0; attempt < 100 && !release; attempt++) {
      release = await this.lock('state')
      if (!release) await delay(20)
    }
    if (!release) throw new Error('usage_shared_busy')
    try {
      const providers = { ...this.read(), [id]: entry }
      const temp = join(this.dir, `state.${process.pid}.${++this.serial}.tmp`)
      const fd = openSync(temp, 'w')
      try { writeSync(fd, JSON.stringify({ format: CACHE_FORMAT, providers })) } finally { closeSync(fd) }
      renameSync(temp, this.statePath)
    } finally { release() }
  }
}
