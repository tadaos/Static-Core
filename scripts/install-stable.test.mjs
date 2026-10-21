import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installStable } from './install-stable.mjs'

function pack(root, version) {
  const source = join(root, 'win-unpacked')
  mkdirSync(join(source, 'resources', 'cli'), { recursive: true })
  writeFileSync(join(source, 'staticCore.exe'), version)
  writeFileSync(join(source, 'resources', 'cli', 'index.cjs'), version)
  return source
}

describe('install:stable', () => {
  it('copies the package to the target and replaces an older install', () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-install-')), target = join(root, 'Programs', 'staticCore')
    mkdirSync(target, { recursive: true }); writeFileSync(join(target, 'stale.txt'), 'old')
    const result = installStable({ source: pack(root, 'v2'), target, running: () => false })
    expect(readFileSync(result.exe, 'utf8')).toBe('v2')
    expect(result.cli).toBe(join(target, 'resources', 'cli', 'index.cjs'))
    expect(existsSync(join(target, 'stale.txt'))).toBe(false)
    expect(existsSync(`${target}.new`) || existsSync(`${target}.old`)).toBe(false)
  })
  it('refuses while staticCore.exe is running and leaves the installed copy untouched', () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-install-')), target = join(root, 'staticCore')
    mkdirSync(target); writeFileSync(join(target, 'staticCore.exe'), 'v1')
    expect(() => installStable({ source: pack(root, 'v2'), target, running: () => true })).toThrow('em execução')
    expect(readFileSync(join(target, 'staticCore.exe'), 'utf8')).toBe('v1')
  })
  it('refuses an incomplete package', () => {
    const root = mkdtempSync(join(tmpdir(), 'stcore-install-'))
    expect(() => installStable({ source: join(root, 'missing'), target: join(root, 't'), running: () => false })).toThrow('npm run pack')
  })
})
