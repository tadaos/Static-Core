import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { detectClaudeVersion, prepareClaudeLaunch, releaseClaudeLaunch } from './claude-launch'
import { claudeHookSettings } from '../hooks/settings'
import { primerText } from './primer'

const DISPATCHER = '"C:\\Program Files\\staticCore\\stcore.exe" hook'
const roots: string[] = []
const runtime = () => { const root = mkdtempSync(join(tmpdir(), 'stcore launch ')); roots.push(root); return root }
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
const input = (runtimeDir: string, over: Record<string, unknown> = {}) => ({ sessionId: randomUUID(), cwd: 'C:\\projeto com espaço', dispatcherCommand: DISPATCHER, runtimeDir, ...over })
// Node stands in for the binary; "--" keeps the appended --version away from Node itself.
const fake = (script: string) => ({ file: process.execPath, args: ['-e', script, '--'] })

describe('prepareClaudeLaunch', () => {
  it('fixes the provider id, points --settings at a per-session file and keeps the cwd out of the arguments', async () => {
    const root = runtime(), launch = await prepareClaudeLaunch(input(root), async () => '2.1.305')
    expect(launch.version).toBe('2.1.305')
    expect(launch.providerId).toMatch(/^[0-9a-f-]{36}$/)
    // L4.1: the measured version stays the running one for the whole session.
    expect(launch.env).toEqual({ DISABLE_AUTOUPDATER: '1' })
    expect(launch.args).toEqual(['--session-id', launch.providerId, '--settings', join(launch.directory, 'settings.json'), '--append-system-prompt-file', join(launch.directory, 'instructions.md')])
    expect(JSON.parse(readFileSync(launch.args[3], 'utf8'))).toEqual(claudeHookSettings(DISPATCHER))
    expect(launch.directory.startsWith(join(root, 'claude'))).toBe(true)
    expect(launch.args.join(' ')).not.toMatch(/--cwd|--add-dir|-C\b|permission|dangerously/)
  })
  it('writes the environment primer, then the role verbatim, for --append-system-prompt-file', async () => {
    const role = '# Revisor\nRevise sem editar arquivos. Ação 🙂 & "aspas" | %PATH%\n'
    const launch = await prepareClaudeLaunch(input(runtime(), { roleText: role }), async () => null)
    expect(launch.args.slice(4)).toEqual(['--append-system-prompt-file', join(launch.directory, 'instructions.md')])
    expect(readFileSync(launch.args[5], 'utf8')).toBe(primerText('claude') + '\n\n' + role)
    expect(launch.version).toBe(null)
  })
  it('primes every session about staticCore and the stcore commands, with or without a role', async () => {
    const launch = await prepareClaudeLaunch(input(runtime()), async () => null)
    const text = readFileSync(launch.args[5], 'utf8')
    expect(text).toBe(primerText('claude'))
    for (const fragment of ['staticCore', 'not Maestri', 'stcore list', 'stcore ask <card>', 'stcore reply <requestId>', 'stcore note read', 'stcore note write <note> <revision>', 'stcore check <card>', 'only by the user']) expect(text).toContain(fragment)
    expect(primerText('codex')).toContain('Codex session')
    expect(primerText('claude').split('\n').length).toBeLessThanOrEqual(15)
  })
  it('gives every session its own provider id and files, and never reuses a session directory', async () => {
    const root = runtime(), first = input(root)
    const a = await prepareClaudeLaunch(first, async () => null), b = await prepareClaudeLaunch(input(root), async () => null)
    expect(a.providerId).not.toBe(b.providerId)
    expect(a.directory).not.toBe(b.directory)
    await expect(prepareClaudeLaunch(first, async () => null)).rejects.toThrow()
  })
  it('validates everything before writing any file', async () => {
    const root = runtime()
    for (const over of [{ sessionId: '..\\..\\escape' }, { sessionId: 'not-a-uuid' }, { runtimeDir: 'relative\\dir' }, { cwd: 'relative' }, { roleText: '' }, { roleText: 'x'.repeat(65537) }, { dispatcherCommand: 'stcore\nhook' }, { resume: '--dangerously-skip-permissions' }, { resume: '' }])
      await expect(prepareClaudeLaunch(input(root, over), async () => null)).rejects.toThrow()
    expect(readdirSync(root)).toEqual([])
  })
  it('continues an earlier conversation with --resume in place of --session-id, keeping hooks and role', async () => {
    const previous = randomUUID(), launch = await prepareClaudeLaunch(input(runtime(), { resume: previous, roleText: 'Revisor' }), async () => null)
    expect(launch.providerId).toBe(previous)
    expect(launch.args.slice(0, 2)).toEqual(['--resume', previous])
    expect(launch.args).not.toContain('--session-id')
    expect(launch.args).toContain('--settings')
    expect(launch.args).toContain('--append-system-prompt-file')
  })
  it('launches without hooks when no dispatcher command exists yet', async () => {
    const launch = await prepareClaudeLaunch(input(runtime(), { dispatcherCommand: null }), async () => null)
    expect(launch.args).toEqual(['--session-id', launch.providerId, '--append-system-prompt-file', join(launch.directory, 'instructions.md')])
    expect(readdirSync(launch.directory)).toEqual(['instructions.md'])
  })
  it('treats a failing version probe as unknown', async () => {
    const launch = await prepareClaudeLaunch(input(runtime()), async () => { throw new Error('boom') })
    expect(launch.version).toBe(null)
  })
  it('releases only the session directory', async () => {
    const root = runtime(), item = input(root), launch = await prepareClaudeLaunch(item, async () => null)
    const other = await prepareClaudeLaunch(input(root), async () => null)
    releaseClaudeLaunch(root, item.sessionId)
    expect(existsSync(launch.directory)).toBe(false)
    expect(existsSync(other.directory)).toBe(true)
    expect(() => releaseClaudeLaunch(root, '..')).toThrow()
  })
  it('removes its session directory when a write fails after the directory exists', async () => {
    for (const failing of ['settings.json', 'instructions.md']) {
      const root = runtime(), item = input(root, { roleText: 'Revisor' })
      const write = ((file: string, ...rest: unknown[]) => { if (String(file).endsWith(failing)) throw new Error('disco cheio'); return (writeFileSync as (...args: unknown[]) => void)(file, ...rest) }) as typeof writeFileSync
      await expect(prepareClaudeLaunch(item, async () => null, write)).rejects.toThrow('disco cheio')
      expect(existsSync(join(root, 'claude', item.sessionId))).toBe(false)
    }
  })
})

describe('detectClaudeVersion', () => {
  it('parses the version line of the binary', async () => {
    expect(await detectClaudeVersion(fake('console.log("2.1.306 (Claude Code)")'))).toBe('2.1.306')
  })
  it('returns null for unexpected output, failure, a hang or a flood', async () => {
    expect(await detectClaudeVersion(fake('console.log("Claude Code 2.1.306 beta")'))).toBe(null)
    expect(await detectClaudeVersion(fake('console.log("2.1.306 (Claude Code)"); process.exit(1)'))).toBe(null)
    expect(await detectClaudeVersion(fake('setTimeout(() => {}, 10000)'), { timeoutMs: 300 })).toBe(null)
    expect(await detectClaudeVersion(fake('process.stdout.write("9".repeat(100000))'))).toBe(null)
    expect(await detectClaudeVersion({ file: 'C:\\nao-existe\\claude.exe', args: [] })).toBe(null)
  })
  it('never runs the .cmd fallback through a shell', async () => {
    expect(await detectClaudeVersion({ file: 'pwsh.exe', args: ['-NoLogo', '-NoProfile', '-Command', "& 'claude.cmd'"] })).toBe(null)
  })
})
