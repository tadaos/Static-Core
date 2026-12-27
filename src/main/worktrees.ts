import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { featureSlug, type WorktreeCommits, type WorktreeCreated, type WorktreeEntry, type WorktreeInfo } from '../../packages/protocol/worktrees'
import { ComponentGit, type Repo } from './components/git'
import { GitExecutor, GitFailure, gitEnvironment, within } from './components/git-exec'
import { isDirectory } from './terminal-options'

// Worktrees (contrato 6.8), the one place where the app writes to a repository. The repository is recognised, and its
// own config checked, by the Git component's isolated binding (a repository with filters of its own is refused there)
// and by EXECUTES. Every call pins that repository and has GIT_PREFIX, which turns the hooks folder off.
const READ_MS = 15_000, WRITE_MS = 5 * 60_000, MAX_BYTES = 8 * 1024 * 1024
const MESSAGES: Record<string, string> = {
  component_git_not_repo: 'Esta pasta não está num repositório Git.',
  component_git_binding_refused: 'O app não reconhece a estrutura deste repositório (é um submódulo ou a pasta .git está fora do lugar).',
  component_git_refused: 'Este repositório manda o Git executar programas próprios (filtros), e o app não os executa. Use o Git no terminal.',
  component_timeout: 'O Git demorou demais para responder.'
}
// Checking files out must give what the person's own git gives (line endings, Git LFS, long paths), so these calls read
// the person's and the system's config, which the isolated profile leaves out. That turns Git LFS on, and LFS takes
// programs to run from the repository's config: it is kept from smudging (its files come as pointers), so from the
// network too, and OFFLINE empties what git or LFS would run to reach a server.
export const userGit = new GitExecutor({ env: () => {
  const { GIT_CONFIG_NOSYSTEM: _system, GIT_CONFIG_GLOBAL: _global, GIT_ATTR_NOSYSTEM: _attributes, ...env } = gitEnvironment()
  return { ...env, GIT_LFS_SKIP_SMUDGE: '1' }
} })
export const OFFLINE = ['-c', 'credential.helper=', '-c', 'core.sshCommand=', '-c', 'core.askPass=', '-c', 'core.gitProxy=']
// Keys of the repository's own config that name a program to run (hook.<name>.command: git 2.54, not covered by
// core.hooksPath), or that could bring one in only in another worktree or branch (includeIf).
export const EXECUTES = /^(?:hook\..*\.command|includeif\..*|lfs\.(?:extension|customtransfer)\..*|lfs\.(?:.*\.)?standalonetransferagent|credential\.(?:.*\.)?helper|core\.(?:sshcommand|askpass|gitproxy))$/is
const same = (a: string, b: string) => within(a, b) && within(b, a)
const canonical = (folder: string) => realpath(folder).catch(() => path.resolve(folder))
// Whether `cwd` is inside the folder: where both really are, and as written (a folder already gone has no real path).
export const insideFolder = async (folder: string, cwd: string) => within(path.resolve(folder), path.resolve(cwd)) || within(await canonical(folder), await canonical(cwd))
const exists = (file: string) => lstat(file).then(() => true, () => false)
// The folder of another worktree that corresponds to `cwd` in this one.
const counterpart = async (root: string, cwd: string, target: string) => {
  const folder = path.join(target, path.relative(root, await canonical(cwd)))
  return isDirectory(folder) ? folder : target
}

type Listed = { path: string; branch: string | null; main: boolean; bare: boolean; locked: boolean; missing: boolean }
// `git worktree list --porcelain -z`: one record per worktree, the repository's own first.
export function parseWorktrees(output: string): Listed[] {
  return output.split('\0\0').filter(Boolean).map((record, index) => {
    const lines = record.split('\0'), field = (key: string) => lines.find(line => line === key || line.startsWith(`${key} `))?.slice(key.length + 1)
    return {
      path: path.resolve(field('worktree') ?? ''), branch: field('branch')?.replace(/^refs\/heads\//, '') ?? null, main: index === 0,
      bare: field('bare') !== undefined, locked: field('locked') !== undefined, missing: field('prunable') !== undefined
    }
  })
}

export class Worktrees {
  private reader = new ComponentGit()
  private writing: Promise<unknown> = Promise.resolve()
  // uses: every card and project of the app, with the folder it works in.
  constructor(private uses: () => { label: string; cwd: string }[]) {}

  private async repo(cwd: string): Promise<Repo> {
    try { return await this.reader.binding(cwd) }
    catch (error) { throw new Error(MESSAGES[(error as Error).message] ?? 'O Git não respondeu. Confira se ele está instalado.') }
  }
  private async run(repo: Repo, args: string[], ms = READ_MS, exec = userGit) {
    try {
      const out = await exec.run(repo.root, [...repo.pin, ...(exec === userGit ? OFFLINE : []), ...args], { deadline: Date.now() + ms, maxBytes: MAX_BYTES, forbid: [repo.root] })
      return { ok: out.code === 0, text: out.stdout.toString('utf8') }
    } catch (error) {
      throw new Error(error instanceof GitFailure && error.reason === 'timeout' ? MESSAGES.component_timeout : 'O Git não respondeu. Confira se ele está instalado.')
    }
  }
  // The repository, once nothing in its config (this worktree's included) can make git run a program.
  private async safe(cwd: string): Promise<Repo> {
    const repo = await this.repo(cwd), config = await this.run(repo, ['config', '--list', '--name-only', '-z', '--includes'], READ_MS, this.reader.exec)
    if (!config.ok || config.text.split('\0').some(key => EXECUTES.test(key))) throw new Error('A configuração deste repositório manda o Git executar programas (hooks, extensões do LFS, credenciais) ou tem inclusões condicionais, e o app não os executa. Use o Git no terminal.')
    return repo
  }
  private async branches(repo: Repo) {
    return (await this.run(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).text.split(/\r?\n/).filter(Boolean).map(ref => ref.slice('refs/heads/'.length))
  }
  // <repository>.worktrees, beside the repository's own folder (also when asked from another worktree of it).
  private folder(repo: Repo) {
    const main = path.basename(repo.commonDir).toLowerCase() === '.git' ? path.dirname(repo.commonDir) : repo.commonDir
    return `${main}.worktrees`
  }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writing.then(work)
    this.writing = next.catch(() => {})
    return next
  }

  // null: not a folder the app can make worktrees of.
  inspect(cwd: string): Promise<WorktreeInfo | null> {
    return this.reader.exec.shared(`worktree\0${cwd}`, async () => {
      const repo = await this.repo(cwd).catch(() => null)
      if (!repo) return null
      const [branches, head] = await Promise.all([this.branches(repo), this.run(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])])
      return { name: path.basename(repo.root), branch: head.ok ? head.text.trim() : null, linked: repo.linked, branches, folder: this.folder(repo) }
    })
  }

  create(cwd: string, input: { name: string; base?: string }): Promise<WorktreeCreated> {
    return this.exclusive(async () => {
      const branch = featureSlug(input.name)
      if (!branch) throw new Error('Dê um nome com letras ou números para a feature (nomes reservados pelo Windows ou pelo Git não valem).')
      const repo = await this.safe(cwd)
      const branches = await this.branches(repo), lower = branch.toLowerCase()
      if (branches.some(each => each.toLowerCase() === lower || each.toLowerCase().startsWith(`${lower}/`))) throw new Error(`Já existe uma branch chamada ${branch}. Use outro nome.`)
      if (input.base !== undefined && !branches.includes(input.base)) throw new Error('A branch de partida não existe mais.')
      const start = await this.run(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${input.base === undefined ? 'HEAD' : `refs/heads/${input.base}`}^{commit}`])
      const commit = start.text.trim()
      if (!start.ok || !/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('Este repositório ainda não tem nenhum commit. Faça o primeiro antes de criar uma cópia.')
      const folder = this.folder(repo), target = path.join(folder, branch)
      await mkdir(folder, { recursive: true }).catch(() => { throw new Error(`Não foi possível criar a pasta ${folder}.`) })
      // A link in its place would put the files somewhere else.
      if (!same(await realpath(folder), folder) || path.dirname(target) !== folder || within(repo.root, folder)) throw new Error(`A pasta ${folder} não é uma pasta comum ao lado do repositório.`)
      if (await exists(target)) throw new Error(`A pasta ${target} já existe. Use outro nome.`)
      const added = await this.run(repo, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', target, commit], WRITE_MS)
      if (!added.ok) throw new Error(`O Git não conseguiu criar a cópia em ${target}. Se a branch ${branch} ficou criada, use outro nome ao tentar de novo.`)
      const attributes = await this.run(repo, ['cat-file', 'blob', `${commit}:.gitattributes`])
      return { path: target, cwd: await counterpart(repo.root, cwd, target), branch, lfs: attributes.ok && attributes.text.includes('filter=lfs') }
    })
  }

  private async listed(repo: Repo) {
    const out = await this.run(repo, ['worktree', 'list', '--porcelain', '-z'])
    if (!out.ok) throw new Error('O Git não conseguiu listar os worktrees.')
    return parseWorktrees(out.text)
  }
  // The worktree's own binding and config are checked again: its path comes from a file of the repository. Submodules are
  // left out: git would read them with their own config, unchecked. remove refuses a worktree with one in use.
  private async changed(repo: Repo, worktree: Listed): Promise<boolean | null> {
    try {
      const own = await this.safe(worktree.path)
      if (!same(own.root, await canonical(worktree.path)) || !same(own.commonDir, repo.commonDir)) return null
      const out = await this.run(own, ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=all'])
      return out.ok ? out.text !== '' : null
    } catch { return null }
  }
  // A submodule with anything in its folder.
  private async submodules(worktree: Listed) {
    const files = await this.run(await this.safe(worktree.path), ['ls-files', '--stage', '-z'])
    if (!files.ok) return true
    const folders = files.text.split('\0').filter(line => line.startsWith('160000 ')).map(line => path.join(worktree.path, line.slice(line.indexOf('\t') + 1)))
    return (await Promise.all(folders.map(folder => readdir(folder).then(names => names.length > 0, () => false)))).includes(true)
  }
  // Who works inside each worktree; a folder inside two (one nested in the other) counts for the inner one.
  private async users(worktrees: Listed[]) {
    const found = new Map<Listed, string[]>(worktrees.map(each => [each, []]))
    const roots = await Promise.all(worktrees.map(async each => ({ each, root: await canonical(each.path) })))
    for (const { label, cwd } of await Promise.all(this.uses().map(async use => ({ label: use.label, cwd: await canonical(use.cwd) })))) {
      const inner = roots.filter(({ root }) => within(root, cwd)).sort((a, b) => b.root.length - a.root.length)[0]
      const labels = inner && found.get(inner.each)!
      if (labels && !labels.includes(label)) labels.push(label)
    }
    return found
  }
  // The repository's main branch, a local one: the one origin calls its default (as last fetched: nothing here reaches
  // the network), else main or master, as the Git component picks a base; else the one in the repository's own folder.
  private async base(repo: Repo, worktrees: Listed[]): Promise<string | null> {
    try {
      const branches = await this.branches(repo), remote = await this.run(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], READ_MS, this.reader.exec)
      return [remote.ok ? remote.text.trim().replace(/^refs\/remotes\/origin\//, '') : null, 'main', 'master', worktrees.find(each => each.main)?.branch].find(branch => !!branch && branches.includes(branch)) ?? null
    } catch { return null }
  }
  // Read in the isolated profile: it needs nothing of the person's config.
  private async commits(repo: Repo, base: string | null, branch: string | null): Promise<WorktreeCommits | null> {
    if (!base || !branch) return null
    try {
      const ref = `refs/heads/${branch}`
      const [counted, last] = await Promise.all([
        this.run(repo, ['rev-list', '--left-right', '--count', '--end-of-options', `refs/heads/${base}...${ref}`, '--'], READ_MS, this.reader.exec),
        this.run(repo, ['log', '-1', '--no-patch', '--encoding=UTF-8', '--format=%s', '--end-of-options', ref, '--'], READ_MS, this.reader.exec)
      ])
      const counts = /^(\d+)\s+(\d+)\s*$/.exec(counted.text)
      if (!counted.ok || !counts || !last.ok) return null
      return { base, ahead: Number(counts[2]), behind: Number(counts[1]), last: [...last.text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()].slice(0, 200).join('') }
    } catch { return null }
  }
  async list(cwd: string): Promise<WorktreeEntry[]> {
    const repo = await this.safe(cwd), worktrees = (await this.listed(repo)).filter(each => !each.bare), users = await this.users(worktrees), base = await this.base(repo, worktrees)
    return Promise.all(worktrees.map(async each => ({
      path: each.path, cwd: await counterpart(repo.root, cwd, each.path), branch: each.branch, main: each.main, missing: each.missing, locked: each.locked,
      changed: each.missing ? null : await this.changed(repo, each), commits: await this.commits(repo, base, each.branch), uses: users.get(each)!
    })))
  }

  // Never with --force: git itself refuses again what is refused here. leftover: git took the worktree out but
  // something (a folder link, for instance) stayed in its folder.
  remove(cwd: string, target: string): Promise<{ leftover: boolean }> {
    return this.exclusive(async () => {
      const repo = await this.safe(cwd), worktrees = await this.listed(repo), found = worktrees.find(each => same(each.path, path.resolve(target)))
      if (!found) throw new Error('O Git não lista esta pasta como worktree deste repositório.')
      if (found.main || found.bare) throw new Error('Esta é a pasta principal do repositório; ela não pode ser removida.')
      if (found.locked) throw new Error('Este worktree está travado (git worktree lock).')
      // Its commits would be left without a branch.
      if (found.branch === null) throw new Error('Este worktree não está em nenhuma branch, e removê-lo poderia perder commits. Crie uma branch nele antes.')
      if (worktrees.some(each => each !== found && within(found.path, each.path))) throw new Error('Há outro worktree dentro desta pasta.')
      if (!found.missing) {
        const changed = await this.changed(repo, found)
        if (changed === null) throw new Error('Não foi possível verificar se há mudanças não salvas em commit; nada foi removido.')
        if (changed) throw new Error('Há mudanças não salvas em commit nesta pasta. Faça o commit (ou descarte-as) antes de remover.')
        if (await this.submodules(found)) throw new Error('Este worktree tem submódulos em uso, e o app não confere as mudanças deles. Remova-o pelo Git no terminal.')
      }
      const users = (await this.users(worktrees)).get(found)!
      if (users.length) throw new Error(`Esta pasta está em uso por: ${users.join(', ')}. Remova esses cards (ou mude a pasta deles) antes.${users.some(label => label.startsWith('conversa sem card')) ? ' Uma conversa sem card está em Histórico, no projeto dela: abra-a, pare-a ou apague-a lá.' : ''}`)
      // git checks for changes by itself too; the repository's config must not hide the untracked files from it.
      const removed = await this.run(repo, ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', '--', found.path], WRITE_MS)
      if (!removed.ok) throw new Error(`O Git não conseguiu remover ${found.path} por completo. Algum programa pode estar usando a pasta.`)
      return { leftover: await exists(found.path) }
    })
  }
}
