import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UsageErrorCode } from './types'

// One supervised CLI run: no shell, fixed arguments, an empty temporary cwd removed at the end, a minimal
// environment, stderr discarded, a stdout ceiling, a total timeout and the whole tree ended (taskkill /T /F).

export const MAX_STDOUT = 1024 * 1024

/** Line exchange: the script sends JSON lines and waits for parsed JSON lines that match. */
export interface LineIO {
  send(message: unknown): void
  next(match: (message: unknown) => boolean): Promise<unknown>
}

export interface RunSpec {
  exe: string
  args: string[]
  /** Extra variables on top of the minimal environment (a provider's own, e.g. CODEX_SQLITE_HOME). */
  env?: Record<string, string>
  timeoutMs: number
  maxBytes?: number
  /** Present: line mode, the run ends when the script resolves. Absent: document mode, stdout until exit. */
  script?: (io: LineIO) => Promise<unknown>
}

export type RunOutcome = { ok: true; value?: unknown; stdout?: string } | { ok: false; error: Exclude<UsageErrorCode, 'invalid_output' | 'not_signed_in'> }
export type Runner = (spec: RunSpec) => Promise<RunOutcome>

const ALLOWED = ['PATH', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'SSH_AUTH_SOCK']
const FORBIDDEN = /^(STCORE_|MAESTRI_|CLAUDE|CODEX_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i
const EXTRA_ALLOWED = new Set(['CODEX_SQLITE_HOME'])

/** The minimal environment, by allow list (names matched case-insensitively, as Windows does). */
export function minimalEnv(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase()
    if (value !== undefined && ALLOWED.includes(upper) && !FORBIDDEN.test(upper)) env[upper === 'PATH' ? 'PATH' : name] = value
  }
  if (env.USERPROFILE) env.HOME = env.USERPROFILE
  env.LANG ??= 'en_US.UTF-8'
  env.TERM = 'dumb'
  env.NO_COLOR = '1'
  for (const [name, value] of Object.entries(extra)) {
    if (FORBIDDEN.test(name) && !EXTRA_ALLOWED.has(name.toUpperCase())) throw new Error(`usage_env_forbidden:${name}`)
    env[name] = value
  }
  return env
}

function killTree(pid: number | undefined) {
  if (pid === undefined) return
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    try { spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}) } catch { /* already gone */ }
  } else {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
}

export const runCli: Runner = spec => new Promise<RunOutcome>(resolve => {
  const cwd = mkdtempSync(join(tmpdir(), 'stcore-usage-'))
  const max = spec.maxBytes ?? MAX_STDOUT
  let settled = false, bytes = 0, stdout = '', pending = ''
  const waiters: Array<{ match: (m: unknown) => boolean; resolve: (m: unknown) => void }> = []
  const seen: unknown[] = []
  let child: ReturnType<typeof spawn>
  const finish = (outcome: RunOutcome) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    killTree(child?.pid)
    setTimeout(() => { try { rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* left for the OS temp cleanup */ } }, 300)
    resolve(outcome)
  }
  const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), spec.timeoutMs)
  try {
    child = spawn(spec.exe, spec.args, { cwd, env: minimalEnv(process.env, spec.env), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  } catch {
    finish({ ok: false, error: 'spawn_failed' })
    return
  }
  child.on('error', () => finish({ ok: false, error: 'spawn_failed' }))
  child.stdin?.on('error', () => {})
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    bytes += Buffer.byteLength(chunk)
    if (bytes > max) return finish({ ok: false, error: 'output_too_large' })
    if (!spec.script) { stdout += chunk; return }
    pending += chunk
    let index: number
    while ((index = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, index).trim()
      pending = pending.slice(index + 1)
      if (!line) continue
      let message: unknown
      try { message = JSON.parse(line) } catch { continue }
      const waiter = waiters.findIndex(w => w.match(message))
      if (waiter >= 0) waiters.splice(waiter, 1)[0].resolve(message)
      else seen.push(message)
    }
  })
  child.on('close', code => {
    if (spec.script) return finish({ ok: false, error: 'exit_failed' })
    if (code !== 0 && !stdout.trim()) return finish({ ok: false, error: 'exit_failed' })
    finish({ ok: true, stdout })
  })
  if (spec.script) {
    const io: LineIO = {
      send: message => { child.stdin?.write(JSON.stringify(message) + '\n') },
      next: match => new Promise(res => {
        const index = seen.findIndex(match)
        if (index >= 0) res(seen.splice(index, 1)[0])
        else waiters.push({ match, resolve: res })
      }),
    }
    spec.script(io).then(value => finish({ ok: true, value }), () => finish({ ok: false, error: 'exit_failed' }))
  } else {
    child.stdin?.end()
  }
})
