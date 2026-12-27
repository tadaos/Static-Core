import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { appendFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { featureSlug, mergeCommand } from '../../packages/protocol/worktrees'
import { removeTemp } from './test-temp'
import { EXECUTES, OFFLINE, Worktrees, parseWorktrees, userGit } from './worktrees'

const execute = promisify(execFile), homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) removeTemp(home) })
const temporary = async () => realpath(await mkdtemp(path.join(tmpdir(), 'stcore-worktree-')))
const git = async (cwd: string, ...args: string[]) => (await execute('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=F', '-c', 'user.email=f@example.invalid', ...args], { cwd, windowsHide: true })).stdout.trim()
// One repository with a commit, made once; each test works on its own copy of it.
let base = '', lfs = false
beforeAll(async () => {
  base = await temporary()
  await git(base, 'init', '--initial-branch=main', '--template=')
  for (const folder of ['app', '.git/hooks', '.git/info']) await mkdir(path.join(base, folder), { recursive: true })
  await writeFile(path.join(base, 'app', 'a.txt'), 'a\n')
  await writeFile(path.join(base, '.gitignore'), '.env\n')
  await git(base, 'add', '.')
  await git(base, 'commit', '-m', 'one')
  // Installed, and turned on in the person's or the system's config.
  lfs = await git(base, 'lfs', 'version').then(() => git(base, 'config', 'filter.lfs.process')).then(Boolean, () => false)
}, 60000)
afterAll(() => removeTemp(base))
async function fixture() {
  const home = await temporary()
  homes.push(home)
  const root = path.join(home, 'repo'), uses: { label: string; cwd: string }[] = []
  await cp(base, root, { recursive: true, preserveTimestamps: true })
  return { home, root, git, uses, worktrees: new Worktrees(() => uses), at: (name: string) => path.join(`${root}.worktrees`, name) }
}

describe('featureSlug', () => {
  it('makes a safe branch and folder name', () => {
    expect(featureSlug('Login com Google!')).toBe('login-com-google')
    expect(featureSlug('Correção: ícones')).toBe('correcao-icones')
    expect(featureSlug('--force')).toBe('force')
    expect(featureSlug('../../etc/passwd')).toBe('etc-passwd')
    expect(featureSlug('a\0b\nc')).toBe('a-b-c')
    expect(featureSlug('x.lock')).toBe('x-lock')
    expect(featureSlug(`${'a'.repeat(31)} b`)).toBe('a'.repeat(31))
  })
  it('refuses what leaves nothing usable or is reserved', () => {
    for (const name of ['', '...', '--', '登录', 'HEAD', 'con', 'NUL', 'com1']) expect(featureSlug(name), name).toBeNull()
  })
})

it('gives a merge command only for names that are plain text in any shell', () => {
  expect(mergeCommand('C:\\Meus projetos\\ação (1)', 'feature/login-2')).toBe('git -C "C:/Meus projetos/ação (1)" merge feature/login-2')
  for (const branch of ['x;calc', 'x$(calc)', 'x`calc`', 'x&calc', 'x|y', '-x', '%PATH%', "x'y", 'x”y', '']) expect(mergeCommand('C:\\r', branch), branch).toBeNull()
  for (const folder of ['C:\\$x', 'C:\\`x', 'C:\\%PATH%', 'C:\\a”;calc', 'C:\\a"b', 'C:\\a\nb', 'C:\\a!b']) expect(mergeCommand(folder, 'x'), folder).toBeNull()
})

it('reads the porcelain list', () => {
  const [main, linked] = parseWorktrees('worktree C:/r\0HEAD aa\0branch refs/heads/main\0\0worktree C:/r.worktrees/x\0HEAD bb\0detached\0locked why\0prunable gone\0\0')
  expect(main).toMatchObject({ branch: 'main', main: true, locked: false, missing: false })
  expect(linked).toMatchObject({ branch: null, main: false, locked: true, missing: true })
})

// Many git processes each: the limit leaves room for a machine busy with the whole suite.
describe('Worktrees', { timeout: 120000 }, () => {
  it('creates a branch and its folder beside the repository, in the same subfolder', async () => {
    const { root, git, worktrees, at } = await fixture()
    await writeFile(path.join(root, '.env'), 'secret')
    const made = await worktrees.create(path.join(root, 'app'), { name: 'Tela nova' })
    expect(made).toEqual({ path: at('tela-nova'), cwd: path.join(at('tela-nova'), 'app'), branch: 'tela-nova', lfs: false })
    expect(existsSync(path.join(made.path, '.env'))).toBe(false)
    expect(await git(made.path, 'status', '--porcelain')).toBe('')
    expect(await worktrees.inspect(made.cwd)).toEqual({ name: 'tela-nova', branch: 'tela-nova', linked: true, branches: ['main', 'tela-nova'], folder: `${root}.worktrees` })
    // From inside a worktree the new one still goes beside the repository.
    expect((await worktrees.create(made.path, { name: 'outra', base: 'main' })).path).toBe(at('outra'))
  })
  it('refuses a repeated name, an unknown base, a folder in the way and a linked folder', async () => {
    const { home, root, git, worktrees, at } = await fixture()
    await git(root, 'branch', 'team/x')
    await expect(worktrees.create(root, { name: 'main' })).rejects.toThrow('Já existe uma branch')
    await expect(worktrees.create(root, { name: 'team' })).rejects.toThrow('Já existe uma branch')
    await expect(worktrees.create(root, { name: 'n', base: '--orphan' })).rejects.toThrow('branch de partida')
    await expect(worktrees.create(root, { name: '..' })).rejects.toThrow('Dê um nome')
    await mkdir(at('busy'), { recursive: true })
    await expect(worktrees.create(root, { name: 'busy' })).rejects.toThrow('já existe')
    await rm(`${root}.worktrees`, { recursive: true })
    await mkdir(path.join(home, 'elsewhere'))
    await symlink(path.join(home, 'elsewhere'), `${root}.worktrees`, 'junction')
    await expect(worktrees.create(root, { name: 'n' })).rejects.toThrow('pasta comum')
    expect(await git(root, 'branch', '--list', 'n')).toBe('')
  })
  it('answers in words for a folder without a repository and one without commits', async () => {
    const { home, git, worktrees } = await fixture()
    expect(await worktrees.inspect(home)).toBeNull()
    await expect(worktrees.list(home)).rejects.toThrow('não está num repositório')
    await mkdir(path.join(home, 'empty'))
    await git(path.join(home, 'empty'), 'init')
    await expect(worktrees.create(path.join(home, 'empty'), { name: 'n' })).rejects.toThrow('nenhum commit')
  })
  it('runs no hook of the repository, creating or removing', async () => {
    const { home, root, git, worktrees } = await fixture()
    const mark = path.join(home, 'ran').replace(/\\/g, '/')
    for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) await writeFile(path.join(root, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> "${mark}"\n`, { mode: 0o755 })
    // The hooks do work here: git run plainly triggers them.
    await git(root, 'worktree', 'add', '-b', 'plain', path.join(home, 'plain'))
    expect(await readFile(mark, 'utf8')).toContain('post-checkout')
    await rm(mark)
    const made = await worktrees.create(root, { name: 'quiet' })
    await worktrees.list(root)
    await worktrees.remove(root, made.path)
    expect(existsSync(mark)).toBe(false)
  })
  it('refuses a repository whose config names programs, whatever the operation', async () => {
    const { root, git, worktrees, at } = await fixture(), other = (await worktrees.create(root, { name: 'other' })).path
    const programs = ['hook.x.command', 'hook..command', 'includeIf.onbranch:n.path', 'LFS.Extension.x.smudge', 'lfs.customTransfer.x.path', 'lfs.standaloneTransferAgent', 'lfs.https://h/x.standalonetransferagent', 'credential.helper', 'credential.https://h.Helper', 'core.sshCommand', 'core.askPass', 'core.gitProxy']
    const config = path.join(root, '.git', 'config'), clean = await readFile(config, 'utf8')
    // Every key as git itself lists it, all in one reading; then one of them through each operation.
    const section = (key: string) => { const first = key.indexOf('.'), last = key.lastIndexOf('.'); return `[${key.slice(0, first)}${last > first ? ` "${key.slice(first + 1, last)}"` : ''}]\n\t${key.slice(last + 1)} = evil\n` }
    await writeFile(path.join(root, '.git', 'evil'), programs.map(section).join(''))
    const listed = (await git(root, 'config', '--file', '.git/evil', '--list', '--name-only', '-z')).split('\0').filter(Boolean)
    expect(listed).toHaveLength(programs.length)
    expect(listed.filter(key => !EXECUTES.test(key))).toEqual([])
    expect(['core.autocrlf', 'lfs.repositoryformatversion', 'lfs.url', 'remote.origin.url', 'branch.main.merge'].filter(key => EXECUTES.test(key))).toEqual([])
    await appendFile(config, section('LFS.Extension.x.smudge'))
    await expect(worktrees.create(root, { name: 'n' })).rejects.toThrow('executar programas')
    await expect(worktrees.list(root)).rejects.toThrow('executar programas')
    await expect(worktrees.remove(root, other)).rejects.toThrow('executar programas')
    for (const key of ['filter.x.smudge', 'filter..clean']) {
      await writeFile(config, clean + section(key))
      await expect(worktrees.list(root), key).rejects.toThrow('filtros')
    }
    await writeFile(config, clean)
    // One worktree's own config: the others are still listed, that one is not read.
    await git(root, 'config', 'extensions.worktreeConfig', 'true')
    await git(other, 'config', '--worktree', 'lfs.extension.x.clean', 'evil')
    expect((await worktrees.list(root)).map(each => each.changed)).toEqual([false, null])
    await expect(worktrees.remove(root, other)).rejects.toThrow('Não foi possível verificar')
    expect(existsSync(at('n'))).toBe(false)
  })
  // Each case first proves that plain git runs the sentinel, then that neither layer (the refusal, the settings of the
  // calls) lets it run.
  const lfsFixture = async (skip: (reason: string) => void, extra: string, content?: string) => {
    if (!lfs) skip('Git LFS is not installed or not turned on here')
    const made = await fixture(), { home, root, git } = made
    const oid = createHash('sha256').update(content ?? 'absent').digest('hex'), mark = path.join(home, 'ran').replace(/\\/g, '/')
    await writeFile(path.join(root, '.gitattributes'), '*.bin filter=lfs -text\n')
    await writeFile(path.join(root, 'big.bin'), `version https://git-lfs.github.com/spec/v1\n${extra}oid sha256:${oid}\nsize ${(content ?? 'absent').length}\n`)
    await git(root, '-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.required=false', 'add', '.')
    await git(root, 'commit', '-m', 'lfs')
    if (content) {
      const folder = path.join(root, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4))
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, oid), content)
    }
    const attack = async () => {
      await git(root, 'worktree', 'add', '-b', 'plain', path.join(home, 'plain')).catch(() => {})
      expect(existsSync(mark), 'the sentinel runs with plain git').toBe(true)
      await rm(mark)
      await expect(made.worktrees.create(root, { name: 'n' })).rejects.toThrow('executar programas')
      const out = await userGit.run(root, [...OFFLINE, 'worktree', 'add', '-b', 'direct', '--', path.join(home, 'direct'), 'HEAD'], { deadline: Date.now() + 30000, maxBytes: 65536 })
      expect(out.code).toBe(0)
      expect(await readFile(path.join(home, 'direct', 'big.bin'), 'utf8')).toContain('git-lfs.github.com')
      expect(existsSync(mark)).toBe(false)
    }
    return { ...made, mark, attack }
  }
  it('runs no LFS extension of the repository', async ({ skip }) => {
    const { home, root, git, mark, attack } = await lfsFixture(skip, `ext-0-x sha256:${createHash('sha256').update('data').digest('hex')}\n`, 'data')
    const script = path.join(home, 'ext.cjs').replace(/\\/g, '/')
    await writeFile(script, `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x'); process.stdin.pipe(process.stdout)`)
    for (const [key, value] of [['clean', `node ${script}`], ['smudge', `node ${script}`], ['priority', '0']]) await git(root, 'config', `lfs.extension.x.${key}`, value)
    await attack()
  })
  it('runs no credential helper of the repository when the LFS server asks for one', async ({ skip }) => {
    const server = createServer((_request, response) => { response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"', 'LFS-Authenticate': 'Basic realm="x"' }); response.end('{}') })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { root, git, mark, attack } = await lfsFixture(skip, '')
      await git(root, 'config', 'lfs.url', `http://127.0.0.1:${(server.address() as AddressInfo).port}/lfs`)
      await git(root, 'config', 'credential.helper', `!echo x > "${mark}"; echo username=u; echo password=p; true`)
      await attack()
    } finally { server.closeAllConnections(); server.close() }
  })
  it('says when the files of Git LFS came as pointers', async ({ skip }) => {
    const { root, git, worktrees } = await lfsFixture(skip, '')
    const made = await worktrees.create(root, { name: 'n' })
    expect(made.lfs).toBe(true)
    expect(await git(made.path, 'status', '--porcelain')).toBe('')
  })
  it('does not read submodules, whose own config could run a filter', async () => {
    const { home, root, git, worktrees } = await fixture(), mark = path.join(home, 'ran').replace(/\\/g, '/')
    await git(home, 'clone', root, 'lib')
    await git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', path.join(home, 'lib'), 'sub')
    await git(root, 'commit', '-m', 'sub')
    await git(path.join(root, 'sub'), 'config', 'filter.x.clean', `echo x > "${mark}"; cat`)
    await writeFile(path.join(root, '.git', 'modules', 'sub', 'info', 'attributes'), '*.txt filter=x\n')
    // The same size and another time: git has to read the file, through the filter, to compare it.
    const file = path.join(root, 'sub', 'app', 'a.txt'), touch = async () => writeFile(file, (await readFile(file, 'utf8')).replace('a', 'b'))
    await touch()
    await git(root, 'status', '--porcelain')
    expect(existsSync(mark), 'the sentinel runs with plain git').toBe(true)
    await rm(mark)
    await touch()
    expect(await worktrees.list(root)).toMatchObject([{ changed: false }])
    const made = await worktrees.create(root, { name: 'n' })
    await git(made.path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
    await expect(worktrees.remove(root, made.path)).rejects.toThrow('submódulos')
    expect(existsSync(path.join(made.path, 'app', 'a.txt'))).toBe(true)
    expect(existsSync(mark)).toBe(false)
  })
  it('lists each worktree with its state and who is in it', async () => {
    const { root, uses, worktrees } = await fixture()
    const made = await worktrees.create(root, { name: 'n' })
    await writeFile(path.join(made.path, 'new.txt'), 'x')
    uses.push({ label: 'P', cwd: root }, { label: 'Claude', cwd: path.join(made.path, 'app') })
    expect(await worktrees.list(root)).toEqual([
      { path: root, cwd: root, branch: 'main', main: true, missing: false, locked: false, changed: false, commits: { base: 'main', ahead: 0, behind: 0, last: 'one' }, uses: ['P'] },
      { path: made.path, cwd: made.path, branch: 'n', main: false, missing: false, locked: false, changed: true, commits: { base: 'main', ahead: 0, behind: 0, last: 'one' }, uses: ['Claude'] }
    ])
  })
  it('counts the commits not yet in the main branch, whatever is checked out in the repository\'s folder', async () => {
    const { root, git, worktrees } = await fixture()
    const { path: made } = await worktrees.create(root, { name: 'n' })
    const commit = (cwd: string, message: string) => git(cwd, 'commit', '--allow-empty', '-m', message)
    await commit(made, 'dois'); await commit(made, 'três: ação')
    await commit(root, 'na main')
    const of = async () => (await worktrees.list(root)).find(each => each.path === made)!.commits
    expect(await of()).toEqual({ base: 'main', ahead: 2, behind: 1, last: 'três: ação' })
    await git(root, 'checkout', '-b', 'dev')
    expect((await of())?.base).toBe('main')
    // What origin calls its default goes first, when there is a local branch of that name.
    await git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev')
    expect((await of())?.base).toBe('dev')
    await git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone')
    expect((await of())?.base).toBe('main')
    // Neither: the branch of the repository's own folder.
    await git(root, 'branch', '-m', 'main', 'tronco')
    expect((await of())?.base).toBe('dev')
    await git(made, 'checkout', '--detach')
    expect(await of()).toBeNull()
  })
  it('removes a clean worktree nobody uses and keeps its branch', async () => {
    const { root, git, worktrees } = await fixture()
    const made = await worktrees.create(root, { name: 'n' })
    expect(await worktrees.remove(root, made.path)).toEqual({ leftover: false })
    expect(existsSync(made.path)).toBe(false)
    expect(await git(root, 'branch', '--list', 'n')).toBe('n')
  })
  it('refuses to remove what could lose work or is in use', async () => {
    const { home, root, git, uses, worktrees } = await fixture()
    const { path: made } = await worktrees.create(root, { name: 'n' }), kept = () => expect(existsSync(path.join(made, 'app', 'a.txt'))).toBe(true)
    await expect(worktrees.remove(root, root)).rejects.toThrow('pasta principal')
    await expect(worktrees.remove(root, home)).rejects.toThrow('não lista')
    await expect(worktrees.remove(root, path.join(made, 'app'))).rejects.toThrow('não lista')
    uses.push({ label: 'Claude', cwd: path.join(made, 'app') })
    await expect(worktrees.remove(root, made)).rejects.toThrow('em uso por: Claude')
    uses.length = 0
    // Untracked files count even when the repository's config hides them.
    await git(root, 'config', 'status.showUntrackedFiles', 'no')
    await writeFile(path.join(made, 'new.txt'), 'x')
    await expect(worktrees.remove(root, made)).rejects.toThrow('não salvas em commit')
    await rm(path.join(made, 'new.txt'))
    await git(root, 'worktree', 'lock', made)
    await expect(worktrees.remove(root, made)).rejects.toThrow('travado')
    await git(root, 'worktree', 'unlock', made)
    await git(made, 'checkout', '--detach')
    await expect(worktrees.remove(root, made)).rejects.toThrow('nenhuma branch')
    kept()
  })
  it('does not follow a folder link when removing, and says what stayed', async () => {
    const { home, root, worktrees } = await fixture()
    const { path: made } = await worktrees.create(root, { name: 'n' }), outside = path.join(home, 'outside')
    await mkdir(outside)
    await writeFile(path.join(outside, 'keep.txt'), 'x')
    await writeFile(path.join(root, '.git', 'info', 'exclude'), 'link\n')
    await symlink(outside, path.join(made, 'link'), 'junction')
    await worktrees.remove(root, made)
    expect(existsSync(path.join(outside, 'keep.txt'))).toBe(true)
  })
})
