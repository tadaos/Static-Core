import { describe, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { claudeHookSettings, codexHookArgs, dispatcherCommand } from './settings'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchHook, hookCredentials, NEUTRAL, type RpcCall } from './dispatch'
import { runHook } from './run'

const COMMAND = '"C:\\Program Files\\staticCore\\stcore.exe" hook'
const env = { STCORE_PIPE: '\\\\.\\pipe\\stcore-dev-1', STCORE_SESSION: '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70', STCORE_GENERATION: '3', STCORE_TOKEN: 'ab'.repeat(32) }
function recorder(fail?: Error) {
  const calls: unknown[][] = []
  const rpcCall = (async (...args: unknown[]) => { calls.push(args); if (fail) throw fail; return {} }) as RpcCall
  return { calls, rpcCall }
}

describe('hook configuration', () => {
  it('builds Claude --settings hooks for the three events', () => {
    const settings = claudeHookSettings(COMMAND)
    expect(Object.keys(settings.hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop'])
    expect(settings.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: COMMAND + ' Stop', timeout: 3 }] }])
  })
  it('turns off the grayed-out prompt suggestion that the readiness detector would read as typed input', () => {
    expect(claudeHookSettings(COMMAND).promptSuggestionEnabled).toBe(false)
  })
  it('pre-approves only the stcore subcommands the user allowed, for Bash and PowerShell, never hook', () => {
    const allow = claudeHookSettings(COMMAND).permissions.allow
    expect(allow).toHaveLength(16)
    for (const sub of ['list', 'send', 'ask', 'reply', 'status', 'cancel', 'note', 'role']) {
      expect(allow).toContain(`Bash(stcore ${sub} *)`)
      expect(allow).toContain(`PowerShell(stcore ${sub} *)`)
    }
    expect(allow.some(rule => /hook|pause|resume|check/.test(rule))).toBe(false)
    // Every rule names stcore followed by a subcommand and a trailing wildcard; nothing else can match.
    for (const rule of allow) expect(rule).toMatch(/^(Bash|PowerShell)\(stcore [a-z]+ \*\)$/)
  })
  it('serializes Codex -c hooks with quotes and backslashes escaped as TOML strings', () => {
    const args = codexHookArgs(COMMAND)
    expect(args).toHaveLength(6)
    expect(args.filter((_, i) => i % 2 === 0)).toEqual(['-c', '-c', '-c'])
    expect(args[5]).toBe('hooks.Stop=[{hooks=[{type="command",command="\\"C:\\\\Program Files\\\\staticCore\\\\stcore.exe\\" hook Stop",timeout=3}]}]')
  })
  it('refuses commands that could break the configuration line', () => {
    for (const bad of ['', 'a\nb', 'a\rb', 'a\0b']) {
      expect(() => claudeHookSettings(bad)).toThrow('inválido')
      expect(() => codexHookArgs(bad)).toThrow('inválido')
    }
  })
})

describe('hook dispatcher', () => {
  it('answers neutral without reading stdin or calling the app when the session has no credentials', async () => {
    const { calls, rpcCall } = recorder()
    let read = false
    const outcome = await dispatchHook({ event: 'Stop', env: { PATH: 'x' }, readStdin: async () => { read = true; return '{}' }, rpcCall })
    expect(outcome).toEqual({ stdout: NEUTRAL, delivered: false })
    expect(read).toBe(false); expect(calls).toEqual([])
  })
  it('rejects malformed credentials', () => {
    expect(hookCredentials(env)).toEqual({ pipe: env.STCORE_PIPE, sessionId: env.STCORE_SESSION, generation: 3, token: env.STCORE_TOKEN })
    for (const [key, value] of [['STCORE_PIPE', 'C:\\tmp\\x'], ['STCORE_SESSION', 'abc'], ['STCORE_GENERATION', '-1'], ['STCORE_TOKEN', 'short']]) expect(hookCredentials({ ...env, [key]: value })).toBe(null)
  })
  it('forwards the event and payload with the session credentials', async () => {
    const { calls, rpcCall } = recorder()
    const payload = { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'ação 🙂', turn_id: 't1' }
    expect(await dispatchHook({ event: 'UserPromptSubmit', env, readStdin: async () => JSON.stringify(payload), rpcCall })).toEqual({ stdout: NEUTRAL, delivered: true })
    expect(calls).toEqual([[hookCredentials(env), 'hook.event', { event: 'UserPromptSubmit', payload }, { timeoutMs: 1500 }]])
  })
  const failures: [string, string, string, Error?][] = [
    ['unknown event', 'PreToolUse', '{}'],
    ['invalid JSON', 'Stop', 'not json'],
    ['non-object payload', 'Stop', '[1]'],
    ['event name mismatch', 'Stop', '{"hook_event_name":"UserPromptSubmit"}'],
    ['oversized payload', 'Stop', JSON.stringify({ x: 'a'.repeat(200000) })],
    ['app unreachable', 'Stop', '{}', new Error('ENOENT')],
  ]
  for (const [label, event, stdin, fail] of failures) it(`stays neutral: ${label}`, async () => {
    const { rpcCall } = recorder(fail)
    const outcome = await dispatchHook({ event, env, readStdin: async () => stdin, rpcCall })
    expect(outcome.stdout).toBe(NEUTRAL)
    expect(outcome.delivered).toBe(false)
    expect(outcome.error).toBeTruthy()
  })
})

describe('hook process wrapper', () => {
  const streams = () => { const stdin = new PassThrough(), out: string[] = [], err: string[] = []; return { stdin, out, err, stdout: { write: (t: string) => out.push(t) }, stderr: { write: (t: string) => err.push(t) } } }
  it('prints exactly the neutral JSON once and nothing from the payload', async () => {
    const s = streams(), { rpcCall } = recorder(new Error('pipe down'))
    s.stdin.end(JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'segredo do usuário' }))
    await runHook('Stop', rpcCall, { ...s, env })
    expect(s.out).toEqual([NEUTRAL])
    expect(s.err.join('')).toBe('stcore hook: rpc_failed\n')
  })
  it('still answers neutral by the deadline when stdin never closes', async () => {
    const s = streams(), { calls, rpcCall } = recorder()
    const started = Date.now()
    await runHook('Stop', rpcCall, { ...s, env, deadlineMs: 300 })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(s.out).toEqual([NEUTRAL]); expect(calls).toEqual([])
    expect(s.err.join('')).toContain('deadline')
  })
  it('stays silent on stderr for sessions that are not ours', async () => {
    const s = streams(), { rpcCall } = recorder()
    s.stdin.end('{}')
    await runHook('Stop', rpcCall, { ...s, env: {} })
    expect(s.out).toEqual([NEUTRAL]); expect(s.err).toEqual([])
  })
})

describe('dispatcher command per platform', () => {
  it.skipIf(process.platform !== 'win32')('runs through PowerShell with spaces and $ in the path, receiving the event', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stcore hook $x ')), script = join(dir, 'index.cjs')
    writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))")
    const args = codexHookArgs(dispatcherCommand(process.execPath, script, 'powershell'))
    const command = JSON.parse(/command=("(?:\\.|[^"\\])*")/.exec(args[5])![1])
    expect(command.startsWith('powershell.exe ')).toBe(true)
    const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' })
    expect(JSON.parse(out)).toEqual(['hook', 'Stop'])
  })
  it.skipIf(process.platform === 'win32')('runs the quoted command through a POSIX shell without expanding path characters', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stcore hook $x `literal` ')), script = join(dir, 'index.cjs')
    writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
    const args = codexHookArgs(dispatcherCommand(process.execPath, script))
    const command = JSON.parse(/command=("(?:\\.|[^"\\])*")/.exec(args[5])![1])
    expect(JSON.parse(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }))).toEqual(['hook', 'Stop'])
  })
  it.each(['win32', 'linux', 'darwin'])('selects the hook command by platform (%s), independent of provider shell', platform => {
    vi.stubGlobal('process', { ...process, platform })
    try {
      for (const shell of ['bash', 'powershell'] as const) {
        const command = dispatcherCommand('/node path/node', '/cli path/index.cjs', shell)
        if (platform === 'win32') {
          expect(command).toMatch(/^powershell.exe .* -EncodedCommand /)
          expect(Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')).toBe("& '/node path/node' '/cli path/index.cjs' hook")
        } else expect(command).toBe('"/node path/node" "/cli path/index.cjs" hook')
      }
    } finally { vi.unstubAllGlobals() }
  })
  it('refuses quotes or control characters', () => {
    for (const bad of ["C:\\it's\\node.exe", 'C:\\a"b\\node.exe', 'C:\\a\nb']) expect(() => dispatcherCommand(bad, 'C:\\c.cjs', 'powershell')).toThrow('inválido')
  })
})
