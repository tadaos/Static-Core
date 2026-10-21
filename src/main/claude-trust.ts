// "Trust this Claude version" (Plano §5): a revocable user opt-in for a version outside CLAUDE_VERSIONS, bound to
// the binary's SHA-256 + version + adapter revision. It only selects the fingerprint rules; every readiness, paste
// and revalidation check still runs. Grant it only after a T3 run against that binary (scripts/t3-claude.live.test.ts).
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { CLAUDE_ADAPTER, CLAUDE_VERSIONS } from './claude-readiness'

export type ClaudeBinary = { version: string | null; sha256: string | null }
const Entry = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/), binarySha256: z.string().regex(/^[0-9a-f]{64}$/), adapter: z.string().min(1).max(64), grantedAt: z.string().max(40) })
export type ClaudeTrustEntry = z.infer<typeof Entry>
export type ClaudeTrustState = 'known' | 'trusted' | 'available' | 'unavailable'

// Hashes are cached per path, size and mtime: the binary is hundreds of MB and auto-updates replace it in place.
const hashes = new Map<string, { size: number; mtimeMs: number; sha256: string }>()
export async function hashBinary(file: string): Promise<string | null> {
  try {
    const { size, mtimeMs } = statSync(file), cached = hashes.get(file)
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.sha256
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    const sha256 = hash.digest('hex')
    hashes.set(file, { size, mtimeMs, sha256 })
    return sha256
  } catch { return null }
}

export class ClaudeTrust {
  constructor(private file: string) { if (!isAbsolute(file)) throw new Error('Arquivo de confiança precisa ser absoluto') }
  // A missing or corrupted file trusts nothing.
  list(): ClaudeTrustEntry[] {
    if (!existsSync(this.file)) return []
    try { return z.array(Entry).max(64).parse(JSON.parse(readFileSync(this.file, 'utf8'))) } catch { return [] }
  }
  // Fingerprint rules for a launched binary: its own version when tested, the current rules when the user trusts
  // this exact binary with this adapter revision, otherwise null (never delivered to).
  rules(binary: ClaudeBinary | undefined): string | null {
    if (!binary?.version) return null
    if (CLAUDE_VERSIONS.includes(binary.version)) return binary.version
    return this.matches(binary) ? CLAUDE_VERSIONS[CLAUDE_VERSIONS.length - 1] : null
  }
  state(binary: ClaudeBinary | undefined): ClaudeTrustState {
    if (binary?.version && CLAUDE_VERSIONS.includes(binary.version)) return 'known'
    if (!binary?.version || !binary.sha256) return 'unavailable'
    return this.matches(binary) ? 'trusted' : 'available'
  }
  grant(binary: ClaudeBinary, now = new Date()) {
    if (this.state(binary) !== 'available') throw new Error('Esta versão não pode receber confiança')
    this.write([...this.list(), { version: binary.version!, binarySha256: binary.sha256!, adapter: CLAUDE_ADAPTER, grantedAt: now.toISOString() }])
  }
  revoke(binary: ClaudeBinary) {
    this.write(this.list().filter(entry => !(entry.version === binary.version && entry.binarySha256 === binary.sha256)))
  }
  private matches(binary: ClaudeBinary) {
    return this.list().some(entry => entry.version === binary.version && entry.binarySha256 === binary.sha256 && entry.adapter === CLAUDE_ADAPTER)
  }
  private write(entries: ClaudeTrustEntry[]) {
    const temporary = `${this.file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(entries, null, 2))
    renameSync(temporary, this.file)
  }
}
