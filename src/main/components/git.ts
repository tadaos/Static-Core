import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lstat, open, readFile, readlink, realpath, stat, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import {
  ComponentGitBaseRef, ComponentGitBases, ComponentGitInput, ComponentGitResult, ComponentGitDiffInput, ComponentGitDiffResult, ComponentGitStatusResult,
  GIT_BASES, GIT_DIFF_FILES, GIT_DIFF_LINES, GIT_STATUS_ENTRIES, type ComponentGitEntry
} from '../../../packages/protocol/components'
import { GitExecutor, GitFailure, within, type GitOutput } from './git-exec'

// §6.4 §25 (GT1). Budgets per operation: total time across every git call of the operation, bytes of raw output.
const LOG_MS = 5000
const STATUS_MS = 8000
const DIFF_MS = 6000
const STATUS_BYTES = 8 * 1024 * 1024
const DIFF_BYTES = 4 * 1024 * 1024
const SMALL_BYTES = 1024 * 1024
const UNTRACKED_BYTES = 1024 * 1024
// Display budgets that keep a response well under the router's 1 MiB.
const STATUS_PATH_CHARS = 512 * 1024
const DIFF_TEXT_CHARS = 512 * 1024
const LINE_CHARS = 4096
const OWNER_FILES = 8192
const OWNERS = 256

type Cursor = { owner: string, cwd: string, hash: string, skip: number, ref: string | null, expires: number }
// root, gitDir and commonDir are canonical (realpath). pin: the global options every later call uses, so git never
// rediscovers the repository (or a core.worktree) on its own.
export type Repo = { root: string, gitDir: string, commonDir: string, repoId: string, worktreeId: string, linked: boolean, pin: string[] }
// What an opaque file id stands for. Bound to the worktree it came from: another binding never resolves it.
// untracked: the revision of the status that listed this path as untracked; only such an id may be read by the fs.
type FileRef = { worktreeId: string, raw: string, origRaw?: string, untracked?: string }
type Ctx = { deadline: number, signal?: AbortSignal, forbid: string[] }

const display = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}]/gu, '�').slice(0, max)
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
// E1: an entry's stamp. Work tree: the file's size and mtime (not a proof of content, like revision).
const stampOf = (text: string) => sha(text).slice(0, 16)
const fileStamp = async (root: string, raw: string) => {
  try { const info = await lstat(path.join(root, raw)); return `${info.size}:${info.mtimeMs}` } catch { return 'x' }
}
const LETTER: Record<string, ComponentGitEntry['status']> = { M: 'modified', T: 'typechange', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'unmerged' }
function translate(error: unknown): Error {
  if (error instanceof GitFailure) {
    if (error.reason === 'timeout') return new Error('component_timeout')
    if (error.reason === 'aborted') return new Error('component_cancelled')
    if (error.reason === 'overflow') return new Error('component_limit_exceeded')
    if (error.reason === 'untrusted') return new Error('component_git_refused')
    return new Error('component_git_unavailable')
  }
  return error instanceof Error && error.message.startsWith('component_') ? error : new Error('component_git_unavailable')
}
// First `count` space-separated tokens and the rest (a path may contain spaces).
function tokens(record: string, count: number): [string[], string] | null {
  const out: string[] = []
  let at = 0
  for (let i = 0; i < count; i++) {
    const next = record.indexOf(' ', at)
    if (next < 0) return null
    out.push(record.slice(at, next))
    at = next + 1
  }
  return [out, record.slice(at)]
}

// Builds hunks from unified-diff lines under the display budget. The hunkId always hashes the whole hunk (path,
// header and every raw line), even when the displayed lines were cut by the budget.
type Line = { type: 'context' | 'add' | 'del', old: number | null, new: number | null, text: string, cut?: true, noNewline?: true }
type Hunk = { hunkId: string, header: string, section: string, oldStart: number, oldLines: number, newStart: number, newLines: number, lines: Line[] }
class Hunks {
  readonly hunks: Hunk[] = []
  truncated = false
  private lines = 0
  private chars = 0
  private hash: ReturnType<typeof createHash> | null = null
  private current: Hunk | null = null
  private oldNo = 0
  private newNo = 0
  oldLeft = 0
  newLeft = 0
  constructor(private key: string) {}
  start(oldStart: number, oldLines: number, newStart: number, newLines: number, section: string) {
    this.finish()
    const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`
    this.hash = createHash('sha256').update(this.key).update('\0').update(header).update('\0')
    this.oldNo = oldStart
    this.newNo = newStart
    this.oldLeft = oldLines
    this.newLeft = newLines
    if (this.hunks.length >= GIT_DIFF_LINES || this.truncated) { this.truncated = true; this.current = null; return }
    this.current = { hunkId: '', header, section: display(section.trim(), 256), oldStart, oldLines, newStart, newLines, lines: [] }
    this.hunks.push(this.current)
  }
  get open() { return this.hash !== null && (this.oldLeft > 0 || this.newLeft > 0) }
  line(prefix: ' ' | '+' | '-', text: string) {
    this.hash!.update(prefix).update(text).update('\n')
    const type: Line['type'] = prefix === ' ' ? 'context' : prefix === '+' ? 'add' : 'del'
    const value: Line = { type, old: type === 'add' ? null : this.oldNo, new: type === 'del' ? null : this.newNo, text: text.slice(0, LINE_CHARS), ...(text.length > LINE_CHARS ? { cut: true as const } : {}) }
    if (type !== 'add') { this.oldNo++; this.oldLeft-- }
    if (type !== 'del') { this.newNo++; this.newLeft-- }
    if (!this.current) return
    if (this.lines >= GIT_DIFF_LINES || this.chars + value.text.length > DIFF_TEXT_CHARS) { this.truncated = true; return }
    this.lines++
    this.chars += value.text.length
    this.current.lines.push(value)
  }
  noNewline() {
    this.hash?.update('\\\n')
    const last = this.current?.lines.at(-1)
    if (last) last.noNewline = true
  }
  finish() {
    if (this.hash && this.current) this.current.hunkId = this.hash.digest('hex').slice(0, 32)
    else if (this.hash) this.hash.digest()
    this.hash = null
    this.current = null
  }
}
// Unified diff (git diff / diff-tree -p) to typed hunks. Lines outside a hunk are headers; only the binary markers
// matter there. Hunk ends are found by the header counts, never by guessing from the content.
export function parseDiff(output: string, key: string) {
  const hunks = new Hunks(key)
  let binary = false
  const lines = output.split('\n')
  for (const line of lines) {
    if (hunks.open) {
      const prefix = line[0]
      if (prefix === ' ' || prefix === '+' || prefix === '-') hunks.line(prefix, line.slice(1))
      // diff.suppressBlankEmpty prints an empty context line as an empty line.
      else if (line === '') hunks.line(' ', '')
      else if (line.startsWith('\\')) hunks.noNewline()
      continue
    }
    if (line.startsWith('\\')) { hunks.noNewline(); continue }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line)
    if (header) {
      hunks.start(Number(header[1]), header[2] === undefined ? 1 : Number(header[2]), Number(header[3]), header[4] === undefined ? 1 : Number(header[4]), header[5])
      continue
    }
    if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') binary = true
  }
  hunks.finish()
  return { hunks: hunks.hunks, truncated: hunks.truncated, binary }
}

export class ComponentGit {
  private cursors = new Map<string, Cursor>()
  private files = new Map<string, Map<string, FileRef>>()
  // owner + worktreeId → revision of the last status this card received for that worktree.
  private latest = new Map<string, string>()
  private retired = new Set<string>()
  private secret = randomBytes(32)
  constructor(readonly exec = new GitExecutor()) {}
  private run(cwd: string, args: string[], ctx: Ctx, maxBytes = SMALL_BYTES): Promise<GitOutput> {
    return this.exec.run(cwd, args, { deadline: ctx.deadline, maxBytes, signal: ctx.signal, forbid: ctx.forbid })
  }
  // A git call on the bound repository: pinned git dir and work tree, run from the root.
  private bound(repo: Repo, args: string[], ctx: Ctx, maxBytes = SMALL_BYTES) {
    return this.run(repo.root, [...repo.pin, ...args], ctx, maxBytes)
  }
  private id(worktreeId: string, raw: string) {
    return createHmac('sha256', this.secret).update(worktreeId).update('\0').update(raw).digest('hex').slice(0, 32)
  }
  // A status replaces what an id stands for (untracked or not, in that revision); a commit's file list never grants
  // or removes the untracked mark of an id the card already has.
  private remember(owner: string, entries: Array<[string, FileRef]>, fromStatus: boolean) {
    if (this.retired.has(owner)) return
    let map = this.files.get(owner)
    if (!map) {
      if (this.files.size >= OWNERS) this.files.delete(this.files.keys().next().value!)
      map = new Map()
      this.files.set(owner, map)
    }
    for (const [id, ref] of entries) {
      const before = map.get(id)
      map.delete(id)
      map.set(id, !fromStatus && before?.untracked !== undefined && before.raw === ref.raw && before.worktreeId === ref.worktreeId ? { ...ref, untracked: before.untracked } : ref)
      if (map.size > OWNER_FILES) map.delete(map.keys().next().value!)
    }
  }
  // Repository binding (§25.3). Discovery runs once from the workspace cwd; the result is accepted only in the two
  // layouts git itself creates for a work tree: <root>/.git is the git dir (a real folder, not a link), or <root>/.git
  // is a gitfile of a legitimate linked worktree (git dir = <common>/worktrees/<name>, whose `gitdir` file points
  // back at <root>/.git). Anything else (core.worktree, separate git dir, a submodule's gitfile, a gitfile or link to
  // another folder) is component_git_binding_refused. Every later call pins --git-dir/--work-tree to what was checked.
  // A bare repository, a path outside any work tree and a refused ownership are "not a repository".
  // filters: also refuse clean/smudge/process filters (status and diff, §25.4).
  async repo(cwd: string, ctx: Ctx, filters = true): Promise<Repo> {
    let out: GitOutput
    try {
      out = await this.run(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], ctx)
    } catch (error) {
      if (error instanceof GitFailure && error.reason === 'failed') throw new Error('component_git_not_repo')
      throw translate(error)
    }
    if (out.code !== 0) throw new Error('component_git_not_repo')
    const [top, gitDir, common] = out.stdout.toString('utf8').split('\n').map(line => line.replace(/\r$/, ''))
    if (!top || !gitDir || !common || ![top, gitDir, common].every(value => path.isAbsolute(value))) throw new Error('component_git_unavailable')
    const refuse = () => new Error('component_git_binding_refused')
    const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
    let root: string, git: string, commonDir: string, dotgit: string
    try {
      [root, git, commonDir] = await Promise.all([realpath(top), realpath(gitDir), realpath(common)])
      dotgit = path.join(root, '.git')
      const info = await lstat(dotgit)
      if (same(git, commonDir)) {
        if (!info.isDirectory() || !same(await realpath(dotgit), git)) throw refuse()
      } else {
        if (!info.isFile() || !same(path.dirname(git), path.join(commonDir, 'worktrees'))) throw refuse()
        const back = (await readFile(path.join(git, 'gitdir'), 'utf8')).trim()
        if (!back || !same(await realpath(path.resolve(git, back)), dotgit)) throw refuse()
        const gitfile = /^gitdir: (.+)$/m.exec(await readFile(dotgit, 'utf8'))
        if (!gitfile || !same(await realpath(path.resolve(root, gitfile[1].trim())), git)) throw refuse()
      }
    } catch (error) {
      throw error instanceof Error && error.message === 'component_git_binding_refused' ? error : refuse()
    }
    if (!within(root, await realpath(cwd).catch(() => path.resolve(cwd)))) throw refuse()
    ctx.forbid = [...new Set([...ctx.forbid, root])]
    const norm = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
    const repo: Repo = { root, gitDir: git, commonDir, repoId: sha(norm(commonDir)).slice(0, 16), worktreeId: sha(norm(git)).slice(0, 16), linked: !same(git, commonDir), pin: [`--git-dir=${git}`, `--work-tree=${root}`] }
    // Effective config of the pinned repository (local, worktree and includes; system and global are off).
    const config = await this.bound(repo, ['config', '--list', '-z', '--includes'], ctx)
    if (config.code !== 0) throw new Error('component_git_unavailable')
    for (const record of config.stdout.toString('utf8').split('\0')) {
      const cut = record.indexOf('\n')
      const key = cut < 0 ? record : record.slice(0, cut)
      const value = cut < 0 ? '' : record.slice(cut + 1)
      if (/^core\.worktree$/i.test(key)) throw refuse()
      // A clean/smudge filter changes what status and diff see in the work tree; the profile cannot neutralise it
      // without lying, so the repository is refused, not read halfway (plan decision 5).
      if (filters && /^filter\..*\.(clean|smudge|process)$/i.test(key) && value.trim()) throw new Error('component_git_refused')
    }
    return repo
  }
  private async operation(gitDir: string) {
    const exists = async (name: string) => { try { await stat(path.join(gitDir, name)); return true } catch { return false } }
    if (await exists('rebase-merge')) return 'rebase' as const
    if (await exists('rebase-apply')) return await exists(path.join('rebase-apply', 'applying')) ? 'am' as const : 'rebase' as const
    if (await exists('CHERRY_PICK_HEAD')) return 'cherry-pick' as const
    if (await exists('REVERT_HEAD')) return 'revert' as const
    if (await exists('MERGE_HEAD')) return 'merge' as const
    if (await exists('BISECT_LOG')) return 'bisect' as const
    return null
  }
  async status(cwd: string, owner: string, signal?: AbortSignal) {
    try {
      const { value, refs } = await this.exec.shared(`status\0${cwd}`, shared => this.computeStatus(cwd, { deadline: Date.now() + STATUS_MS, signal: shared, forbid: [cwd] }), signal)
      this.remember(owner, refs, true)
      this.latest.set(`${owner}\0${value.repo.worktreeId}`, value.revision)
      if (this.latest.size > OWNERS * 4) this.latest.delete(this.latest.keys().next().value!)
      return value
    } catch (error) {
      throw translate(error)
    }
  }
  // GT2: the watch's reading. The same shared status computation, without handing ids to anyone.
  async revision(cwd: string, signal?: AbortSignal) {
    try {
      const { value } = await this.exec.shared(`status\0${cwd}`, shared => this.computeStatus(cwd, { deadline: Date.now() + STATUS_MS, signal: shared, forbid: [cwd] }), signal)
      return value.revision
    } catch (error) {
      throw translate(error)
    }
  }
  // GT2: the checked binding of a cwd (the watch needs root, git dir and common dir), or a closed error.
  async binding(cwd: string, signal?: AbortSignal) {
    try {
      return await this.repo(cwd, { deadline: Date.now() + STATUS_MS, signal, forbid: [cwd] })
    } catch (error) {
      throw translate(error)
    }
  }
  private async computeStatus(cwd: string, ctx: Ctx) {
    const repo = await this.repo(cwd, ctx)
    const out = await this.bound(repo, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=normal', '--ignore-submodules=dirty', '--find-renames'], ctx, STATUS_BYTES)
    if (out.code !== 0) throw new Error('component_git_unavailable')
    const raw = out.stdout.toString('utf8')
    const records = raw.split('\0')
    const head = { ref: null as string | null, oid: null as string | null, detached: false, unborn: false }
    let upstream: { ref: string, ahead: number | null, behind: number | null } | null = null
    const groups = { staged: [] as ComponentGitEntry[], modified: [] as ComponentGitEntry[], untracked: [] as ComponentGitEntry[], conflicted: [] as ComponentGitEntry[] }
    const counts = { staged: 0, modified: 0, untracked: 0, conflicted: 0 }
    const refs: Array<[string, FileRef]> = []
    const touched: string[] = []
    let shown = 0
    let chars = 0
    let truncated = false
    const add = (group: keyof typeof groups, entry: Omit<ComponentGitEntry, 'id' | 'path' | 'origPath'>, rawPath: string, origRaw?: string) => {
      counts[group]++
      const size = rawPath.length + (origRaw?.length ?? 0)
      if (shown >= GIT_STATUS_ENTRIES || chars + size > STATUS_PATH_CHARS) { truncated = true; return }
      shown++
      chars += size
      const id = this.id(repo.worktreeId, rawPath)
      groups[group].push({ id, path: display(rawPath, 4096), ...(origRaw !== undefined ? { origPath: display(origRaw, 4096) } : {}), ...entry })
      refs.push([id, { worktreeId: repo.worktreeId, raw: rawPath, ...(origRaw !== undefined ? { origRaw } : {}), ...(group === 'untracked' ? { untracked: '' } : {}) }])
    }
    for (let i = 0; i < records.length; i++) {
      const record = records[i]
      if (!record) continue
      if (record.startsWith('# ')) {
        const [, key, ...rest] = record.split(' ')
        const value = rest.join(' ')
        if (key === 'branch.oid') {
          if (value === '(initial)') head.unborn = true
          else if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) head.oid = value
        } else if (key === 'branch.head') {
          if (value === '(detached)') head.detached = true
          else head.ref = display(value, 512)
        } else if (key === 'branch.upstream') {
          upstream = { ref: display(value, 512), ahead: null, behind: null }
        } else if (key === 'branch.ab' && upstream) {
          const ab = /^\+(\d+) -(\d+)$/.exec(value)
          if (ab) Object.assign(upstream, { ahead: Number(ab[1]), behind: Number(ab[2]) })
        }
        continue
      }
      const type = record[0]
      if (type === '?') {
        const rawPath = record.slice(2)
        touched.push(rawPath)
        add('untracked', { status: 'untracked', kind: rawPath.endsWith('/') ? 'directory' : 'file' }, rawPath)
      } else if (type === '1' || type === '2') {
        const parsed = tokens(record, type === '1' ? 8 : 9)
        if (!parsed) throw new Error('component_git_unavailable')
        const [fields, rawPath] = parsed
        const origRaw = type === '2' ? records[++i] : undefined
        if (type === '2' && origRaw === undefined) throw new Error('component_git_unavailable')
        const [x, y] = [fields[1][0], fields[1][1]]
        const kind = fields[2].startsWith('S') ? 'submodule' as const : 'file' as const
        if (x !== '.') add('staged', { status: LETTER[x] ?? 'modified', kind, stamp: stampOf(`${fields[4]} ${fields[7]}`) }, rawPath, origRaw)
        if (y !== '.') { touched.push(rawPath); add('modified', { status: LETTER[y] ?? 'modified', kind }, rawPath) }
      } else if (type === 'u') {
        const parsed = tokens(record, 10)
        if (!parsed) throw new Error('component_git_unavailable')
        touched.push(parsed[1])
        add('conflicted', { status: 'unmerged', kind: parsed[0][2].startsWith('S') ? 'submodule' : 'file' }, parsed[1])
      }
    }
    if (head.unborn) head.oid = null
    // revision: HEAD, the index file's identity and the status bytes, plus size/mtime of the paths with work-tree
    // changes (status lines do not change while an already-modified file keeps changing). A snapshot id, not a
    // proof of content.
    const revision = createHash('sha256').update(head.oid ?? '-').update('\0').update(head.ref ?? '-').update('\0')
    try { const index = await stat(path.join(repo.gitDir, 'index')); revision.update(`${index.size}:${index.mtimeMs}`) } catch { revision.update('no-index') }
    revision.update('\0').update(raw)
    const stamps = new Map<string, string>()
    for (const rawPath of touched.slice(0, GIT_STATUS_ENTRIES)) {
      const stamp = await fileStamp(repo.root, rawPath)
      revision.update(`\0${stamp}`)
      stamps.set(this.id(repo.worktreeId, rawPath), stampOf(stamp))
    }
    for (const entry of [...groups.modified, ...groups.untracked, ...groups.conflicted]) entry.stamp = stamps.get(entry.id)
    const value = ComponentGitStatusResult.parse({
      revision: revision.digest('hex'),
      repo: { root: display(repo.root, 4096), repoId: repo.repoId, worktreeId: repo.worktreeId, linked: repo.linked },
      head, upstream, operation: await this.operation(repo.gitDir), ...groups, counts, truncated
    })
    for (const [, ref] of refs) if (ref.untracked !== undefined) ref.untracked = value.revision
    return { value, refs }
  }
  // E1 (§25.14): the branches a diff may be based on, without the current one. The default (its upstream, else the main
  // branch) comes first, so the cap never drops it.
  async bases(cwd: string, signal?: AbortSignal) {
    try {
      const ctx: Ctx = { deadline: Date.now() + LOG_MS, signal, forbid: [cwd] }
      const repo = await this.repo(cwd, ctx, false)
      const out = await this.bound(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(HEAD)%00%(upstream)%00%(symref)', 'refs/heads', 'refs/remotes'], ctx)
      if (out.code !== 0) throw new Error('component_git_unavailable')
      const refs = out.stdout.toString('utf8').split('\n').filter(Boolean).map(line => line.split('\0'))
      const current = refs.find(([, head]) => head === '*')
      const bases = refs.filter(([ref, head, , symref]) => head !== '*' && !symref && ComponentGitBaseRef.safeParse(ref).success).map(([ref]) => ref)
      const main = refs.find(([ref]) => ref === 'refs/remotes/origin/HEAD')?.[3]
      const found = [current?.[2], main, 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'].find(ref => ref && bases.includes(ref)) ?? null
      return ComponentGitBases.parse({ bases: [...(found ? [found] : []), ...bases.filter(ref => ref !== found)].slice(0, GIT_BASES), default: found })
    } catch (error) {
      throw translate(error)
    }
  }
  async diff(cwd: string, owner: string, input: ComponentGitDiffInput, signal?: AbortSignal) {
    const params = ComponentGitDiffInput.parse(input)
    try {
      const ref = params.id ? this.files.get(owner)?.get(params.id) : undefined
      if (params.id && !ref) throw new Error('component_not_found')
      // The fs may read an untracked file only for an id the last status of this card listed as untracked.
      const fresh = ref?.untracked !== undefined && this.latest.get(`${owner}\0${ref.worktreeId}`) === ref.untracked
      // Shared only between identical requests of the same card on the same reference (path, original path, mark).
      const scope = `${owner}\0${cwd}\0${JSON.stringify(ref ?? null)}\0${fresh}`
      const key = 'side' in params ? `diff\0${scope}\0${params.side}` : 'base' in params ? `base\0${scope}\0${params.base}` : `commit\0${scope}\0${params.commit}`
      const { value, refs } = await this.exec.shared(key, shared => this.computeDiff(cwd, params, ref, fresh, { deadline: Date.now() + DIFF_MS, signal: shared, forbid: [cwd] }), signal)
      this.remember(owner, refs, false)
      return value
    } catch (error) {
      throw translate(error)
    }
  }
  private async computeDiff(cwd: string, params: ComponentGitDiffInput, ref: FileRef | undefined, fresh: boolean, ctx: Ctx): Promise<{ value: ComponentGitDiffResult, refs: Array<[string, FileRef]> }> {
    const repo = await this.repo(cwd, ctx)
    if (ref && ref.worktreeId !== repo.worktreeId) throw new Error('component_not_found')
    const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '-U3', '--find-renames', '--submodule=short', '--ignore-submodules=dirty']
    const file = (id: string, raw: string, source: { side: 'worktree' | 'index' } | { commit: string } | { base: string }, kind: 'text' | 'binary' | 'large' | 'directory' | 'submodule' | 'conflict' | 'missing', parsed?: ReturnType<typeof parseDiff>) =>
      ({ value: ComponentGitDiffResult.parse({ id, path: display(raw, 4096), source, kind: parsed?.binary ? 'binary' : kind, hunks: parsed && !parsed.binary ? parsed.hunks : [], truncated: parsed?.truncated ?? false }), refs: [] })
    const patch = async (args: string[]) => {
      try {
        const out = await this.bound(repo, args, ctx, DIFF_BYTES)
        if (out.code !== 0) throw new Error('component_git_unavailable')
        return out.stdout.toString('utf8')
      } catch (error) {
        if (error instanceof GitFailure && error.reason === 'overflow') return null
        throw error
      }
    }
    // The changed files of a --name-status -z listing, with the ids that name them.
    const listing = async (args: string[]) => {
      const listed = await this.bound(repo, args, ctx, STATUS_BYTES)
      if (listed.code !== 0) throw new Error('component_git_unavailable')
      const records = listed.stdout.toString('utf8').split('\0')
      const files: ComponentGitEntry[] = []
      const refs: Array<[string, FileRef]> = []
      let truncated = false
      let chars = 0
      for (let i = 0; i < records.length; i++) {
        const code = records[i]
        if (!code || !/^[A-Z]\d*$/.test(code)) continue
        const two = code[0] === 'R' || code[0] === 'C'
        const origRaw = two ? records[++i] : undefined
        const rawPath = records[++i]
        if (rawPath === undefined) break
        const id = this.id(repo.worktreeId, rawPath)
        // A conflicted path is listed twice (U and its work-tree change).
        if (files.at(-1)?.id === id) continue
        if (files.length >= GIT_DIFF_FILES || chars + rawPath.length > STATUS_PATH_CHARS) { truncated = true; continue }
        chars += rawPath.length + (origRaw?.length ?? 0)
        files.push({ id, path: display(rawPath, 4096), ...(origRaw !== undefined ? { origPath: display(origRaw, 4096) } : {}), status: LETTER[code[0]] ?? 'modified', kind: 'file' })
        refs.push([id, { worktreeId: repo.worktreeId, raw: rawPath, ...(origRaw !== undefined ? { origRaw } : {}) }])
      }
      return { files, refs, truncated }
    }
    if ('side' in params) {
      const id = params.id
      const listed = await this.bound(repo, ['ls-files', '-z', '-s', '--', ref!.raw], ctx)
      if (listed.code !== 0) throw new Error('component_git_unavailable')
      const stages = listed.stdout.toString('utf8').split('\0').filter(Boolean).map(record => /^(\d+) [a-f0-9]+ (\d)\t/.exec(record)).filter(match => match !== null)
      if (stages.some(match => match[2] !== '0')) return file(id, ref!.raw, { side: params.side }, 'conflict')
      const submodule = stages.some(match => match[1] === '160000')
      if (params.side === 'worktree' && stages.length === 0) {
        // Not in the index: readable only as an untracked entry of the card's current status, still untracked now
        // (an ignored path is never listed by status, so it is never readable).
        if (ref!.untracked === undefined) return file(id, ref!.raw, { side: params.side }, 'missing')
        if (!fresh) throw new Error('component_not_found')
        const live = await this.bound(repo, ['status', '--porcelain=v2', '-z', '--untracked-files=normal', '--ignore-submodules=all', '--', ref!.raw], ctx)
        if (live.code !== 0) throw new Error('component_git_unavailable')
        if (!live.stdout.toString('utf8').split('\0').includes(`? ${ref!.raw}`)) return file(id, ref!.raw, { side: params.side }, 'missing')
        return { value: await this.untracked(repo, id, ref!.raw, ctx), refs: [] }
      }
      const text = await patch(['diff', ...flags, ...(params.side === 'index' ? ['--cached'] : []), '--', ref!.raw, ...(params.side === 'index' && ref!.origRaw !== undefined ? [ref!.origRaw] : [])])
      if (text === null) return file(id, ref!.raw, { side: params.side }, 'large')
      return file(id, ref!.raw, { side: params.side }, submodule ? 'submodule' : 'text', parseDiff(text, ref!.raw))
    }
    if ('base' in params) {
      // The full ref name (schema) resolved to its commit; only object ids reach merge-base and diff.
      const oid = async (args: string[]) => {
        const out = await this.bound(repo, args, ctx)
        const value = out.stdout.toString('utf8').trim()
        if (out.code !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new Error('component_not_found')
        return value
      }
      const mergeBase = await oid(['merge-base', await oid(['rev-parse', '--verify', '--quiet', '--end-of-options', `${params.base}^{commit}`]), 'HEAD'])
      if (!ref) {
        const all = await listing(['diff', '-z', '--name-status', '--no-ext-diff', '--no-textconv', '--find-renames', '--ignore-submodules=dirty', mergeBase, '--'])
        // Without the index refresh, a file only touched (same content) is listed as modified: a real change is also in
        // the index against the base or in the status, which refreshes in memory.
        const real = new Set<string>()
        for (const [args, from] of [[['diff', '--cached', '-z', '--name-only', '--no-renames', '--ignore-submodules=dirty', mergeBase, '--'], 0], [['status', '--porcelain', '-z', '--untracked-files=no', '--no-renames', '--ignore-submodules=dirty'], 3]] as const) {
          const out = await this.bound(repo, [...args], ctx, STATUS_BYTES)
          if (out.code !== 0) throw new Error('component_git_unavailable')
          for (const record of out.stdout.toString('utf8').split('\0')) real.add(record.slice(from))
        }
        const keep = (index: number) => all.files[index].status !== 'modified' || real.has(all.refs[index][1].raw)
        const files = all.files.filter((_, index) => keep(index)), refs = all.refs.filter((_, index) => keep(index)), truncated = all.truncated
        for (const [index, entry] of files.entries()) entry.stamp = stampOf(await fileStamp(repo.root, refs[index][1].raw))
        return { value: ComponentGitDiffResult.parse({ base: params.base, mergeBase, files, truncated }), refs }
      }
      const text = await patch(['diff', ...flags, mergeBase, '--', ref.raw, ...(ref.origRaw !== undefined ? [ref.origRaw] : [])])
      return file(params.id!, ref.raw, { base: params.base }, text === null ? 'large' : 'text', text === null ? undefined : parseDiff(text, ref.raw))
    }
    // Only an object that is itself a commit: peeled to a commit it must be the very same id (a tag or a tree, or a
    // ref that happens to be named like the hex, is not accepted), and cat-file must call it a commit.
    const peeled = await this.bound(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${params.commit}^{commit}`], ctx)
    if (peeled.code !== 0 || peeled.stdout.toString('utf8').trim() !== params.commit) throw new Error('component_not_found')
    const type = await this.bound(repo, ['cat-file', '-t', params.commit], ctx)
    if (type.code !== 0 || type.stdout.toString('utf8').trim() !== 'commit') throw new Error('component_not_found')
    const parents = await this.bound(repo, ['rev-list', '--parents', '-n', '1', params.commit, '--'], ctx)
    if (parents.code !== 0) throw new Error('component_git_unavailable')
    const parent = parents.stdout.toString('utf8').trim().split(' ')[1] ?? null
    if (parent !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(parent)) throw new Error('component_git_unavailable')
    // A merge is shown against its first parent; a root commit against the empty tree.
    const trees = parent ? [parent, params.commit] : ['--root', params.commit]
    if (!ref) {
      const { files, refs, truncated } = await listing(['diff-tree', '-r', '-z', '--no-commit-id', '--name-status', '--find-renames', '--ignore-submodules=dirty', ...trees])
      return { value: ComponentGitDiffResult.parse({ commit: params.commit, parent, files, truncated }), refs }
    }
    const text = await patch(['diff-tree', '-r', '-p', ...flags, ...trees, '--', ref.raw, ...(ref.origRaw !== undefined ? [ref.origRaw] : [])])
    if (text === null) return file(params.id!, ref.raw, { commit: params.commit }, 'large')
    return file(params.id!, ref.raw, { commit: params.commit }, 'text', parseDiff(text, ref.raw))
  }
  // An untracked file is read by the main (§25.7), never outside the work tree nor under a git dir: the parent and,
  // after opening, the file itself must resolve inside the root and outside the git and common dirs; one handle is
  // opened, checked as a regular file (and as the same file lstat saw) and read for at most 1 MiB + 1 byte. A
  // symlink shows its target text, as git does. The operation's deadline and cancellation hold for every fs call.
  private async untracked(repo: Repo, id: string, raw: string, ctx: Ctx): Promise<ComponentGitDiffResult> {
    const result = (kind: 'text' | 'binary' | 'large' | 'directory' | 'missing', parsed?: ReturnType<typeof parseDiff>) =>
      ComponentGitDiffResult.parse({ id, path: display(raw, 4096), source: { side: 'worktree' }, kind, hunks: parsed?.hunks ?? [], truncated: parsed?.truncated ?? false })
    const step = <T>(work: Promise<T>) => new Promise<T>((resolve, reject) => {
      const left = ctx.deadline - Date.now()
      if (left <= 0) return reject(new GitFailure('timeout'))
      if (ctx.signal?.aborted) return reject(new GitFailure('aborted'))
      const onAbort = () => reject(new GitFailure('aborted'))
      const timer = setTimeout(() => reject(new GitFailure('timeout')), left)
      ctx.signal?.addEventListener('abort', onAbort, { once: true })
      work.then(resolve, reject).finally(() => { clearTimeout(timer); ctx.signal?.removeEventListener('abort', onAbort) })
    })
    const allowed = (target: string) => within(repo.root, target) && !within(repo.gitDir, target) && !within(repo.commonDir, target)
    const full = path.resolve(repo.root, raw)
    if (!within(repo.root, full) || full === repo.root) return result('missing')
    if (raw.split(/[\\/]/).some(segment => segment.replace(/[. ]+$/, '').toLowerCase() === '.git')) return result('missing')
    let content: string
    let handle: FileHandle | undefined
    try {
      if (!allowed(await step(realpath(path.dirname(full))))) return result('missing')
      const info = await step(lstat(full))
      if (info.isSymbolicLink()) content = await step(readlink(full))
      else if (info.isDirectory()) return result('directory')
      else if (!info.isFile()) return result('missing')
      else {
        const opening = open(full, 'r')
        try {
          handle = await step(opening)
        } catch (error) {
          opening.then(late => late.close()).catch(() => {})
          throw error
        }
        const opened = await step(handle.stat())
        if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) return result('missing')
        const buffer = Buffer.alloc(UNTRACKED_BYTES + 1)
        let read = 0
        while (read < buffer.length) {
          const { bytesRead } = await step(handle.read(buffer, read, buffer.length - read, read))
          if (bytesRead === 0) break
          read += bytesRead
        }
        if (!allowed(await step(realpath(full)))) return result('missing')
        if (read > UNTRACKED_BYTES) return result('large')
        const bytes = buffer.subarray(0, read)
        if (bytes.subarray(0, 8000).includes(0)) return result('binary')
        content = bytes.toString('utf8')
      }
    } catch (error) {
      if (error instanceof GitFailure) throw error
      return result('missing')
    } finally {
      await handle?.close().catch(() => {})
    }
    if (content === '') return result('text')
    const lines = content.split('\n')
    const final = content.endsWith('\n')
    if (final) lines.pop()
    const text = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`), ...(final ? [] : ['\\ No newline at end of file'])].join('\n')
    return result('text', parseDiff(text, raw))
  }
  async log(cwd: string, owner: string, input: ComponentGitInput, signal?: AbortSignal) {
    const params = ComponentGitInput.parse(input)
    const start = Date.now()
    const ctx: Ctx = { deadline: start + LOG_MS, signal, forbid: [cwd] }
    // Non-zero exits keep the old shape (an Error with the numeric code) so the checks below read as before.
    const run = async (args: string[]) => {
      const out = await this.run(cwd, args, ctx)
      if (out.code !== 0) throw Object.assign(new Error('git_exit'), { code: out.code })
      return out.stdout.toString('utf8')
    }
    const failed = (error: unknown) => error instanceof GitFailure ? translate(error) : new Error('component_git_unavailable')
    for (const [key, cursor] of this.cursors) {
      if (cursor.expires < start) this.cursors.delete(key)
    }
    let cursor = params.cursor ? this.cursors.get(params.cursor) : undefined
    if (params.cursor && (!cursor || cursor.owner !== owner || cursor.cwd !== cwd)) throw new Error('component_protocol_invalid')
    if (!cursor) {
      try {
        if ((await run(['rev-parse', '--is-inside-work-tree'])).trim() !== 'true') throw Object.assign(new Error(), { code: 0 })
      } catch (error) {
        const code = (error as { code?: unknown }).code
        throw typeof code === 'number' ? new Error('component_git_not_repo') : failed(error)
      }
      let ref: string | null = null
      try {
        ref = (await run(['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim().slice(0, 512)
      } catch (error) {
        if ((error as { code?: unknown }).code !== 1) throw failed(error)
      }
      let hash: string
      try {
        hash = (await run(['rev-parse', '--verify', 'HEAD'])).trim()
      } catch (error) {
        if ((error as { code?: unknown }).code !== 128 || ref === null) throw failed(error)
        // A genuinely unborn branch is empty; corruption/timeouts must not look like an empty repo.
        try {
          await run(['show-ref', '--verify', '--quiet', `refs/heads/${ref}`])
        } catch (missing) {
          if ((missing as { code?: unknown }).code === 1) return ComponentGitResult.parse({ commits: [], next: null, head: { ref, detached: false, oid: null } })
        }
        throw new Error('component_git_unavailable')
      }
      if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('component_git_unavailable')
      cursor = { owner, cwd, hash, skip: 0, ref, expires: start + 60000 }
    }
    let output: string
    try {
      output = await run(['log', '--no-show-signature', '--no-decorate', '--no-color', `--max-count=${Math.min(params.limit + 1, 1001 - cursor.skip)}`, `--skip=${cursor.skip}`, '--format=%H%x00%h%x00%an%x00%aI%x00%s%x00', cursor.hash, '--'])
    } catch (error) {
      throw failed(error)
    }
    const fields = output.split('\0')
    const commits = []
    const clean = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, max)
    for (let i = 0; i + 4 < fields.length; i += 5) {
      commits.push({ hash: fields[i].trim(), short: fields[i + 1], author: clean(fields[i + 2], 256), at: clean(fields[i + 3], 64), subject: clean(fields[i + 4], 2048) })
    }
    const more = commits.length > params.limit && cursor.skip + params.limit < 1000
    let next: string | null = null
    if (more) {
      if (this.cursors.size >= 256) this.cursors.delete(this.cursors.keys().next().value!)
      next = randomUUID()
      if (!this.retired.has(owner)) this.cursors.set(next, { ...cursor, skip: cursor.skip + params.limit })
    }
    return ComponentGitResult.parse({ commits: commits.slice(0, params.limit), next, head: { ref: cursor.ref, detached: cursor.ref === null, oid: cursor.hash } })
  }
  // owner is an instance or `${instance}#${generation}` (GT2): forgetting an instance drops every generation of it.
  forget(owner: string) {
    const ours = (key: string) => key === owner || key.startsWith(`${owner}#`)
    for (const [key, cursor] of this.cursors) {
      if (ours(cursor.owner)) this.cursors.delete(key)
    }
    for (const key of [...this.files.keys()]) if (ours(key)) this.files.delete(key)
  }
  // GT2: an owner whose generation ended. Its ids and cursors go, and an answer still running for it registers
  // nothing (a late response never repopulates a voided binding).
  retire(owner: string) {
    this.forget(owner)
    this.retired.add(owner)
    if (this.retired.size > 4096) this.retired.delete(this.retired.values().next().value!)
  }
}
