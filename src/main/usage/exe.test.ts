import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { codexPackageDirs, parseVersion, resolveExe, VersionCache, type StatFile } from './exe'
import { minimalEnv } from './run'

const files = (paths: Record<string, number>): StatFile => path => path in paths ? { mtimeMs: paths[path], isFile: () => true } : null

describe('resolveExe', () => {
  const env = { Path: 'C:\\npm;C:\\tools', USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }
  it('never takes .cmd, .bat or .ps1; finds the .exe in the PATH or the usual folders', () => {
    expect(resolveExe('codex', { env, stat: files({ [join('C:\\npm', 'codex.cmd')]: 1, [join('C:\\npm', 'codex.ps1')]: 1 }) })).toBeNull()
    expect(resolveExe('claude', { env, stat: files({ [join('C:\\Users\\u', '.local', 'bin', 'claude.exe')]: 7 }) })).toEqual({ path: join('C:\\Users\\u', '.local', 'bin', 'claude.exe'), mtimeMs: 7 })
    expect(resolveExe('agy', { env, stat: files({ [join('C:\\tools', 'agy.com')]: 2 }) })?.path).toBe(join('C:\\tools', 'agy.com'))
  })
  it('finds the Codex .exe inside its npm package', () => {
    const dir = codexPackageDirs(env)[0]
    expect(dir).toContain(join('@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin'))
    expect(resolveExe('codex', { env, extraDirs: [dir], stat: files({ [join(dir, 'codex.exe')]: 3 }) })?.path).toBe(join(dir, 'codex.exe'))
  })
})

describe('versions', () => {
  it('parses the version token and runs --version again only when the mtime changes', async () => {
    expect(parseVersion('2.1.322 (Claude Code)')).toBe('2.1.322')
    expect(parseVersion('codex-cli 0.167.1')).toBe('0.167.1')
    expect(parseVersion('nothing')).toBeUndefined()
    const cache = new VersionCache()
    let calls = 0
    const fetch = async () => { calls++; return `1.${calls}` }
    expect(await cache.get({ path: 'a', mtimeMs: 1 }, fetch)).toBe('1.1')
    expect(await cache.get({ path: 'a', mtimeMs: 1 }, fetch)).toBe('1.1')
    expect(await cache.get({ path: 'a', mtimeMs: 2 }, fetch)).toBe('1.2')
    expect(calls).toBe(2)
  })
})

describe('minimalEnv', () => {
  it('keeps the allow list only; drops STCORE_*, MAESTRI_*, CLAUDE*, CODEX_*, ELECTRON_RUN_AS_NODE, NODE_OPTIONS and the rest', () => {
    const env = minimalEnv({ Path: 'C:\\x', USERPROFILE: 'C:\\Users\\u', SystemRoot: 'C:\\Windows', STCORE_SESSION: 's', MAESTRI_TOKEN: 't', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: 'c', CODEX_HOME: 'h', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 'g' })
    expect(env).toEqual({ PATH: 'C:\\x', USERPROFILE: 'C:\\Users\\u', HOME: 'C:\\Users\\u', SystemRoot: 'C:\\Windows', LANG: 'en_US.UTF-8', TERM: 'dumb', NO_COLOR: '1' })
  })
  it('accepts CODEX_SQLITE_HOME from a provider and refuses other forbidden extras', () => {
    expect(minimalEnv({}, { CODEX_SQLITE_HOME: 'C:\\s' }).CODEX_SQLITE_HOME).toBe('C:\\s')
    expect(() => minimalEnv({}, { STCORE_X: '1' })).toThrow('usage_env_forbidden')
    expect(() => minimalEnv({}, { CODEX_HOME: '1' })).toThrow('usage_env_forbidden')
  })
})
