import { watch as fsWatch } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { ComponentGitWatchState } from '../../../packages/protocol/components'
import type { ComponentGit, Repo } from './git'
import { within } from './git-exec'

// GT2 (§6.4 §25.11): one watch per worktree, shared by every card instance that wants it (a visible card, subscribed
// to 'git', with the grant; the router decides). The watch only says "something changed": the hub reads the status
// revision (the shared status computation of ComponentGit) and tells each user only when it changed. Budget: at most
// one reading (so one event) per second per repository; a burst that keeps it reading back to back for `storm` ms
// ends the watch (watching=false, manual mode). A watcher error ends it too. The next want() for that cwd tries again.
export type GitWatcher = { close(): void }
export type GitWatchFactory = (target: string, recursive: boolean, listener: (filename: string | null) => void, failed: () => void) => GitWatcher
const nodeWatch: GitWatchFactory = (target, recursive, listener, failed) => {
  // ReadDirectoryChangesW on Windows, FSEvents on macOS: the OS watches the tree; Node walks nothing there.
  const watcher = fsWatch(target, { recursive, persistent: false }, (_event, filename) => listener(filename === null ? null : filename.toString()))
  watcher.on('error', failed)
  return watcher
}
const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
// Events inside a node_modules folder of the work tree never wake the watch (they are almost always ignored; a
// tracked node_modules shows on the next other change, focus or manual refresh).
const quiet = (filename: string | null) => filename !== null && filename.split(/[\\/]/).some(segment => segment.toLowerCase() === 'node_modules')
// A watch target is used only when it is a real folder (not a link or junction) whose canonical path stays inside the
// already validated folder it belongs to.
async function realFolder(target: string, base: string) {
  try {
    const info = await lstat(target)
    return info.isDirectory() && !info.isSymbolicLink() && within(base, await realpath(target))
  } catch {
    return false
  }
}
export const GIT_WATCH_REPOS = 16
export const GIT_WATCH_RESOLVING = 4

type Entry = {
  key: string, root: string, users: Set<string>, watchers: GitWatcher[], revision: string | null, failed: boolean, closed: boolean
  timer?: ReturnType<typeof setTimeout>, reading: boolean, again: boolean, controller: AbortController
  pendingSince?: number, lastRead: number, busySince?: number
}
type Sub = { cwd: string | null, key: string | null, token: number, pending: boolean, state: ComponentGitWatchState, controller?: AbortController }
export type GitWatchOptions = {
  git: Pick<ComponentGit, 'binding' | 'revision'>, notify: (instance: string) => void, watch?: GitWatchFactory
  // delay: quiet period before a reading; gap: minimum time between readings; storm: continuous reading that ends it.
  delay?: number, gap?: number, storm?: number
}
export class GitWatchHub {
  private subs = new Map<string, Sub>()
  private repos = new Map<string, Entry>()
  private resolving = 0
  private queue: (() => void)[] = []
  constructor(private deps: GitWatchOptions) {}
  state(instance: string): ComponentGitWatchState {
    return this.subs.get(instance)?.state ?? { revision: null, watching: false }
  }
  // cwd: the cwd the instance's queries use now (its binding), or null when it no longer wants a watch.
  async want(instance: string, cwd: string | null) {
    let sub = this.subs.get(instance)
    if (sub && sub.cwd === cwd && (sub.pending || sub.state.watching)) return
    if (!sub) {
      if (cwd === null) return
      sub = { cwd: null, key: null, token: 0, pending: false, state: { revision: null, watching: false } }
      this.subs.set(instance, sub)
    }
    const token = ++sub.token
    // The previous watch is released and its state cleared before anything else is said about the new one.
    this.leave(instance, sub)
    sub.controller?.abort()
    sub.controller = undefined
    sub.state = { revision: null, watching: false }
    sub.cwd = cwd
    if (cwd === null) { sub.pending = false; this.subs.delete(instance); return }
    sub.pending = true
    const controller = new AbortController()
    sub.controller = controller
    const current = () => this.subs.get(instance) === sub && sub.token === token && !controller.signal.aborted
    let repo: Repo | undefined
    try {
      await this.slot(controller.signal)
      try {
        if (current()) repo = await this.deps.git.binding(cwd, controller.signal)
      } finally {
        this.release()
      }
    } catch {
      repo = undefined
    }
    if (!current()) return
    sub.pending = false
    sub.controller = undefined
    if (!repo) { this.set(instance, sub, { revision: null, watching: false }); return }
    let entry = this.repos.get(repo.worktreeId)
    if (!entry) {
      if (this.repos.size >= GIT_WATCH_REPOS) { this.set(instance, sub, { revision: null, watching: false }); return }
      entry = this.open(repo)
    }
    entry.users.add(instance)
    sub.key = entry.key
    this.set(instance, sub, { revision: entry.revision, watching: !entry.failed })
  }
  // At most GIT_WATCH_RESOLVING bindings resolved at once; a cancelled waiter leaves the queue.
  private slot(signal: AbortSignal) {
    if (this.resolving < GIT_WATCH_RESOLVING) { this.resolving++; return Promise.resolve() }
    return new Promise<void>((resolve, reject) => {
      const go = () => { signal.removeEventListener('abort', cancel); this.resolving++; resolve() }
      const cancel = () => { this.queue = this.queue.filter(each => each !== go); reject(new Error('aborted')) }
      if (signal.aborted) return reject(new Error('aborted'))
      signal.addEventListener('abort', cancel, { once: true })
      this.queue.push(go)
    })
  }
  private release() {
    this.resolving--
    this.queue.shift()?.()
  }
  private set(instance: string, sub: Sub, state: ComponentGitWatchState) {
    if (sub.state.revision === state.revision && sub.state.watching === state.watching) return
    sub.state = state
    this.deps.notify(instance)
  }
  private leave(instance: string, sub: Sub) {
    const entry = sub.key === null ? undefined : this.repos.get(sub.key)
    sub.key = null
    if (!entry || !entry.users.delete(instance) || entry.users.size) return
    this.shut(entry)
    this.repos.delete(entry.key)
  }
  // The work tree recursively (it contains .git in a plain repository); a linked worktree's git dir and its common
  // dir (packed-refs, HEADs) and the shared refs, which live outside the work tree. The index is replaced by rename
  // (index.lock → index): a folder watch sees it. Each target is checked by realFolder before it is watched.
  private open(repo: Repo) {
    const entry: Entry = { key: repo.worktreeId, root: repo.root, users: new Set(), watchers: [], revision: null, failed: false, closed: false, reading: false, again: false, controller: new AbortController(), lastRead: 0 }
    this.repos.set(entry.key, entry)
    void this.attach(entry, repo)
    return entry
  }
  private async attach(entry: Entry, repo: Repo) {
    const watch = this.deps.watch ?? nodeWatch
    const failed = () => this.fail(entry)
    const targets: [string, boolean, string, boolean][] = [[repo.root, true, repo.root, true]]
    if (!within(repo.root, repo.gitDir)) targets.push([repo.gitDir, false, repo.gitDir, false])
    if (!within(repo.root, repo.commonDir) && !same(repo.gitDir, repo.commonDir)) {
      targets.push([repo.commonDir, false, repo.commonDir, false])
      targets.push([path.join(repo.commonDir, 'refs'), true, repo.commonDir, false])
    }
    try {
      for (const [target, recursive, base, tree] of targets) {
        const ok = await realFolder(target, base)
        if (entry.closed) return
        // The work tree itself must be watchable; a git dir target that fails the check is only skipped.
        if (!ok) { if (tree) throw new Error('unwatchable'); continue }
        entry.watchers.push(watch(target, recursive, filename => { if (!tree || !quiet(filename)) this.schedule(entry) }, failed))
      }
    } catch {
      this.fail(entry)
      return
    }
    void this.read(entry)
  }
  private schedule(entry: Entry) {
    if (entry.failed || entry.closed) return
    const now = Date.now()
    const delay = this.deps.delay ?? 300
    const gap = this.deps.gap ?? 1000
    entry.pendingSince ??= now
    // Quiet period, but never later than one gap after the first pending event and never sooner than one gap after
    // the last reading.
    const at = Math.max(Math.min(now + delay, entry.pendingSince + gap), entry.lastRead + gap)
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => { void this.read(entry) }, Math.max(0, at - now))
  }
  private async read(entry: Entry) {
    if (entry.failed || entry.closed) return
    if (entry.reading) { entry.again = true; return }
    const now = Date.now()
    const gap = this.deps.gap ?? 1000
    const delay = this.deps.delay ?? 300
    // Back to back readings (each one triggered within a gap and a quiet period of the previous) are a burst.
    if (entry.lastRead && now - entry.lastRead <= gap + delay + 250) entry.busySince ??= entry.lastRead
    else entry.busySince = undefined
    if (entry.busySince !== undefined && now - entry.busySince >= (this.deps.storm ?? 30000)) { this.fail(entry); return }
    entry.pendingSince = undefined
    entry.lastRead = now
    entry.reading = true
    let revision: string | null
    try { revision = await this.deps.git.revision(entry.root, entry.controller.signal) } catch { revision = null }
    entry.reading = false
    if (entry.failed || entry.closed) return
    if (entry.again) { entry.again = false; this.schedule(entry) }
    if (revision === entry.revision) return
    entry.revision = revision
    for (const instance of entry.users) {
      const sub = this.subs.get(instance)
      if (sub && sub.key === entry.key) this.set(instance, sub, { revision, watching: true })
    }
  }
  private fail(entry: Entry) {
    if (entry.failed) return
    entry.failed = true
    this.shut(entry)
    if (this.repos.get(entry.key) === entry) this.repos.delete(entry.key)
    for (const instance of entry.users) {
      const sub = this.subs.get(instance)
      if (!sub || sub.key !== entry.key) continue
      sub.key = null
      this.set(instance, sub, { revision: entry.revision, watching: false })
    }
    entry.users.clear()
  }
  private shut(entry: Entry) {
    entry.closed = true
    clearTimeout(entry.timer)
    entry.controller.abort()
    for (const watcher of entry.watchers.splice(0)) { try { watcher.close() } catch { /* already closed */ } }
  }
  get watching() { return this.repos.size }
  get pending() { return this.resolving + this.queue.length }
  close() {
    for (const sub of this.subs.values()) sub.controller?.abort()
    for (const entry of this.repos.values()) this.shut(entry)
    this.repos.clear()
    this.subs.clear()
  }
}
