import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ComponentBinding, ComponentManifest, ComponentRequest, ComponentGitStatusResult } from '../../../packages/protocol/components'
import { ComponentGit, parseDiff } from './git'
import { GitExecutor, findGit, gitEnvironment } from './git-exec'
import { ComponentAgents } from './agents'
import { ComponentReadApi, type ComponentDecision } from './api'
import { ComponentRouter } from './router'

const execute = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 })
})
// Fixture git runs plainly (the user's git), only to build repositories; the code under test runs its own executor.
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'stcore-git-'))
  roots.push(root)
  const git = async (...args: string[]) => (await execute('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, windowsHide: true, timeout: 10000 })).stdout.trim()
  const write = async (file: string, content: string | Buffer) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), content)
  }
  await git('init', '--initial-branch=main')
  await git('config', 'user.name', 'Fixture')
  await git('config', 'user.email', 'fixture@example.invalid')
  await git('config', 'core.autocrlf', 'false')
  return { root, git, write }
}
const find = (status: ComponentGitStatusResult, group: 'staged' | 'modified' | 'untracked' | 'conflicted', file: string) => status[group].find(entry => entry.path === file)

describe('git executor', () => {
  it('resolves git only from absolute PATH entries, never the working folder', () => {
    const seen: string[] = []
    const isFile = (file: string) => { seen.push(file); return file === 'C:\\Git\\cmd\\git.exe' }
    expect(findGit('.;bin;"C:\\Git\\cmd";C:\\Other', 'win32', isFile)).toBe('C:\\Git\\cmd\\git.exe')
    expect(seen).toEqual(['C:\\Git\\cmd\\git.exe'])
    expect(findGit('./bin:/usr/bin', 'linux', file => file === '/usr/bin/git')).toBe('/usr/bin/git')
    expect(findGit('', 'linux', () => true)).toBeNull()
  })
  it('builds a minimal environment with the read-isolated profile', () => {
    const env = gitEnvironment({ PATH: '/bin', GIT_DIR: '/evil', git_exec_path: '/evil', PROGRAMDATA: 'C:\\ProgramData', SECRET_TOKEN: 'x', HOME: '/home/u' })
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/u', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' })
    expect(Object.keys(env)).not.toContain('GIT_DIR')
    expect(Object.keys(env)).not.toContain('git_exec_path')
    expect(Object.keys(env)).not.toContain('PROGRAMDATA')
    expect(Object.keys(env)).not.toContain('SECRET_TOKEN')
  })
  it('shares identical queries in flight and aborts the work only when the last caller leaves', async () => {
    const exec = new GitExecutor()
    let started = 0
    let aborted = false
    const work = (signal: AbortSignal) => { started++; return new Promise<string>((resolve, reject) => { signal.addEventListener('abort', () => { aborted = true; reject(new Error('stop')) }); setTimeout(() => resolve('done'), 50) }) }
    const one = new AbortController()
    const a = exec.shared('k', work, one.signal)
    const b = exec.shared('k', work)
    one.abort()
    await expect(a).rejects.toThrow('git_aborted')
    expect(await b).toBe('done')
    expect(started).toBe(1)
    expect(aborted).toBe(false)
    const two = new AbortController()
    const c = exec.shared('k', work, two.signal)
    two.abort()
    await expect(c).rejects.toThrow('git_aborted')
    expect(aborted).toBe(true)
    expect(exec.pending).toBe(0)
  })
})

describe('parseDiff', () => {
  it('types lines, numbers them, ends hunks by count and hashes whole hunks', () => {
    const text = ['diff --git a/x b/x', 'index 1..2 100644', '--- a/x', '+++ b/x', '@@ -1,3 +1,3 @@ fn()', ' a', '-b', '+diff --git c', '', '\\ No newline at end of file', '@@ -9 +9,2 @@', '-z', '+y', '+w', ''].join('\n')
    const parsed = parseDiff(text, 'x')
    expect(parsed.binary).toBe(false)
    expect(parsed.hunks).toHaveLength(2)
    expect(parsed.hunks[0]).toMatchObject({ header: '@@ -1,3 +1,3 @@', section: 'fn()', oldStart: 1, newStart: 1 })
    expect(parsed.hunks[0].lines).toEqual([
      { type: 'context', old: 1, new: 1, text: 'a' },
      { type: 'del', old: 2, new: null, text: 'b' },
      { type: 'add', old: null, new: 2, text: 'diff --git c' },
      { type: 'context', old: 3, new: 3, text: '', noNewline: true }
    ])
    expect(parsed.hunks[1]).toMatchObject({ oldStart: 9, oldLines: 1, newLines: 2 })
    expect(parseDiff(text, 'x').hunks.map(hunk => hunk.hunkId)).toEqual(parsed.hunks.map(hunk => hunk.hunkId))
    expect(parseDiff(text, 'other').hunks[0].hunkId).not.toBe(parsed.hunks[0].hunkId)
    expect(parseDiff(text.replace('+y', '+Y'), 'x').hunks[1].hunkId).not.toBe(parsed.hunks[1].hunkId)
    expect(parseDiff('diff --git a/b b/b\nBinary files a/b and b/b differ\n', 'b')).toMatchObject({ binary: true, hunks: [] })
  })
  it('cuts long lines and marks a truncated diff without breaking the hunk id', () => {
    const long = 'x'.repeat(5000)
    const many = ['@@ -0,0 +1,7000 @@', ...Array.from({ length: 7000 }, (_, i) => `+${i === 0 ? long : 'l'}`)].join('\n')
    const parsed = parseDiff(many, 'f')
    expect(parsed.truncated).toBe(true)
    expect(parsed.hunks[0].lines[0]).toMatchObject({ cut: true, text: 'x'.repeat(4096) })
    expect(parsed.hunks[0].lines.length).toBe(6000)
    expect(parsed.hunks[0].hunkId).toMatch(/^[a-f0-9]{32}$/)
  })
})

describe('component git status and diff (real temporary repositories)', () => {
  it('binds the repository, groups changes and gives stable ids and a moving revision', async () => {
    const { root, git, write } = await fixture()
    const component = new ComponentGit()
    await expect(component.status(path.join(root, '..'), 'o')).rejects.toThrow(/component_git_not_repo|component_git_unavailable/)
    const empty = await component.status(root, 'o')
    expect(empty.head).toEqual({ ref: 'main', oid: null, detached: false, unborn: true })
    expect(empty.repo.linked).toBe(false)
    expect(path.resolve(empty.repo.root).toLowerCase()).toBe((await realpath(root)).toLowerCase())
    await write('a.txt', 'one\ntwo\nthree\n')
    await write('b.txt', 'bee\n')
    await write('old name.txt', 'rename me\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    await write('a.txt', 'one\nTWO\nthree\n')
    await write('b.txt', 'bee\nstaged\n')
    await git('add', 'b.txt')
    await git('mv', 'old name.txt', 'new name.txt')
    await write('new.txt', 'fresh\n')
    await write('dir/inner.txt', 'inner\n')
    const status = await component.status(root, 'o')
    expect(status.head.unborn).toBe(false)
    expect(status.head.oid).toMatch(/^[a-f0-9]{40}$/)
    expect(status.operation).toBeNull()
    expect(find(status, 'modified', 'a.txt')).toMatchObject({ status: 'modified', kind: 'file' })
    expect(find(status, 'staged', 'b.txt')).toMatchObject({ status: 'modified' })
    expect(find(status, 'staged', 'new name.txt')).toMatchObject({ status: 'renamed', origPath: 'old name.txt' })
    expect(find(status, 'untracked', 'new.txt')).toMatchObject({ status: 'untracked', kind: 'file' })
    expect(find(status, 'untracked', 'dir/')).toMatchObject({ kind: 'directory' })
    expect(status.counts).toEqual({ staged: 2, modified: 1, untracked: 2, conflicted: 0 })
    expect(status.truncated).toBe(false)
    const again = await component.status(root, 'o')
    expect(again.revision).toBe(status.revision)
    expect(find(again, 'modified', 'a.txt')!.id).toBe(find(status, 'modified', 'a.txt')!.id)
    await new Promise(resolve => setTimeout(resolve, 20))
    await write('a.txt', 'one\nTWO\nthree\nfour more\n')
    expect((await component.status(root, 'o')).revision).not.toBe(status.revision)
    await git('checkout', '--detach')
    const detached = await component.status(root, 'o')
    expect(detached.head).toMatchObject({ ref: null, detached: true })
  }, 30000)
  it('diffs worktree, index, untracked, binary and deleted files with stable hunk ids', async () => {
    const { root, git, write } = await fixture()
    const component = new ComponentGit()
    await write('a.txt', 'one\ntwo\nthree\n')
    await write('gone.txt', 'bye\n')
    await write('bin.dat', Buffer.from([0, 1, 2, 3]))
    await git('add', '.')
    await git('commit', '-m', 'base')
    await write('a.txt', 'one\nTWO\nthree')
    await write('bin.dat', Buffer.from([0, 9, 9, 9]))
    await git('rm', '-q', 'gone.txt')
    await write('new.txt', 'fresh\nlast')
    await write('dir/inner.txt', 'inner\n')
    const status = await component.status(root, 'o')
    const a = find(status, 'modified', 'a.txt')!
    const work = await component.diff(root, 'o', { id: a.id, side: 'worktree' })
    expect(work).toMatchObject({ id: a.id, path: 'a.txt', kind: 'text', source: { side: 'worktree' }, truncated: false })
    if (!('hunks' in work)) throw new Error('expected a file diff')
    expect(work.hunks).toHaveLength(1)
    expect(work.hunks[0].lines.filter(line => line.type !== 'context').map(line => [line.type, line.text, line.noNewline ?? false])).toEqual([
      ['del', 'two', false], ['del', 'three', false], ['add', 'TWO', false], ['add', 'three', true]
    ])
    const same = await component.diff(root, 'o', { id: a.id, side: 'worktree' })
    expect('hunks' in same && same.hunks[0].hunkId).toBe(work.hunks[0].hunkId)
    expect(await component.diff(root, 'o', { id: a.id, side: 'index' })).toMatchObject({ kind: 'text', hunks: [] })
    const gone = find(status, 'staged', 'gone.txt')!
    const deleted = await component.diff(root, 'o', { id: gone.id, side: 'index' })
    expect('hunks' in deleted && deleted.hunks[0].lines).toEqual([{ type: 'del', old: 1, new: null, text: 'bye' }])
    const fresh = await component.diff(root, 'o', { id: find(status, 'untracked', 'new.txt')!.id, side: 'worktree' })
    expect(fresh).toMatchObject({ kind: 'text', hunks: [{ header: '@@ -0,0 +1,2 @@', lines: [{ type: 'add', new: 1, text: 'fresh' }, { type: 'add', new: 2, text: 'last', noNewline: true }] }] })
    expect(await component.diff(root, 'o', { id: find(status, 'untracked', 'dir/')!.id, side: 'worktree' })).toMatchObject({ kind: 'directory', hunks: [] })
    expect(await component.diff(root, 'o', { id: find(status, 'modified', 'bin.dat')!.id, side: 'worktree' })).toMatchObject({ kind: 'binary', hunks: [] })
    // Ids belong to the card that received them.
    await expect(component.diff(root, 'other', { id: a.id, side: 'worktree' })).rejects.toThrow('component_not_found')
    component.forget('o')
    await expect(component.diff(root, 'o', { id: a.id, side: 'worktree' })).rejects.toThrow('component_not_found')
  }, 30000)
  it('lists and diffs commits by full object id, root and merge included', async () => {
    const { root, git, write } = await fixture()
    const component = new ComponentGit()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'root')
    const first = await git('rev-parse', 'HEAD')
    await write('a.txt', 'one\ntwo\n')
    await git('mv', 'a.txt', 'b.txt')
    await git('add', '-A')
    await git('commit', '-m', 'second')
    const second = await git('rev-parse', 'HEAD')
    const listed = await component.diff(root, 'o', { commit: first })
    expect(listed).toMatchObject({ commit: first, parent: null, truncated: false, files: [{ path: 'a.txt', status: 'added' }] })
    if (!('files' in listed)) throw new Error('expected files')
    const rootDiff = await component.diff(root, 'o', { commit: first, id: listed.files[0].id })
    expect(rootDiff).toMatchObject({ kind: 'text', source: { commit: first }, hunks: [{ lines: [{ type: 'add', text: 'one' }] }] })
    const next = await component.diff(root, 'o', { commit: second })
    expect(next).toMatchObject({ parent: first })
    if (!('files' in next)) throw new Error('expected files')
    expect(next.files[0]).toMatchObject({ path: 'b.txt', origPath: 'a.txt', status: 'renamed' })
    const renamed = await component.diff(root, 'o', { commit: second, id: next.files[0].id })
    expect('hunks' in renamed && renamed.hunks[0].lines.map(line => line.type)).toEqual(['context', 'add'])
    await expect(component.diff(root, 'o', { commit: 'f'.repeat(40) })).rejects.toThrow('component_not_found')
    const tree = await git('rev-parse', 'HEAD^{tree}')
    await expect(component.diff(root, 'o', { commit: tree })).rejects.toThrow('component_not_found')
  }, 30000)
  it('reports upstream, a merge in progress and conflicts', async () => {
    const { root, git, write } = await fixture()
    const component = new ComponentGit()
    await write('c.txt', 'base\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    await git('branch', 'other')
    await write('c.txt', 'main side\n')
    await git('commit', '-am', 'main')
    await git('branch', '--set-upstream-to=other')
    expect((await component.status(root, 'o')).upstream).toEqual({ ref: 'other', ahead: 1, behind: 0 })
    await git('checkout', '-q', 'other')
    await write('c.txt', 'other side\n')
    await git('commit', '-am', 'other')
    await git('checkout', '-q', 'main')
    await expect(git('merge', 'other')).rejects.toThrow()
    const status = await component.status(root, 'o')
    expect(status.operation).toBe('merge')
    expect(status.upstream).toEqual({ ref: 'other', ahead: 1, behind: 1 })
    const conflict = find(status, 'conflicted', 'c.txt')!
    expect(conflict).toMatchObject({ status: 'unmerged' })
    expect(await component.diff(root, 'o', { id: conflict.id, side: 'worktree' })).toMatchObject({ kind: 'conflict', hunks: [] })
  }, 30000)
  it('binds a linked worktree on its own identity and refuses ids from another worktree', async () => {
    const { root, git, write } = await fixture()
    const component = new ComponentGit()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    const linked = path.join(root, 'wt')
    await git('worktree', 'add', '-q', '-b', 'side', linked)
    await write('a.txt', 'main change\n')
    await writeFile(path.join(linked, 'a.txt'), 'linked change\n')
    const main = await component.status(root, 'o')
    const side = await component.status(linked, 'o')
    expect(side.repo.linked).toBe(true)
    expect(side.repo.repoId).toBe(main.repo.repoId)
    expect(side.repo.worktreeId).not.toBe(main.repo.worktreeId)
    expect(side.head.ref).toBe('side')
    const mainId = find(main, 'modified', 'a.txt')!.id
    expect(find(side, 'modified', 'a.txt')!.id).not.toBe(mainId)
    await expect(component.diff(linked, 'o', { id: mainId, side: 'worktree' })).rejects.toThrow('component_not_found')
  }, 30000)
  it('never runs repository programs: fsmonitor, external diff, textconv; refuses filters; ignores a planted git.exe', async () => {
    const { root, git, write } = await fixture()
    const marker = path.join(root, '..', `stcore-marker-${randomUUID()}`)
    roots.push(marker)
    const touch = `touch '${marker.replace(/\\/g, '/')}'`
    await write('a.txt', 'one\n')
    await write('.gitattributes', '*.txt diff=evil\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    await write('a.txt', 'two\n')
    await git('config', 'diff.evil.textconv', touch)
    await git('config', 'diff.external', touch)
    await git('config', 'core.fsmonitor', touch)
    // The probe is real: the user's git does run the textconv.
    await execute('git', ['-c', 'core.fsmonitor=false', 'diff', '--no-ext-diff'], { cwd: root, windowsHide: true })
    expect(existsSync(marker)).toBe(true)
    await rm(marker, { force: true })
    // A git.exe in the repository's root must never be what runs.
    await write('git.exe', 'not an executable')
    const component = new ComponentGit()
    const status = await component.status(root, 'o')
    await component.diff(root, 'o', { id: find(status, 'modified', 'a.txt')!.id, side: 'worktree' })
    await component.log(root, 'o', {})
    expect(existsSync(marker)).toBe(false)
    await git('config', 'filter.lfs.clean', touch)
    await expect(component.status(root, 'o')).rejects.toThrow('component_git_refused')
    await expect(component.diff(root, 'o', { id: find(status, 'modified', 'a.txt')!.id, side: 'worktree' })).rejects.toThrow('component_git_refused')
    expect(existsSync(marker)).toBe(false)
  }, 30000)
  it('shares a status computation between concurrent callers and maps errors to closed codes', async () => {
    const { root, git, write } = await fixture()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    const exec = new GitExecutor()
    const component = new ComponentGit(exec)
    const run = vi.spyOn(exec, 'run')
    const [one, two] = await Promise.all([component.status(root, 'a'), component.status(root, 'b')])
    expect(one.revision).toBe(two.revision)
    expect(run).toHaveBeenCalledTimes(3)
    const aborted = new AbortController()
    aborted.abort()
    await expect(component.status(root, 'a', aborted.signal)).rejects.toThrow('component_cancelled')
    await expect(new ComponentGit(new GitExecutor({ git: () => null })).status(root, 'a')).rejects.toThrow('component_git_unavailable')
  }, 30000)
})

describe('component git binding and fs boundaries (review of GT1)', () => {
  it('refuses core.worktree, a separate git dir and a gitfile into another repository', async () => {
    const { root, git, write } = await fixture()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    const component = new ComponentGit()
    expect((await component.status(root, 'o')).repo.linked).toBe(false)
    await git('config', 'core.worktree', root.replace(/\\/g, '/'))
    await expect(component.status(root, 'o')).rejects.toThrow('component_git_binding_refused')
    await expect(component.diff(root, 'o', { commit: await git('rev-parse', 'HEAD') })).rejects.toThrow('component_git_binding_refused')
    await git('config', '--unset', 'core.worktree')
    const outside = await mkdtemp(path.join(tmpdir(), 'stcore-git-out-'))
    roots.push(outside)
    await mkdir(path.join(outside, 'proxy'))
    await writeFile(path.join(outside, 'proxy', '.git'), `gitdir: ${path.join(root, '.git').replace(/\\/g, '/')}\n`)
    await expect(component.status(path.join(outside, 'proxy'), 'o')).rejects.toThrow('component_git_binding_refused')
    await execute('git', ['init', '-q', `--separate-git-dir=${path.join(outside, 'store.git')}`, path.join(outside, 'separate')], { windowsHide: true })
    await expect(component.status(path.join(outside, 'separate'), 'o')).rejects.toThrow('component_git_binding_refused')
  }, 30000)
  it('refuses a git executable that resolves inside the repository or the workspace folder', async () => {
    const { root, git, write } = await fixture()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    await write('tools/git.exe', 'planted')
    const planted = new ComponentGit(new GitExecutor({ git: () => path.join(root, 'tools', 'git.exe') }))
    await expect(planted.status(root, 'o')).rejects.toThrow('component_git_refused')
    await expect(planted.log(root, 'o', {})).rejects.toThrow('component_git_refused')
    await expect(planted.status(path.join(root, 'tools'), 'o')).rejects.toThrow('component_git_refused')
  }, 30000)
  it('reads the fs only for an untracked id of the current status that is still untracked', async () => {
    const { root, git, write } = await fixture()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    const head = await git('rev-parse', 'HEAD')
    await git('rm', '-q', '--cached', 'a.txt')
    const component = new ComponentGit()
    // An id that only came from a commit's file list never reads the work tree.
    const listed = await component.diff(root, 'c', { commit: head })
    if (!('files' in listed)) throw new Error('expected files')
    expect(await component.diff(root, 'c', { id: listed.files[0].id, side: 'worktree' })).toMatchObject({ kind: 'missing', hunks: [] })
    const status = await component.status(root, 'c')
    const id = find(status, 'untracked', 'a.txt')!.id
    expect(id).toBe(listed.files[0].id)
    expect(await component.diff(root, 'c', { id, side: 'worktree' })).toMatchObject({ kind: 'text', hunks: [{ lines: [{ text: 'one' }] }] })
    // A later commit listing keeps the untracked mark; an ignored path is no longer readable.
    await component.diff(root, 'c', { commit: head })
    expect(await component.diff(root, 'c', { id, side: 'worktree' })).toMatchObject({ kind: 'text' })
    await writeFile(path.join(root, '.git', 'info', 'exclude'), 'a.txt\n')
    expect(await component.diff(root, 'c', { id, side: 'worktree' })).toMatchObject({ kind: 'missing', hunks: [] })
    await writeFile(path.join(root, '.git', 'info', 'exclude'), '')
    // An id whose untracked mark is from an older status of this card is refused.
    const stale = new ComponentGit()
    const first = await stale.status(root, 's')
    const staleId = find(first, 'untracked', 'a.txt')!.id
    await write('b.txt', 'other\n')
    await git('add', 'b.txt')
    await git('commit', '-m', 'more')
    const files = (stale as unknown as { files: Map<string, Map<string, { untracked?: string }>> }).files.get('s')!
    const before = files.get(staleId)!.untracked
    await stale.status(root, 's')
    files.get(staleId)!.untracked = before
    await expect(stale.diff(root, 's', { id: staleId, side: 'worktree' })).rejects.toThrow('component_not_found')
  }, 30000)
  it('shares a diff only between identical requests of the same card', async () => {
    const { root, git, write } = await fixture()
    await write('a.txt', 'one\n')
    await git('add', '.')
    await git('commit', '-m', 'base')
    await write('a.txt', 'two\n')
    const exec = new GitExecutor()
    const component = new ComponentGit(exec)
    const id = find(await component.status(root, 'a'), 'modified', 'a.txt')!.id
    await component.status(root, 'b')
    const run = vi.spyOn(exec, 'run')
    await Promise.all([component.diff(root, 'a', { id, side: 'worktree' }), component.diff(root, 'a', { id, side: 'worktree' })])
    const once = run.mock.calls.length
    run.mockClear()
    await Promise.all([component.diff(root, 'a', { id, side: 'worktree' }), component.diff(root, 'b', { id, side: 'worktree' })])
    expect(run.mock.calls.length).toBe(once * 2)
  }, 30000)
})

describe('component git requests through the router', () => {
  it('validates diff params strictly and gates status and diff on the git grant', async () => {
    const base = { version: 1, kind: 'request', requestId: randomUUID() }
    for (const params of [{ path: 'a.txt', side: 'worktree' }, { id: 'a'.repeat(32), side: 'HEAD' }, { commit: 'abc123' }, { commit: 'HEAD' }, { id: 'a'.repeat(32) }, { commit: 'a'.repeat(40), id: '../x' }]) {
      expect(ComponentRequest.safeParse({ ...base, method: 'git.diff', params }).success).toBe(false)
    }
    expect(ComponentRequest.safeParse({ ...base, method: 'git.status', params: { cwd: 'C:\\' } }).success).toBe(false)
    expect(ComponentRequest.safeParse({ ...base, method: 'git.diff', params: { commit: 'a'.repeat(64), id: 'b'.repeat(32) } }).success).toBe(true)
    const target = ComponentBinding.parse({ workspaceId: randomUUID(), nodeId: randomUUID(), componentId: 'demo', manifestHash: 'a'.repeat(64), instance: randomUUID(), generation: 1 })
    const manifest = ComponentManifest.parse({ schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'git', defaultSize: { width: 300, height: 200 }, requests: { git: true } })
    const grants = new Set<string>()
    const agents = new ComponentAgents({ registry: { list: () => [], agentForCard: () => undefined }, activity: () => 'idle', cards: () => [] })
    const api = new ComponentReadApi({ workspace: id => ({ id, name: 'W', cwd: '/nowhere' }), agents, decision: (value: ComponentDecision) => grants.has(value.capability), theme: () => ({}) })
    const invoke = vi.spyOn(api, 'invoke').mockResolvedValue({ ok: 'stub' })
    const router = new ComponentRouter(api)
    const messages: { result?: { ok: boolean, code?: string } }[] = []
    router.attach(target, manifest, message => messages.push(message as typeof messages[number]), () => true)
    const call = async (method: string, params: unknown) => {
      await router.receive(target.instance, { version: 1, kind: 'request', requestId: randomUUID(), method, params })
      return messages.at(-1)?.result
    }
    expect(await call('git.status', {})).toEqual({ ok: false, code: 'component_permission_denied' })
    expect(await call('git.diff', { commit: 'a'.repeat(40) })).toEqual({ ok: false, code: 'component_permission_denied' })
    expect(invoke).not.toHaveBeenCalled()
    grants.add('git')
    expect(await call('git.status', {})).toMatchObject({ ok: true })
    expect(await call('git.diff', { id: 'c'.repeat(32), side: 'index' })).toMatchObject({ ok: true })
    router.close()
  })
})
