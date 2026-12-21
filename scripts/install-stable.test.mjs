import { afterEach, describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installStable } from './install-stable.mjs'

const roots = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function setup(installed) {
  const root = mkdtempSync(join(tmpdir(), 'stcore-install-')); roots.push(root)
  const source = join(root, 'win-unpacked'), target = join(root, 'Programs', 'staticCore')
  mkdirSync(join(source, 'resources', 'cli'), { recursive: true })
  writeFileSync(join(source, 'staticCore.exe'), 'v2')
  writeFileSync(join(source, 'resources', 'cli', 'index.cjs'), 'v2')
  mkdirSync(join(source, 'resources', 'engine'), { recursive: true })
  writeFileSync(join(source, 'resources', 'engine', 'index.mjs'), 'v2')
  if (installed) { mkdirSync(target, { recursive: true }); writeFileSync(join(target, 'staticCore.exe'), installed) }
  return { root, source, target }
}
const version = folder => readFileSync(join(folder, 'staticCore.exe'), 'utf8')
const fail = () => { throw new Error('falha injetada') }

describe('install:stable', () => {
  it('copies the package to the target and replaces an older install', () => {
    const { source, target } = setup('v1')
    writeFileSync(join(target, 'stale.txt'), 'old')
    const result = installStable({ source, target, running: () => false })
    expect(version(target)).toBe('v2')
    expect(result.cli).toBe(join(target, 'resources', 'cli', 'index.cjs'))
    expect(existsSync(join(target, 'stale.txt'))).toBe(false)
    expect(existsSync(`${target}.new`)).toBe(false)
    // The version before stays for a manual rollback, and the next install replaces it.
    expect(result.previous).toBe(`${target}.old`)
    expect(version(`${target}.old`)).toBe('v1')
    writeFileSync(join(source, 'staticCore.exe'), 'v3')
    installStable({ source, target, running: () => false })
    expect(version(target)).toBe('v3')
    expect(version(`${target}.old`)).toBe('v2')
  })
  it('reports no previous version on a first install', () => {
    const { source, target } = setup()
    expect(installStable({ source, target, running: () => false }).previous).toBe(null)
  })
  it('refuses while staticCore.exe is running and leaves the installed copy untouched', () => {
    const { source, target } = setup('v1')
    expect(() => installStable({ source, target, running: () => true })).toThrow('em execução')
    expect(version(target)).toBe('v1')
  })
  it('checks again right before the swap', () => {
    const { source, target } = setup('v1')
    let calls = 0
    expect(() => installStable({ source, target, running: () => ++calls > 1 })).toThrow('em execução')
    expect(version(target)).toBe('v1')
  })
  it('refuses an incomplete package', () => {
    const { root } = setup()
    expect(() => installStable({ source: join(root, 'missing'), target: join(root, 't'), running: () => false })).toThrow('npm run pack')
  })
  it('keeps the install when the copy fails', () => {
    const { source, target } = setup('v1')
    expect(() => installStable({ source, target, running: () => false, ops: { copy: fail, rename: renameSync } })).toThrow('falha injetada')
    expect(version(target)).toBe('v1')
  })
  it('rolls back when the second rename fails', () => {
    const { source, target } = setup('v1')
    const rename = (from, to) => { if (from === `${target}.new`) fail(); renameSync(from, to) }
    expect(() => installStable({ source, target, running: () => false, ops: { copy: cpSync, rename } })).toThrow('falha injetada')
    expect(version(target)).toBe('v1')
    expect(existsSync(`${target}.old`)).toBe(false)
  })
  it('keeps .old when the rollback fails too, and the next run restores it before copying', () => {
    const { source, target } = setup('v1')
    const rename = (from, to) => { if (to === target) fail(); renameSync(from, to) }
    expect(() => installStable({ source, target, running: () => false, ops: { copy: cpSync, rename } })).toThrow('falha injetada')
    expect(existsSync(target)).toBe(false)
    expect(version(`${target}.old`)).toBe('v1')
    // Next run: the copy fails, but the previous install was already restored from .old.
    expect(() => installStable({ source, target, running: () => false, ops: { copy: fail, rename: renameSync } })).toThrow('falha injetada')
    expect(version(target)).toBe('v1')
    installStable({ source, target, running: () => false })
    expect(version(target)).toBe('v2')
  })
})
