import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import path from 'node:path'

// GT1 (§6.4 §25): the only way the components' Git capability runs git. Closed argv built by the main, never a
// shell, an absolute executable found on PATH (never the repository's own folder), a minimal environment and the
// read-isolated profile: no system/global config, no pager, no prompt, no fsmonitor, no external diff or textconv
// (the callers pass the flags), no implicit network (lazy fetch and every transport off), no optional locks.
export type GitFailureReason = 'missing' | 'timeout' | 'overflow' | 'aborted' | 'failed' | 'untrusted'
export class GitFailure extends Error {
  constructor(readonly reason: GitFailureReason) { super(`git_${reason}`) }
}
export type GitOutput = { code: number, stdout: Buffer }
// forbid: folders the executable must not live in (the workspace cwd and the bound repository root). A git found
// there through PATH is refused (GitFailure 'untrusted'), compared by canonical path.
export type GitRunOptions = { deadline: number, maxBytes: number, signal?: AbortSignal, forbid?: readonly string[] }
const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
export function within(base: string, target: string) {
  const rel = path.relative(canonical(base), canonical(target))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// Kept from the parent environment (case-insensitive); everything else, every GIT_* included, is dropped.
// PROGRAMDATA is left out on purpose: Git for Windows reads %PROGRAMDATA%\Git\config as an extra system file.
const KEEP = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'COMSPEC', 'PATHEXT', 'TZ', 'USER', 'USERNAME', 'LOGNAME'])
export function gitEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string' && KEEP.has(key.toUpperCase())) env[key] = value
  }
  // Git for Windows understands /dev/null, unlike Node's Win32 device path.
  return Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: '', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ASKPASS: '', SSH_ASKPASS: ''
  })
}
// Global options of every call: command-line config wins over the repository's local config. `git diff` would refresh and
// rewrite the index even with GIT_OPTIONAL_LOCKS=0, running post-index-change (from the hooks folder or, since git 2.54,
// from hook.<name>.command, which core.hooksPath does not cover): autoRefreshIndex=false stops the write itself.
export const GIT_PREFIX = Object.freeze([
  '--no-pager', '--literal-pathspecs',
  '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'submodule.recurse=false',
  '-c', `core.hooksPath=${devNull}`, '-c', 'diff.autoRefreshIndex=false',
  '-c', 'log.showSignature=false', '-c', 'color.ui=false'
])

// libuv searches the child's cwd before PATH on Windows, so `execFile('git')` inside a repository that carries a
// git.exe would run it. The executable is resolved once, from absolute PATH entries only.
export function findGit(envPath: string, platform: NodeJS.Platform = process.platform, isFile = (file: string) => { try { return statSync(file).isFile() } catch { return false } }): string | null {
  const name = platform === 'win32' ? 'git.exe' : 'git'
  const separator = platform === 'win32' ? ';' : ':'
  const absolute = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute
  for (const entry of envPath.split(separator)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!dir || !absolute(dir)) continue
    const candidate = (platform === 'win32' ? path.win32 : path.posix).join(dir, name)
    if (isFile(candidate)) return candidate
  }
  return null
}

type Shared = { promise: Promise<unknown>, controller: AbortController, users: number }
export class GitExecutor {
  private executable: Promise<string | null> | undefined
  private inflight = new Map<string, Shared>()
  constructor(private options: { git?: () => string | null, env?: () => Record<string, string> } = {}) {}
  // The canonical path of the executable (links and junctions resolved), found once.
  private resolve() {
    if (this.executable === undefined) {
      const found = this.options.git ? this.options.git() : findGit(process.env.PATH ?? '')
      this.executable = found ? realpath(found).catch(() => null) : Promise.resolve(null)
    }
    return this.executable
  }
  // Non-zero exits are returned (callers decide what an exit means); everything else is a GitFailure.
  async run(cwd: string, args: readonly string[], options: GitRunOptions): Promise<GitOutput> {
    const git = await this.resolve()
    if (!git) throw new GitFailure('missing')
    for (const folder of options.forbid ?? []) {
      let base: string
      try { base = await realpath(folder) } catch { base = path.resolve(folder) }
      if (within(base, git)) throw new GitFailure('untrusted')
    }
    const timeout = options.deadline - Date.now()
    if (timeout <= 0) throw new GitFailure('timeout')
    if (options.signal?.aborted) throw new GitFailure('aborted')
    const env = this.options.env ? this.options.env() : gitEnvironment()
    return new Promise((resolve, reject) => {
      execFile(git, [...GIT_PREFIX, ...args], { cwd, shell: false, timeout, maxBuffer: options.maxBytes, env, windowsHide: true, signal: options.signal, encoding: 'buffer' }, (error, stdout) => {
        if (!error) return resolve({ code: 0, stdout })
        const failure = error as NodeJS.ErrnoException & { killed?: boolean, code?: unknown }
        if (failure.name === 'AbortError' || options.signal?.aborted) return reject(new GitFailure('aborted'))
        if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new GitFailure('overflow'))
        if (failure.code === 'ENOENT') return reject(new GitFailure('missing'))
        if (failure.killed) return reject(new GitFailure('timeout'))
        if (typeof failure.code === 'number') return resolve({ code: failure.code, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0) })
        reject(new GitFailure('failed'))
      })
    })
  }
  // Identical queries in flight share one execution. Each caller keeps its own cancellation; the shared work is
  // aborted only when its last caller leaves.
  shared<T>(key: string, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new GitFailure('aborted'))
    let entry = this.inflight.get(key)
    if (!entry) {
      const controller = new AbortController()
      const created: Shared = { controller, users: 0, promise: Promise.resolve() }
      created.promise = work(controller.signal).finally(() => { if (this.inflight.get(key) === created) this.inflight.delete(key) })
      // The shared promise may reject after every caller left; never an unhandled rejection.
      created.promise.catch(() => {})
      this.inflight.set(key, created)
      entry = created
    }
    const current = entry
    current.users++
    return new Promise<T>((resolve, reject) => {
      let done = false
      const leave = () => {
        if (done) return
        done = true
        signal?.removeEventListener('abort', onAbort)
        if (--current.users === 0 && this.inflight.get(key) === current) {
          this.inflight.delete(key)
          current.controller.abort()
        }
      }
      const onAbort = () => { leave(); reject(new GitFailure('aborted')) }
      signal?.addEventListener('abort', onAbort, { once: true })
      current.promise.then(value => { if (!done) { done = true; signal?.removeEventListener('abort', onAbort); current.users--; resolve(value as T) } },
        error => { if (!done) { done = true; signal?.removeEventListener('abort', onAbort); current.users--; reject(error) } })
    })
  }
  get pending() { return this.inflight.size }
}
