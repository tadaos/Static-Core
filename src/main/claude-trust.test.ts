import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { ClaudeTrust, hashBinary } from './claude-trust'
import { CLAUDE_ADAPTER, CLAUDE_VERSIONS } from './claude-readiness'

const store = () => { const file = join(mkdtempSync(join(tmpdir(), 'stcore-trust-')), 'claude-trust.json'); return { file, trust: new ClaudeTrust(file) } }
const KNOWN = CLAUDE_VERSIONS[CLAUDE_VERSIONS.length - 1]
const NEW = { version: '9.8.7', sha256: 'a'.repeat(64) }

describe('ClaudeTrust', () => {
  it('uses a tested version as is and never trusts an untested one by default', () => {
    const { trust } = store()
    expect(trust.rules({ version: KNOWN, sha256: null })).toBe(KNOWN)
    expect(trust.state({ version: KNOWN, sha256: null })).toBe('known')
    expect(trust.rules(NEW)).toBe(null)
    expect(trust.state(NEW)).toBe('available')
    expect(trust.rules(undefined)).toBe(null)
    expect(trust.state({ version: null, sha256: NEW.sha256 })).toBe('unavailable')
    expect(trust.state({ version: NEW.version, sha256: null })).toBe('unavailable')
  })
  it('binds the opt-in to version, binary hash and adapter revision, and revokes it', () => {
    const { file, trust } = store()
    trust.grant(NEW, new Date(0))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([{ version: '9.8.7', binarySha256: NEW.sha256, adapter: CLAUDE_ADAPTER, grantedAt: '1970-01-01T00:00:00.000Z' }])
    expect(trust.rules(NEW)).toBe(KNOWN)
    expect(trust.state(NEW)).toBe('trusted')
    expect(trust.rules({ ...NEW, sha256: 'b'.repeat(64) })).toBe(null)
    expect(trust.rules({ ...NEW, version: '9.8.8' })).toBe(null)
    expect(() => trust.grant(NEW)).toThrow()
    expect(() => trust.grant({ version: KNOWN, sha256: NEW.sha256 })).toThrow()
    trust.revoke(NEW)
    expect(trust.rules(NEW)).toBe(null)
  })
  it('ignores an opt-in made under another adapter revision and a corrupted file', () => {
    const { file, trust } = store()
    writeFileSync(file, JSON.stringify([{ version: NEW.version, binarySha256: NEW.sha256, adapter: 'claude-tui-1', grantedAt: 'x' }]))
    expect(trust.rules(NEW)).toBe(null)
    expect(trust.state(NEW)).toBe('available')
    writeFileSync(file, '{not json')
    expect(trust.list()).toEqual([])
  })
  it('hashes a binary and refuses a missing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stcore-hash-')), file = join(dir, 'claude.exe')
    writeFileSync(file, 'binary')
    expect(await hashBinary(file)).toBe(createHash('sha256').update('binary').digest('hex'))
    expect(await hashBinary(join(dir, 'missing.exe'))).toBe(null)
  })
})
