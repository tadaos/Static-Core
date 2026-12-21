import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ComponentBinding, ComponentManifest } from '../../../packages/protocol/components'
import { GitWatchHub, GIT_WATCH_REPOS, type GitWatchFactory } from './git-watch'
import { ComponentGit, type Repo } from './git'
import { ComponentAgents } from './agents'
import { ComponentReadApi, type ComponentDecision, type ComponentGitTerminal } from './api'
import { ComponentRouter } from './router'
import { gitTerminals } from './exposed-view'

const execute = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 })
})
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'stcore-gitw-'))
  roots.push(root)
  const git = async (...args: string[]) => (await execute('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, windowsHide: true, timeout: 10000 })).stdout.trim()
  await git('init', '--initial-branch=main')
  await git('config', 'user.name', 'Fixture')
  await git('config', 'user.email', 'fixture@example.invalid')
  await writeFile(path.join(root, 'a.txt'), 'one\n')
  await git('add', '.')
  await git('commit', '-m', 'base')
  return { root, git }
}
const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
// A fake fs.watch: records each watcher and lets the test fire events and errors.
function fakeWatch() {
  const watchers: { target: string, recursive: boolean, fire: (name: string | null) => void, fail: () => void, closed: boolean }[] = []
  const factory: GitWatchFactory = (target, recursive, listener, failed) => {
    const entry = { target, recursive, fire: listener, fail: failed, closed: false }
    watchers.push(entry)
    return { close: () => { entry.closed = true } }
  }
  return { watchers, factory }
}
// Real folders (watch targets are checked on disk): a plain work tree, and a linked one whose git dir and common dir
// (with refs) live outside it.
async function folders() {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'stcore-gitw-dirs-')))
  roots.push(base)
  const plain = path.join(base, 'plain'), work = path.join(base, 'work'), common = path.join(base, 'common')
  for (const dir of [path.join(plain, '.git'), work, path.join(common, 'refs'), path.join(common, 'worktrees', 'w')]) await mkdir(dir, { recursive: true })
  return { base, plain, work, common, gitDir: path.join(common, 'worktrees', 'w') }
}
let plainRoot = ''
const repo = (over: Partial<Repo> = {}): Repo => ({ root: plainRoot, gitDir: path.join(plainRoot, '.git'), commonDir: path.join(plainRoot, '.git'), repoId: 'a'.repeat(16), worktreeId: 'b'.repeat(16), linked: false, pin: [], ...over })

describe('git watch hub', () => {
  it('shares one watch per worktree, debounces events and notifies only a new revision', async () => {
    const { watchers, factory } = fakeWatch()
    let revision = 'r1'.padEnd(64, '0')
    const reads = vi.fn(async () => revision)
    const notify = vi.fn()
    plainRoot = (await folders()).plain
    const hub = new GitWatchHub({ git: { binding: async () => repo(), revision: reads }, notify, watch: factory, delay: 20, gap: 30 })
    await hub.want('i1', '/r')
    await hub.want('i2', '/r/sub')
    await until(() => watchers.length === 1)
    expect(watchers).toHaveLength(1)
    expect(watchers[0]).toMatchObject({ target: plainRoot, recursive: true })
    await until(() => hub.state('i1').revision === revision && hub.state('i2').revision === revision)
    expect(reads).toHaveBeenCalledTimes(1)
    notify.mockClear()
    watchers[0].fire('a.txt')
    watchers[0].fire('b.txt')
    watchers[0].fire('.git/index')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(reads).toHaveBeenCalledTimes(2)
    expect(notify).not.toHaveBeenCalled()
    revision = 'r2'.padEnd(64, '0')
    watchers[0].fire('node_modules/x/index.js')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(reads).toHaveBeenCalledTimes(2)
    watchers[0].fire('a.txt')
    await until(() => hub.state('i1').revision === revision)
    expect(notify.mock.calls.map(call => call[0]).sort()).toEqual(['i1', 'i2'])
    await hub.want('i1', null)
    expect(watchers[0].closed).toBe(false)
    await hub.want('i2', null)
    expect(watchers[0].closed).toBe(true)
    expect(hub.watching).toBe(0)
    expect(hub.state('i1')).toEqual({ revision: null, watching: false })
  })
  it('watches a linked worktree\'s git dir, common dir and shared refs outside the work tree', async () => {
    const { watchers, factory } = fakeWatch()
    const dirs = await folders()
    const hub = new GitWatchHub({ git: { binding: async () => repo({ root: dirs.work, gitDir: dirs.gitDir, commonDir: dirs.common, linked: true }), revision: async () => 'd'.repeat(64) }, notify: () => {}, watch: factory })
    await hub.want('i', dirs.work)
    await until(() => hub.state('i').revision !== null)
    expect(watchers.map(each => [each.target, each.recursive])).toEqual([[dirs.work, true], [dirs.gitDir, false], [dirs.common, false], [path.join(dirs.common, 'refs'), true]])
    hub.close()
  })
  it('never watches a link or junction: a linked refs is skipped, a linked work tree is not watched at all', async () => {
    const { watchers, factory } = fakeWatch()
    const dirs = await folders()
    const outside = path.join(dirs.base, 'outside')
    await mkdir(outside)
    await rm(path.join(dirs.common, 'refs'), { recursive: true })
    await symlink(outside, path.join(dirs.common, 'refs'), 'junction')
    const hub = new GitWatchHub({ git: { binding: async cwd => cwd === 'jw' ? repo({ root: path.join(dirs.base, 'jw'), worktreeId: 'c'.repeat(16) }) : repo({ root: dirs.work, gitDir: dirs.gitDir, commonDir: dirs.common, linked: true }), revision: async () => 'd'.repeat(64) }, notify: () => {}, watch: factory })
    await hub.want('i', dirs.work)
    await until(() => hub.state('i').revision !== null)
    expect(watchers.map(each => each.target)).toEqual([dirs.work, dirs.gitDir, dirs.common])
    await symlink(outside, path.join(dirs.base, 'jw'), 'junction')
    await hub.want('j', 'jw')
    await until(() => hub.watching === 1)
    expect(hub.state('j').watching).toBe(false)
    expect(watchers.map(each => each.target)).not.toContain(path.join(dirs.base, 'jw'))
    hub.close()
  })
  it('turns a watcher error into watching=false and tries again on the next want', async () => {
    const { watchers, factory } = fakeWatch()
    const notify = vi.fn()
    plainRoot = (await folders()).plain
    const hub = new GitWatchHub({ git: { binding: async () => repo(), revision: async () => 'c'.repeat(64) }, notify, watch: factory, delay: 10 })
    await hub.want('i', '/r')
    await until(() => hub.state('i').revision !== null)
    watchers[0].fail()
    expect(watchers[0].closed).toBe(true)
    expect(hub.state('i')).toEqual({ revision: 'c'.repeat(64), watching: false })
    expect(hub.watching).toBe(0)
    await hub.want('i', '/r')
    await until(() => watchers.length === 2)
    expect(watchers).toHaveLength(2)
    expect(hub.state('i').watching).toBe(true)
    hub.close()
  })
  it('reports a cwd that is not a usable repository and caps the number of watched repositories', async () => {
    const { watchers, factory } = fakeWatch()
    let n = 0
    plainRoot = (await folders()).plain
    const hub = new GitWatchHub({ git: { binding: async cwd => { if (cwd === '/none') throw new Error('component_git_not_repo'); return repo({ worktreeId: String(n++).padStart(16, '0') }) }, revision: async () => 'd'.repeat(64) }, notify: () => {}, watch: factory })
    await hub.want('x', '/none')
    expect(hub.state('x')).toEqual({ revision: null, watching: false })
    for (let i = 0; i < GIT_WATCH_REPOS + 1; i++) await hub.want(`i${i}`, `/r${i}`)
    expect(hub.watching).toBe(GIT_WATCH_REPOS)
    expect(hub.state(`i${GIT_WATCH_REPOS}`).watching).toBe(false)
    await until(() => watchers.length === GIT_WATCH_REPOS)
    hub.close()
  })
  it('sees real edits, an index replaced by git add and a linked worktree\'s index (real fs.watch)', async () => {
    const { root, git } = await fixture()
    const linked = path.join(root, '..', `${path.basename(root)}-wt`)
    roots.push(linked)
    await git('worktree', 'add', '-q', '-b', 'side', linked)
    const hub = new GitWatchHub({ git: new ComponentGit(), notify: () => {}, delay: 100 })
    try {
      await hub.want('main', root)
      await hub.want('side', linked)
      await until(() => hub.state('main').revision !== null && hub.state('side').revision !== null)
      const first = hub.state('main').revision
      await writeFile(path.join(root, 'a.txt'), 'two\n')
      await until(() => hub.state('main').revision !== first)
      const edited = hub.state('main').revision
      await git('add', 'a.txt')
      await until(() => hub.state('main').revision !== edited)
      const side = hub.state('side').revision
      await writeFile(path.join(linked, 'new.txt'), 'x\n')
      await execute('git', ['add', 'new.txt'], { cwd: linked, windowsHide: true })
      await until(() => hub.state('side').revision !== side)
      expect(hub.state('main').watching && hub.state('side').watching).toBe(true)
    } finally {
      hub.close()
    }
  }, 30000)
})

describe('git binding to a linked terminal (api and router)', () => {
  async function setup() {
    const { root, git } = await fixture()
    const linked = path.join(root, '..', `${path.basename(root)}-wt`)
    roots.push(linked)
    await git('worktree', 'add', '-q', '-b', 'side', linked)
    const plain = await mkdtemp(path.join(tmpdir(), 'stcore-gitw-plain-'))
    roots.push(plain)
    const target = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'git', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'git', name: 'Git', icon: 'git', defaultSize: { width: 300, height: 200 }, requests: { git: true } })
    const terminals: ComponentGitTerminal[] = [{ nodeId: 'n-side', label: 'Side', cwd: linked }, { nodeId: 'n-plain', label: 'Plain', cwd: plain }]
    const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'idle', cards: () => [] })
    const api = new ComponentReadApi({
      workspace: id => ({ id, name: 'W', cwd: root }), agents, theme: () => ({}),
      decision: (value: ComponentDecision) => value.capability === 'git',
      gitTerminals: () => terminals
    })
    const router = new ComponentRouter(api)
    const messages: { result?: { ok: boolean, value?: unknown, code?: string }, event?: string, value?: unknown }[] = []
    router.attach(target, manifest, message => messages.push(message as typeof messages[number]), () => true)
    const call = async (method: string, params: unknown = {}) => {
      await router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
      return messages.filter(message => message.result).at(-1)!.result!
    }
    return { root, linked, plain, git, target, api, router, messages, call, terminals }
  }
  it('lists linked terminals, binds explicitly, voids old ids and falls back to the workspace', async () => {
    const s = await setup()
    try {
      const status = await s.call('git.status') as { value: { repo: { root: string }, head: { ref: string }, revision: string } }
      expect(status.value.head.ref).toBe('main')
      await writeFile(path.join(s.root, 'a.txt'), 'changed\n')
      const before = (await s.call('git.status')).value as { modified: { id: string }[] }
      const oldId = before.modified[0].id
      const targets = (await s.call('git.targets')).value as { targets: { id: string, label: string, bound: boolean }[], bound: string | null }
      expect(targets.bound).toBeNull()
      expect(targets.targets.map(each => [each.label, each.bound])).toEqual([['Side', false], ['Plain', false]])
      expect(await s.call('git.bind', { target: targets.targets[1].id })).toMatchObject({ ok: false, code: 'component_git_not_repo' })
      expect(await s.call('git.bind', { target: 'f'.repeat(24) })).toMatchObject({ ok: false, code: 'component_not_found' })
      const bound = await s.call('git.bind', { target: targets.targets[0].id })
      expect(bound).toMatchObject({ ok: true, value: { bound: targets.targets[0].id } })
      const side = (await s.call('git.status')).value as { head: { ref: string }, repo: { linked: boolean } }
      expect(side).toMatchObject({ head: { ref: 'side' }, repo: { linked: true } })
      expect(await s.call('git.diff', { id: oldId, side: 'worktree' })).toMatchObject({ ok: false, code: 'component_not_found' })
      expect(((await s.call('git.log')).value as { head: { ref: string, oid: string } }).head).toMatchObject({ ref: 'side', oid: expect.stringMatching(/^[a-f0-9]{40}$/) })
      // The terminal unlinked (layout saved): the binding ends and the card is back on the workspace's root.
      s.terminals.splice(0, 1)
      s.router.readersChanged(s.target.workspaceId)
      expect(((await s.call('git.status')).value as { head: { ref: string } }).head.ref).toBe('main')
      expect(((await s.call('git.targets')).value as { bound: string | null }).bound).toBeNull()
      expect(await s.call('git.bind', { target: null })).toMatchObject({ ok: true, value: { bound: null } })
    } finally {
      s.router.close()
    }
  }, 30000)
  it('voids a query in flight when the binding changes', async () => {
    const s = await setup()
    try {
      const targets = (await s.call('git.targets')).value as { targets: { id: string }[] }
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const status = s.api.git.status.bind(s.api.git)
      vi.spyOn(s.api.git, 'status').mockImplementationOnce(async (...args) => { await gate; return status(...args) })
      const pending = s.call('git.status')
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await s.call('git.bind', { target: targets.targets[0].id })).toMatchObject({ ok: true })
      release()
      await pending
      const answer = s.messages.filter(message => message.result).find(message => message.result!.code === 'component_document_changed')
      expect(answer).toBeTruthy()
    } finally {
      s.router.close()
    }
  }, 30000)
  it('holds the watch only for a visible card listening to git, and sends the target on rebind', async () => {
    const s = await setup()
    try {
      const want = vi.spyOn(s.api.gitWatch, 'want')
      await s.call('on', { event: 'git' })
      expect(want).not.toHaveBeenCalled()
      s.router.cardVisible(s.target.instance, true)
      expect(want).toHaveBeenLastCalledWith(s.target.instance, s.root)
      await until(() => s.messages.some(message => message.event === 'git' && (message.value as { watching: boolean, revision: string | null }).revision !== null))
      const targets = (await s.call('git.targets')).value as { targets: { id: string }[] }
      await s.call('git.bind', { target: targets.targets[0].id })
      expect(want).toHaveBeenLastCalledWith(s.target.instance, s.linked)
      await until(() => s.messages.some(message => message.event === 'git' && (message.value as { target: string | null }).target === targets.targets[0].id))
      s.router.cardVisible(s.target.instance, false)
      expect(want).toHaveBeenLastCalledWith(s.target.instance, null)
      await until(() => s.api.gitWatch.watching === 0)
    } finally {
      s.router.close()
    }
  }, 30000)
})

describe('git watch budget, generations and event gating (review of GT2)', () => {
  it('reads at most once per gap and turns a continuous burst into manual mode', async () => {
    const { watchers, factory } = fakeWatch()
    plainRoot = (await folders()).plain
    let n = 0
    const reads = vi.fn(async () => String(n++).padStart(64, '0'))
    const notify = vi.fn()
    const hub = new GitWatchHub({ git: { binding: async () => repo(), revision: reads }, notify, watch: factory, delay: 5, gap: 40, storm: 300 })
    await hub.want('i', '/r')
    await until(() => watchers.length === 1 && reads.mock.calls.length === 1)
    const start = Date.now()
    const storm = setInterval(() => watchers[0]?.fire('a.txt'), 5)
    try {
      await until(() => !hub.state('i').watching, 3000)
    } finally {
      clearInterval(storm)
    }
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(reads.mock.calls.length).toBeLessThanOrEqual(Math.ceil(elapsed / 40) + 2)
    // One per reading at most, plus the watch starting and the watch ending.
    expect(notify.mock.calls.length).toBeLessThanOrEqual(reads.mock.calls.length + 2)
    expect(watchers[0].closed).toBe(true)
    expect(hub.watching).toBe(0)
    hub.close()
  })
  it('cancels a pending binding resolution when the consumer leaves and caps concurrent resolutions', async () => {
    plainRoot = (await folders()).plain
    const signals: AbortSignal[] = []
    const hub = new GitWatchHub({ git: { binding: (_cwd, signal) => new Promise<Repo>((_resolve, reject) => { signals.push(signal!); signal!.addEventListener('abort', () => reject(new Error('aborted'))) }), revision: async () => 'd'.repeat(64) }, notify: () => {} })
    for (let i = 0; i < 6; i++) void hub.want(`i${i}`, `/r${i}`)
    await until(() => signals.length === 4)
    expect(hub.pending).toBe(6)
    void hub.want('i0', null)
    await until(() => signals.length === 5)
    expect(signals[0].aborted).toBe(true)
    for (let i = 1; i < 6; i++) void hub.want(`i${i}`, null)
    await until(() => hub.pending === 0)
    expect(signals.every(signal => signal.aborted)).toBe(true)
    hub.close()
  })
  it('never lets a late answer of a retired generation register ids', async () => {
    const { root } = await fixture()
    await writeFile(path.join(root, 'a.txt'), 'changed\n')
    const git = new ComponentGit()
    const pending = git.status(root, 'x#0')
    git.retire('x#0')
    const status = await pending
    await expect(git.diff(root, 'x#0', { id: status.modified[0].id, side: 'worktree' })).rejects.toThrow('component_not_found')
  }, 30000)
  it('moves cards on the default binding when the workspace folder changes, voiding ids and queries', async () => {
    const a = await fixture()
    const b = await fixture()
    await writeFile(path.join(a.root, 'a.txt'), 'changed\n')
    let folder = a.root
    const target = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'git', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'git', name: 'Git', icon: 'git', defaultSize: { width: 300, height: 200 }, requests: { git: true } })
    const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'idle', cards: () => [] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'W', cwd: folder }), agents, theme: () => ({}), decision: (value: ComponentDecision) => value.capability === 'git', gitTerminals: () => [] })
    const router = new ComponentRouter(api)
    const messages: { result?: { ok: boolean, value?: unknown, code?: string }, event?: string, value?: unknown }[] = []
    router.attach(target, manifest, message => messages.push(message as typeof messages[number]), () => true)
    const call = async (method: string, params: unknown = {}) => {
      await router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
      return messages.filter(message => message.result).at(-1)!.result!
    }
    try {
      const want = vi.spyOn(api.gitWatch, 'want')
      await call('on', { event: 'git' })
      router.cardVisible(target.instance, true)
      expect(want).toHaveBeenLastCalledWith(target.instance, a.root)
      const id = ((await call('git.status')).value as { modified: { id: string }[] }).modified[0].id
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const status = api.git.status.bind(api.git)
      vi.spyOn(api.git, 'status').mockImplementationOnce(async (...args) => { await gate; return status(...args) })
      const inflight = router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method: 'git.status', params: {} })
      await new Promise(resolve => setTimeout(resolve, 20))
      folder = b.root
      router.workspaceChanged(target.workspaceId)
      release()
      await inflight
      expect(messages.filter(message => message.result).at(-1)!.result).toMatchObject({ ok: false, code: 'component_document_changed' })
      expect(want).toHaveBeenLastCalledWith(target.instance, b.root)
      expect(await call('git.diff', { id, side: 'worktree' })).toMatchObject({ ok: false, code: 'component_not_found' })
      expect(((await call('git.status')).value as { repo: { root: string } }).repo.root.toLowerCase()).toBe((await realpath(b.root)).toLowerCase())
    } finally {
      router.close()
    }
  }, 30000)
  it('sends git only to a visible card that holds the watch interest', async () => {
    const { root } = await fixture()
    const target = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'git', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'git', name: 'Git', icon: 'git', defaultSize: { width: 300, height: 200 }, requests: { git: true } })
    const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'idle', cards: () => [] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'W', cwd: root }), agents, theme: () => ({}), decision: (value: ComponentDecision) => value.capability === 'git', gitTerminals: () => [] })
    const router = new ComponentRouter(api)
    const messages: { event?: string, value?: unknown, result?: unknown }[] = []
    router.attach(target, manifest, message => messages.push(message as typeof messages[number]), () => true)
    try {
      await router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method: 'on', params: { event: 'git' } })
      api.gitListener!(target.instance)
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(messages.some(message => message.event === 'git')).toBe(false)
      router.cardVisible(target.instance, true)
      await until(() => messages.some(message => message.event === 'git'))
      router.cardVisible(target.instance, false)
      const count = messages.filter(message => message.event === 'git').length
      api.gitListener!(target.instance)
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(messages.filter(message => message.event === 'git').length).toBe(count)
    } finally {
      router.close()
    }
  }, 30000)
})

describe('gitTerminals', () => {
  it('lists linked terminal cards with the cwd their shell starts in', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'stcore-gitw-term-'))
    roots.push(dir)
    await mkdir(path.join(dir, 'x'))
    const layout = {
      nodes: [
        { id: 'c', type: 'component', data: {} }, { id: 't1', type: 'terminal', data: { title: 'One', cwd: path.join(dir, 'x') } },
        { id: 't2', type: 'terminal', data: { title: '', cwd: 'relative' } }, { id: 't3', type: 'terminal', data: { title: 'Far' } }, { id: 'n', type: 'note', data: {} }
      ],
      edges: [{ id: 'e1', source: 'c', target: 't1' }, { id: 'e2', source: 't2', target: 'c' }, { id: 'e3', source: 'c', target: 'n' }]
    }
    const effective = (cwd: unknown, workspace: string) => typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : workspace
    expect(gitTerminals(layout as never, 'c', dir, effective)).toEqual([{ nodeId: 't1', label: 'One', cwd: path.join(dir, 'x') }, { nodeId: 't2', label: 'Terminal', cwd: dir }])
  })
})
