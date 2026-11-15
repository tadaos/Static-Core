import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CACHE_FORMAT, SharedUsage, sharedUsageDir, type SharedEntry } from './shared'

const dir = () => mkdtempSync(join(tmpdir(), 'stcore-usage-shared-'))
const entry: SharedEntry = { attemptedAt: '2026-11-15T00:00:00.000Z', sampledAt: '2026-11-15T00:00:00.000Z', outcome: 'ready', reading: { limitsApply: true, windows: [] } }

describe('shared usage state', () => {
  it('lives outside the instance userData, under %APPDATA%/staticCore/shared/usage', () => {
    expect(sharedUsageDir({ APPDATA: 'C:\\R' })).toBe(join('C:\\R', 'staticCore', 'shared', 'usage'))
  })
  it('writes atomically, keeps other providers, and ignores a cache of unknown format', async () => {
    const root = dir()
    const a = new SharedUsage(root), b = new SharedUsage(root)
    await Promise.all([a.write('claude', entry), b.write('codex', { ...entry, outcome: 'error', error: 'timeout' })])
    expect(Object.keys(a.read()).sort()).toEqual(['claude', 'codex'])
    expect(readdirSync(root).filter(name => name.endsWith('.tmp'))).toEqual([])
    writeFileSync(join(root, 'state.json'), JSON.stringify({ format: CACHE_FORMAT + 1, providers: { claude: entry } }))
    expect(a.read()).toEqual({})
    writeFileSync(join(root, 'state.json'), '{broken')
    expect(a.read()).toEqual({})
  })
  it('two instances on the same folder: one lock holder per provider; release frees it; other folders do not collide', async () => {
    const root = dir()
    const stable = new SharedUsage(root), dev = new SharedUsage(root)
    expect(stable.lockAddress('claude')).toBe(dev.lockAddress('claude'))
    const held = await stable.lock('claude')
    expect(held).toBeTypeOf('function')
    expect(await dev.lock('claude')).toBeNull()
    const codex = await dev.lock('codex')
    expect(codex).toBeTypeOf('function')
    const elsewhere = await new SharedUsage(dir()).lock('claude')
    expect(elsewhere).toBeTypeOf('function')
    held!()
    held!()
    await new Promise(resolve => setTimeout(resolve, 20))
    const taken = await dev.lock('claude')
    expect(taken).toBeTypeOf('function')
    taken!(); codex!(); elsewhere!()
  })
  it('many contenders at once: exactly one wins', async () => {
    const root = dir()
    const results = await Promise.all(Array.from({ length: 8 }, () => new SharedUsage(root).lock('race')))
    expect(results.filter(Boolean).length).toBe(1)
    results.forEach(release => release?.())
  })
})
