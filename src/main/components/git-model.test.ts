import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ComponentManifest } from '../../../packages/protocol/components'

// The Git factory component's pure rules (components/git/model.js, a classic script setting globalThis.GitModel).
type Entry = { id: string, path: string, origPath?: string, status: string, kind: string }
type Line = { type: string, old: number | null, new: number | null, text: string, cut?: boolean, noNewline?: boolean }
type Status = { revision: string, root: string, linked: boolean, truncated: boolean, head: { ref: string | null, oid: string | null, detached: boolean, unborn: boolean }, upstream: { ref: string, ahead: number | null, behind: number | null } | null, operation: string | null, counts: Record<string, number> } & Record<'staged' | 'modified' | 'untracked' | 'conflicted', Entry[]>
type Diff = { id: string, path: string, kind: string, truncated: boolean, hunks: { hunkId: string, header: string, section: string, lines: Line[] }[] }
type Anchor = { path: string, side: string, line: number, key: string, excerpt: string[] }
type Stored = { comments: { id: string, at: number, text: string }[], seen: Map<string, string> }
type Hint = { short: string, next: string }
type Named ={ id: string, label: string }
type Prefs = { mode: string, picks: Map<string, string> }
type Model = {
  BUDGET: Record<string, number>, MAX_DIFFS: number, ROW: number, FOLD_LINES: number
  bytes(value: unknown): number
  parseRequest(payload: unknown): null | { op: string, id?: string }
  code(error: unknown): string
  problem(error: unknown): { phase: string, text: string, agent: string }
  parseStatus(raw: unknown): Status | null
  parseDiff(raw: unknown): Diff | null
  parseLog(raw: unknown): null | { commits: { hash: string }[], next: string | null, head: unknown }
  parseBases(raw: unknown): null | { bases: string[], default: string | null }
  parseBaseFiles(raw: unknown): null | { files: Entry[], truncated: boolean, mergeBase: string }
  baseLabel(ref: string): string
  MAX_REVIEWS: number
  lineKey(path: string, line: Line): string
  anchorFor(diff: Diff, hunk: number, at: number): Anchor
  anchorLabel(anchor: Anchor): string
  reviewValue(status: Status, comments: (Anchor & { scope: string, text: string })[], sampledAt: string, stamps?: Map<string, string>, mode?: string): null | { comments: unknown[] }
  DISPATCH: number
  editComment(comment: object, text: string, at: number): object
  readerOf(agents: Named[], label: string): string | null
  isReader(reader: unknown, name: string): boolean
  reviewInline(status: Status, comments: (Anchor & { scope: string, text: string })[], stamps: Map<string, string> | undefined, mode: string): string | null
  ownerAgent(targets: { targets: Named[], bound: string | null }, agents: Named[]): Named | null
  pickAgent(agents: Named[], owner: Named | null, picked: { id?: string, label: string } | null, bound: string | null): Named | null
  recipientNote(agent: Named | null, owner: Named | null): { warn: boolean, text: string }
  parsePrefs(raw: unknown): Prefs
  storedPrefs(prefs: Prefs): { mode: string, picks: [string, string][] }
  storedReview(comments: object[], seen: Map<string, string>): { comments: object[], seen: [string, string][] }
  parseReview(raw: unknown): Stored
  mergeReview(stored: Stored, mine: Stored & { known: Set<string>, marks: Map<string, string> }): Stored & { known: Set<string> }
  outdated(comment: object, stamps: Map<string, string> | undefined): boolean
  reviewText(key: string, count: number, mode: string): string
  reviewOutcome(receipt: { state: string } | null, label: string, reference?: boolean):{ step: string, text: string }
  parseCommitFiles(raw: unknown): null | { files: Entry[], truncated: boolean }
  branchText(status: Status): string
  syncText(status: Status): string
  operationText(status: Status): string
  GROUPS: { key: string, label: string, short: string, hint: string }[]
  syncHint(status: Status): Hint | null
  operationHint(status: Status): Hint | null
  hintText(hint: Hint | null): string
  headerHint(status: Status): string
  totalCount(status: Status): number
  sideFor(status: Status, id: string): string | null
  hasSide(status: Status, id: string, side: string): boolean
  bindProblem(error: unknown): string
  targetLabel(target: { label: string }): string
  parseTargets(raw: unknown): null | { targets: { id: string, label: string, bound: boolean }[], bound: string | null }
  parseGitEvent(value: unknown): null | { revision: string | null, watching: boolean, target: string | null }
  entryLabel(entry: Entry): string
  statusValue(status: Status, info: { sampledAt: string }): Record<string, unknown>
  changesValue(status: Status, sampledAt: string): Record<string, unknown> & Record<'staged' | 'modified' | 'untracked' | 'conflicted', unknown[]>
  logValue(commits: unknown[], more: boolean, head: unknown, sampledAt: string): { commits: unknown[], more: boolean }
  diffValue(diff: Diff, entry: Entry | null, sampledAt: string): { hunks: { lines: string[] }[], truncated: boolean }
  initialFolded(diff: Diff): Set<number>
  flatten(diff: Diff, folded: Set<number>): { rows: { kind: string, type?: string, text: string, folded?: boolean }[], maxLen: number }
  windowFor(total: number, scrollTop: number, viewport: number, pad?: number): { first: number, last: number }
  diffNote(diff: { kind: string }): string
  requestsValue(items: unknown[]): { items: unknown[] }
  evictDiffs(order: string[]): string[]
  when(iso: string): string
}
const root = join(__dirname, '..', '..', '..', 'components', 'git')
let M: Model
beforeAll(() => {
  new Function(readFileSync(join(root, 'model.js'), 'utf8'))()
  M = (globalThis as unknown as { GitModel: Model }).GitModel
})
const id = (n: number) => n.toString(16).padStart(32, '0')
const entry = (n: number, extra: Partial<Entry> = {}): Entry => ({ id: id(n), path: `src/f${n}.ts`, status: 'modified', kind: 'file', ...extra })
const status = (extra: Record<string, unknown> = {}) => ({
  revision: 'r1', repo: { root: 'C:\\repo', repoId: 'a', worktreeId: 'b', linked: false },
  head: { ref: 'main', oid: 'a'.repeat(40), detached: false, unborn: false }, upstream: { ref: 'origin/main', ahead: 1, behind: 2 }, operation: null,
  staged: [entry(1, { status: 'added' })], modified: [entry(1), entry(2)], untracked: [entry(3, { status: 'untracked' })], conflicted: [],
  counts: { staged: 1, modified: 2, untracked: 1, conflicted: 0 }, truncated: false, ...extra
})
const line = (type: string, n: number, text: string, extra: object = {}): Line => ({ type, old: type === 'add' ? null : n, new: type === 'del' ? null : n, text, ...extra })
const diff = (hunks = 2, per = 3): Diff => ({
  id: id(1), path: 'src/f1.ts', kind: 'text', truncated: false,
  hunks: Array.from({ length: hunks }, (_, h) => ({ hunkId: String(h).padStart(32, '0'), header: `@@ -${h},${per} +${h},${per} @@`, section: 'fn()', lines: Array.from({ length: per }, (_, i) => line(i === 1 ? 'add' : 'context', i, `linha ${h}.${i}`)) }))
})

describe('components/git', () => {
  it('has a manifest the host accepts, asks only for git, dispatch and storage and declares the three exposes and the messages', () => {
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.id).toBe('git')
    expect(manifest.requests).toEqual({ git: true, dispatch: true, storage: true })
    expect(manifest.exposes!.map(expose => expose.key)).toEqual(['status', 'changes', 'log', 'requests'])
    expect(manifest.messages!.description).toContain('diff')
  })

  it('never draws repository text as HTML', () => {
    for (const file of ['git.js', 'model.js']) expect(readFileSync(join(root, file), 'utf8')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
  })

  it('accepts only the two strict message shapes', () => {
    expect(M.parseRequest({ op: 'refresh' })).toEqual({ op: 'refresh' })
    expect(M.parseRequest({ op: 'diff', id: id(7) })).toEqual({ op: 'diff', id: id(7) })
    expect(M.parseRequest({ op: 'diff', id: id(7), side: 'index' })).toEqual({ op: 'diff', id: id(7), side: 'index' })
    expect(M.parseRequest({ op: 'diff', id: id(7), side: 'worktree' })).toEqual({ op: 'diff', id: id(7), side: 'worktree' })
    for (const bad of [null, [], 'diff', {}, { op: 'refresh', x: 1 }, { op: 'diff' }, { op: 'diff', id: 'abc' }, { op: 'diff', id: 'A'.repeat(32) }, { op: 'diff', id: id(7), side: 'both' }, { op: 'diff', id: id(7), side: 'index', x: 1 }, { op: 'diff', side: 'index' }, { op: 'diff', id: `${id(7)}\n` }, { op: 'log' }, { op: 'diff', id: 5 }]) {
      expect(M.parseRequest(bad)).toBeNull()
    }
  })

  it('maps the host codes to states and keeps a short closed set for agents', () => {
    expect(M.problem(new Error('component_git_not_repo'))).toMatchObject({ phase: 'norepo', agent: 'git_not_repo' })
    expect(M.problem(new Error('Error: component_git_unavailable'))).toMatchObject({ phase: 'nogit', agent: 'git_unavailable' })
    expect(M.problem(new Error('component_git_refused'))).toMatchObject({ phase: 'refused', agent: 'git_refused' })
    expect(M.problem(new Error('component_permission_denied')).phase).toBe('denied')
    expect(M.problem(new Error('qualquer coisa'))).toMatchObject({ phase: 'error', agent: 'git_failed' })
    expect(M.code('x component_not_found y')).toBe('component_not_found')
  })

  it('reads the status defensively and writes the header texts', () => {
    const parsed = M.parseStatus(status())!
    expect(M.branchText(parsed)).toBe('main')
    expect(M.syncText(parsed)).toBe('↑1 ↓2 origin/main')
    expect(M.totalCount(parsed)).toBe(4)
    expect(M.parseStatus({})).toBeNull()
    expect(M.parseStatus(null)).toBeNull()
    const odd = M.parseStatus(status({
      head: { ref: null, oid: 'b'.repeat(40), detached: true, unborn: false }, upstream: { ref: 'origin/gone', ahead: null, behind: null }, operation: 'rebase',
      staged: [entry(1), { id: 'nope', path: 'x' }, null, 5], counts: { staged: 9 }
    }))!
    expect(M.branchText(odd)).toBe('HEAD destacado (bbbbbbb)')
    expect(M.syncText(odd)).toBe('origin/gone (sumiu)')
    expect(M.operationText(odd)).toBe('rebase em andamento')
    expect(odd.staged).toHaveLength(1)
    // The host's total wins over the list it cut.
    expect(odd.counts.staged).toBe(9)
    expect(M.operationText(M.parseStatus(status({ operation: 'hack' }))!)).toBe('')
    expect(M.branchText(M.parseStatus(status({ head: { ref: 'dev', oid: null, detached: false, unborn: true } }))!)).toBe('dev (sem commits)')
    expect(M.syncText(M.parseStatus(status({ upstream: null }))!)).toBe('sem upstream')
    expect(M.entryLabel({ ...entry(1), origPath: 'old.ts', status: 'renamed' })).toBe('old.ts → src/f1.ts')
    expect(M.entryLabel(entry(1, { path: 'dir', kind: 'directory' }))).toBe('dir/')
  })

  it('explains the server, the operation and the groups in plain words, with the usual command', () => {
    const at = (extra: Record<string, unknown>) => M.parseStatus(status(extra))!
    const sync = (ahead: number | null, behind: number | null) => M.syncHint(at({ upstream: { ref: 'origin/main', ahead, behind } }))!
    expect(sync(1, 2)).toMatchObject({ short: '1 commit seu ainda não enviado; 2 do servidor que você ainda não tem.' })
    expect(sync(1, 2).next).toMatch(/git pull.*git push.*git fetch/)
    expect(sync(3, 0).short).toBe('3 commits seus ainda não enviados.')
    expect(sync(0, 1).short).toBe('1 commit do servidor que você ainda não tem.')
    expect(sync(0, 0)).toMatchObject({ short: '', next: expect.stringContaining('Em dia com origin/main') })
    expect(sync(null, null).short).toContain('não foi encontrada')
    expect(M.syncHint(at({ upstream: null }))!.next).toContain('git push -u origin main')
    expect(M.syncHint(at({ upstream: null, head: { ref: null, oid: null, detached: true, unborn: false } }))).toBeNull()
    // Every operation has a next step; conflicts come first, and the operation wins the visible line.
    for (const operation of ['merge', 'rebase', 'am', 'cherry-pick', 'revert', 'bisect']) expect(M.hintText(M.operationHint(at({ operation })))).toMatch(new RegExp(`\\(${operation}\\).*git `))
    const stuck = at({ operation: 'rebase', conflicted: [entry(4)], counts: { conflicted: 1 } })
    expect(M.headerHint(stuck)).toMatch(/Resolva os conflitos.*git add <arquivo>.*git rebase --continue.*git rebase --abort/)
    expect(M.headerHint(at({ operation: 'merge' }))).toContain('Para continuar: git commit.')
    expect(M.operationHint(at({}))).toBeNull()
    expect(M.headerHint(at({ upstream: { ref: 'origin/main', ahead: 0, behind: 0 } }))).toBe('')
    expect(M.GROUPS.find(group => group.key === 'staged')).toMatchObject({ label: 'Preparados (staged)', short: 'entra no próximo commit' })
    expect(M.GROUPS.every(group => group.short && group.hint)).toBe(true)
  })

  it('picks the side of a file for an agent: work tree first, index only when only staged', () => {
    const parsed = M.parseStatus(status())!
    expect(M.sideFor(parsed, id(1))).toBe('worktree')
    expect(M.sideFor(parsed, id(3))).toBe('worktree')
    const stagedOnly = M.parseStatus(status({ modified: [], counts: { staged: 1 } }))!
    expect(M.sideFor(stagedOnly, id(1))).toBe('index')
    expect(M.sideFor(parsed, id(99))).toBeNull()
    // The id is in staged and modified: the message may name the side, and only a side that has the id counts.
    expect(M.hasSide(parsed, id(1), 'index')).toBe(true)
    expect(M.hasSide(parsed, id(1), 'worktree')).toBe(true)
    expect(M.hasSide(parsed, id(2), 'index')).toBe(false)
    expect(M.hasSide(parsed, id(3), 'index')).toBe(false)
    expect(M.hasSide(parsed, id(1), 'other')).toBe(false)
  })

  it('reads the git event and the terminal targets defensively', () => {
    expect(M.parseGitEvent({ revision: 'r', watching: true, target: 'a'.repeat(24) })).toEqual({ revision: 'r', watching: true, target: 'a'.repeat(24) })
    expect(M.parseGitEvent({ revision: null, watching: 'yes', target: 5 })).toEqual({ revision: null, watching: false, target: null })
    expect(M.parseGitEvent(null)).toBeNull()
    const ok = 'b'.repeat(24)
    expect(M.parseTargets({ targets: [{ id: ok, label: 'Terminal 1', bound: true }, { id: 'nope', label: 'x' }, null], bound: ok })).toEqual({ targets: [{ id: ok, label: 'Terminal 1', bound: true }], bound: ok })
    // A bound id that is not in the list is not believed.
    expect(M.parseTargets({ targets: [], bound: ok })!.bound).toBeNull()
    expect(M.parseTargets({ targets: 'x' })).toBeNull()
    expect(M.targetLabel({ label: 'Terminal 1' })).toBe('Terminal 1 · pasta de origem')
    expect(M.bindProblem(new Error('component_not_found'))).toContain('não está mais ligado')
    expect(M.bindProblem(new Error('component_git_not_repo'))).toContain('nasceu')
    expect(M.bindProblem(new Error('component_git_binding_refused'))).toContain('recusado')
    expect(M.problem(new Error('component_git_binding_refused')).phase).toBe('refused')
  })

  it('keeps the head oid of a log page', () => {
    const parsed = M.parseLog({ commits: [], next: null, head: { ref: 'main', detached: false, oid: 'a'.repeat(40) } })!
    expect(parsed.head).toEqual({ ref: 'main', detached: false, oid: 'a'.repeat(40) })
  })

  it('keeps the values agents read inside the host budgets, flagging what it cut', () => {
    const many = Array.from({ length: 1000 }, (_, n) => entry(n, { path: 'pasta/muito/longa/' + 'x'.repeat(80) + n }))
    const big = M.parseStatus(status({ modified: many, counts: { staged: 1, modified: 1000, untracked: 1, conflicted: 0 } }))!
    const value = M.changesValue(big, 'agora')
    expect(M.bytes(value)).toBeLessThanOrEqual(M.BUDGET.changes)
    expect(value.truncated).toBe(true)
    expect(value.modified.length).toBeLessThan(1000)
    expect(value.counts).toEqual(big.counts)
    expect(M.bytes(M.statusValue(big, { sampledAt: 'agora' }))).toBeLessThan(M.BUDGET.status)
    expect(M.changesValue(M.parseStatus(status())!, 'agora').truncated).toBe(false)
  })

  it('lists the log first page for agents and shrinks it to its budget', () => {
    const commits = Array.from({ length: 30 }, (_, n) => ({ hash: n.toString(16).padStart(40, '0'), short: 'abc1234', author: 'Ana', at: '2026-12-09T10:00:00Z', subject: 's'.repeat(2000) }))
    const value = M.logValue(commits, false, { ref: 'main', detached: false }, 'agora')
    expect(M.bytes(value)).toBeLessThanOrEqual(M.BUDGET.log)
    expect(value.commits.length).toBeLessThanOrEqual(20)
    expect(value.more).toBe(true)
    expect(M.logValue(commits.slice(0, 2).map(c => ({ ...c, subject: 'ok' })), false, null, 'agora').more).toBe(false)
    const parsed = M.parseLog({ commits: [{ hash: 'x' }, { hash: 'a'.repeat(40), short: 'aaaaaaa', author: 'A', at: 't', subject: 'm' }], next: null, head: { ref: 'main', detached: false } })!
    expect(parsed.commits).toHaveLength(1)
    expect(M.parseLog({ commits: 3 })).toBeNull()
    expect(M.parseCommitFiles({ files: [entry(1), { id: 'zz' }], truncated: true })).toEqual({ files: [entry(1)], truncated: true })
  })

  it('shapes a diff for agents as signed lines, dropping hunks from the tail past the budget', () => {
    const small = M.diffValue(M.parseDiff(diff())!, entry(1), 'agora')
    expect(small.hunks[0].lines).toEqual([' linha 0.0', '+linha 0.1', ' linha 0.2'])
    expect(small.truncated).toBe(false)
    const huge = diff(40, 100)
    for (const hunk of huge.hunks) for (const each of hunk.lines) each.text = 'x'.repeat(200)
    const cut = M.diffValue(M.parseDiff(huge)!, null, 'agora')
    expect(M.bytes(cut)).toBeLessThanOrEqual(M.BUDGET.diff)
    expect(cut.truncated).toBe(true)
    expect(cut.hunks.length).toBeLessThan(40)
    const one = diff(1, 5000)
    for (const each of one.hunks[0].lines) each.text = 'y'.repeat(100)
    expect(M.bytes(M.diffValue(M.parseDiff(one)!, null, 'agora'))).toBeLessThanOrEqual(M.BUDGET.diff)
  })

  it('reads a diff defensively', () => {
    expect(M.parseDiff(null)).toBeNull()
    expect(M.parseDiff({ id: 'x', hunks: 'no' })).toBeNull()
    const parsed = M.parseDiff({ id: id(1), path: 'p', kind: 'weird', hunks: [{ hunkId: 'h', header: '@@', section: '', lines: [{ type: 'evil', text: 'a' }, { type: 'add', old: null, new: 1, text: '<img src=x onerror=alert(1)>', cut: true }, { type: 'del', old: 2, new: null }] }] })!
    expect(parsed.kind).toBe('text')
    expect(parsed.hunks[0].lines).toHaveLength(1)
    expect(parsed.hunks[0].lines[0].text).toBe('<img src=x onerror=alert(1)>')
  })

  it('flattens a diff into rows, folds big ones and windows what to draw', () => {
    const open = M.flatten(M.parseDiff(diff())!, new Set())
    expect(open.rows.map(row => row.kind)).toEqual(['hunk', 'line', 'line', 'line', 'hunk', 'line', 'line', 'line'])
    expect(open.rows[0].text).toBe('@@ -0,3 +0,3 @@ fn()')
    const closed = M.flatten(M.parseDiff(diff())!, new Set([1]))
    expect(closed.rows).toHaveLength(5)
    expect(closed.rows[4]).toMatchObject({ kind: 'hunk', folded: true })
    const marked = M.flatten(M.parseDiff({ ...diff(1, 1), hunks: [{ ...diff(1, 1).hunks[0], lines: [line('add', 1, 'x', { cut: true, noNewline: true })] }] })!, new Set())
    expect(marked.rows[1].text).toContain('[linha cortada]')
    expect(M.initialFolded(M.parseDiff(diff(3, 10))!).size).toBe(0)
    expect([...M.initialFolded(M.parseDiff(diff(5, M.FOLD_LINES))!)]).toEqual([1, 2, 3, 4])
    expect(M.windowFor(10000, 0, 360, 10)).toEqual({ first: 0, last: 30 })
    expect(M.windowFor(10000, M.ROW * 500, 360, 10)).toEqual({ first: 490, last: 530 })
    expect(M.windowFor(20, M.ROW * 500, 360, 10).last).toBe(20)
  })

  it('has a note for every diff that has no lines', () => {
    for (const kind of ['binary', 'large', 'directory', 'submodule', 'conflict', 'missing']) expect(M.diffNote({ kind })).not.toBe('')
    expect(M.diffNote({ kind: 'text' })).toBe('')
  })

  it('keeps requests and pinned diffs bounded', () => {
    const items = Array.from({ length: 24 }, (_, n) => ({ requestId: String(n), agent: 'a'.repeat(80), note: 'n'.repeat(600) }))
    expect(M.bytes(M.requestsValue(items))).toBeLessThanOrEqual(M.BUDGET.requests)
    expect(M.requestsValue(items.slice(0, 1)).items).toHaveLength(1)
    expect(M.evictDiffs(['a', 'b', 'c'])).toEqual([])
    expect(M.evictDiffs(['a', 'b', 'c', 'd', 'e'])).toEqual(['a', 'b'])
    // Four fixed keys plus the pinned diffs and the reviews stay under the instance's 256 KiB and 32 keys.
    expect(M.BUDGET.status + M.BUDGET.changes + M.BUDGET.log + M.BUDGET.requests + M.MAX_DIFFS * M.BUDGET.diff + M.MAX_REVIEWS * M.BUDGET.review).toBeLessThan(262144)
  })

  it('reads the bases and the files since one', () => {
    expect(M.parseBases({ bases: ['refs/remotes/origin/main', 3], default: 'refs/heads/gone' })).toEqual({ bases: ['refs/remotes/origin/main'], default: null })
    expect(M.parseBases(null)).toBeNull()
    expect(M.baseLabel('refs/remotes/origin/main')).toBe('origin/main')
    expect(M.parseBaseFiles({ files: [entry(1, { stamp: 'f'.repeat(16) } as object)], truncated: false, mergeBase: 'a' })).toEqual({ files: [{ ...entry(1), stamp: 'f'.repeat(16) }], truncated: false, mergeBase: 'a' })
    expect(M.parseBaseFiles({ files: [] })).toBeNull()
  })

  it('anchors a comment to its line and builds one bounded review for the agent', () => {
    const shown: Diff = { ...diff(1, 1), hunks: [{ hunkId: 'h', header: '@@', section: '', lines: [line('context', 4, 'a'), line('del', 5, 'velho'), line('add', 5, 'novo'), line('context', 6, 'b')] }] }
    const removed = M.anchorFor(shown, 0, 1), added = M.anchorFor(shown, 0, 2)
    expect(removed).toMatchObject({ path: 'src/f1.ts', side: 'old', line: 5, excerpt: [' a', '-velho', '+novo'] })
    expect(added).toMatchObject({ side: 'new', line: 5, excerpt: ['-velho', '+novo', ' b'] })
    expect(M.anchorLabel(added)).toBe('src/f1.ts:5')
    expect(M.anchorLabel(removed)).toContain('linha removida')
    expect(added.key).toBe(M.lineKey('src/f1.ts', shown.hunks[0].lines[2]))
    expect(added.key).not.toBe(M.lineKey('src/f1.ts', line('add', 5, 'outro')))
    const comment = { ...added, scope: 'desde origin/main', text: 'Por quê?' }
    expect(M.reviewValue(M.parseStatus(status())!, [comment], 'agora')).toEqual({ source: 'git', kind: 'review', mode: 'change', root: 'C:\\repo', branch: 'main', sampledAt: 'agora',
      comments: [{ path: 'src/f1.ts', line: 5, side: 'new', diff: 'desde origin/main', excerpt: added.excerpt, comment: 'Por quê?' }] })
    expect(M.reviewValue(M.parseStatus(status())!, Array.from({ length: 20 }, () => ({ ...comment, text: 'x'.repeat(2000) })), 'agora')).toBeNull()
    // What the host accepts in a dispatch: one plain line up to 1 KiB.
    for (const mode of ['change', 'ask']) {
      const text = M.reviewText('review.mabc1234', 999, mode)
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024)
      expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
      expect(text).toContain('chave review.mabc1234 ')
      expect(M.parseRequest(JSON.parse(text.match(/\{"op".*?\}/)![0]))).toEqual({ op: 'read', review: 'review.mabc1234' })
    }
  })

  it('sends the comments inside the message when they fit, in one plain line and losing nothing', () => {
    const now = M.parseStatus(status())!
    const text = 'Por quê?\nLinha\u2028dois \u{1f468}\u200d\u{1f469} \u{e0001}'
    const comment = { ...M.anchorFor(diff(1, 3), 0, 1), scope: 'staged', text }
    const items = (message: string | null) => JSON.parse(message!.slice(message!.indexOf(' Itens: ') + 8))
    const message = M.reviewInline(now, [comment], undefined, 'change')!
    expect(message).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
    expect(items(message)).toEqual({ root: 'C:\\repo', branch: 'main', comments: [{ path: 'src/f1.ts', line: 1, diff: 'staged', excerpt: comment.excerpt, comment: text }] })
    // The excerpt goes first, but not that of a removed line; past the limit the review has to be exposed.
    const wide = { ...comment, text: 'ok', excerpt: ['x'.repeat(160), 'y'.repeat(160), 'z'.repeat(160)] }
    const cut = M.reviewInline(now, [wide, { ...wide, line: 9 }], undefined, 'change')
    expect(Buffer.byteLength(cut!)).toBeLessThanOrEqual(M.DISPATCH)
    expect(items(cut).comments.map((each: object) => 'excerpt' in each)).toEqual([false, false])
    expect(M.reviewInline(now, [{ ...wide, side: 'old' }, { ...wide, side: 'old' }], undefined, 'change')).toBeNull()
    expect(M.reviewInline(now, [{ ...comment, text: 'é'.repeat(600) }], undefined, 'change')).toBeNull()
  })

  it('tells the agent not to touch files when the person only asks', () => {
    const now = M.parseStatus(status())!, comment = { ...M.anchorFor(diff(1, 3), 0, 1), scope: 'staged', text: 'Por quê?' }
    const ask = [M.reviewInline(now, [comment], undefined, 'ask')!, M.reviewText('review.a', 1, 'ask')], change = [M.reviewInline(now, [comment], undefined, 'change')!, M.reviewText('review.a', 1, 'change')]
    for (const text of ask) { expect(text).toContain('não altere nenhum arquivo'); expect(text).not.toContain('Atenda cada item') }
    for (const text of change) { expect(text).toContain('Atenda cada item'); expect(text).not.toContain('não altere') }
    expect(M.reviewValue(now, [comment], 'agora', undefined, 'ask')).toMatchObject({ mode: 'ask' })
  })

  it('accepts the message that a review was read, and only its exact shape', () => {
    expect(M.parseRequest({ op: 'read', review: 'review.mabc1' })).toEqual({ op: 'read', review: 'review.mabc1' })
    for (const bad of [{ op: 'read' }, { op: 'read', review: 'status' }, { op: 'read', review: 'review.' }, { op: 'read', review: 'review.a\n' }, { op: 'read', review: 'review.a', x: 1 }]) expect(M.parseRequest(bad)).toBeNull()
  })

  it('forgets that a comment was sent once its text changes', () => {
    expect(M.editComment({ id: 'c1', at: 1, text: 'velho', path: 'a', sentTo: 'Ana', sentKey: 'review.a' }, 'novo', 2)).toEqual({ id: 'c1', at: 2, text: 'novo', path: 'a' })
  })

  it('takes a read only from the whole name of one agent, never from a name that may be cut', () => {
    const named = (label: string) => ({ id: label, label }), cut = 'a'.repeat(80)
    expect(M.readerOf([named('Ana'), named('Bia')], 'Ana')).toBe('Ana')
    expect(M.readerOf([named('Ana'), named('Ana')], 'Ana')).toBeNull()
    expect(M.readerOf([named(cut)], cut)).toBeNull()
    expect(M.isReader('Ana', 'Ana')).toBe(true)
    for (const [reader, name] of [['Ana', 'Ana 2'], ['Ana', ''], [null, 'Ana'], ['', ''], [undefined, '']] as const) expect(M.isReader(reader, name)).toBe(false)
  })

  it('picks who receives: the choice made here, the agent of the followed folder, never just the first', () => {
    const ana = { id: 'a1', label: 'Ana' }, bia = { id: 'b1', label: 'Bia' }, agents = [ana, bia]
    const follow = (bound: string | null, ...labels: string[]) => ({ targets: labels.map(label => ({ id: `t-${label}`, label })), bound })
    expect(M.ownerAgent(follow('t-Bia', 'Ana', 'Bia'), agents)).toBe(bia)
    expect(M.ownerAgent(follow(null, 'Ana', 'Bia'), agents)).toBeNull()
    // A terminal, or a name on two cards: nobody is taken for the agent of the folder.
    expect(M.ownerAgent(follow('t-Terminal 1', 'Terminal 1', 'Bia'), agents)).toBeNull()
    expect(M.ownerAgent(follow('t-Bia', 'Bia', 'Bia'), agents)).toBeNull()
    expect(M.ownerAgent(follow('t-Bia', 'Bia'), [bia, { id: 'b2', label: 'Bia' }])).toBeNull()
    expect(M.pickAgent(agents, bia, null, 't-Bia')).toBe(bia)
    expect(M.pickAgent(agents, bia, { id: 'a1', label: 'Ana' }, 't-Bia')).toBe(ana)
    // From the storage only the name comes; an agent that is gone falls back.
    expect(M.pickAgent(agents, bia, { label: 'Ana' }, 't-Bia')).toBe(ana)
    expect(M.pickAgent(agents, bia, { id: 'x', label: 'Saiu' }, 't-Bia')).toBe(bia)
    expect(M.pickAgent(agents, null, null, null)).toBeNull()
    expect(M.pickAgent([ana], null, null, null)).toBe(ana)
    expect(M.pickAgent([ana], null, null, 't-Terminal 1')).toBeNull()
    expect(M.recipientNote(ana, bia)).toEqual({ warn: true, text: 'Atenção: esta é a pasta de Bia, mas quem vai receber é Ana.' })
    expect(M.recipientNote(bia, bia).warn).toBe(false)
    expect(M.recipientNote(ana, null).text).toContain('Vai para Ana')
    expect(M.recipientNote(null, bia).warn).toBe(true)
  })

  it('remembers the mode and the choice per worktree, bounded', () => {
    expect(M.parsePrefs(null)).toEqual({ mode: 'change', picks: new Map() })
    expect(M.parsePrefs({ mode: 'x', picks: [['w', 'Ana'], ['w'], 3] })).toEqual({ mode: 'change', picks: new Map([['w', 'Ana']]) })
    const stored = M.storedPrefs({ mode: 'ask', picks: new Map(Array.from({ length: 60 }, (_, n) => [`w${n}`, 'Ana'])) })
    expect(stored.picks).toHaveLength(50)
    expect(stored.picks.at(-1)![0]).toBe('w59')
    expect(M.parsePrefs(JSON.parse(JSON.stringify(stored))).mode).toBe('ask')
  })

  it('stores comments and marks and reads them back defensively', () => {
    const comment = { ...M.anchorFor(diff(1, 3), 0, 1), scope: 'staged', text: 'ok', id: 'c1', at: 1 }
    const stored = JSON.parse(JSON.stringify(M.storedReview([comment], new Map([['index:a', 's']]))))
    expect(M.parseReview(stored)).toEqual({ comments: [comment], seen: new Map([['index:a', 's']]) })
    expect(M.parseReview(null)).toEqual({ comments: [], seen: new Map() })
    expect(M.parseReview({ comments: [null, { text: 'x' }, { ...comment, excerpt: [1] }], seen: [['a'], 3, ['a', 1]] })).toEqual({ comments: [], seen: new Map() })
  })

  it('drops the oldest marks so the stored value never passes the host limit', () => {
    const marks = new Map(Array.from({ length: 3000 }, (_, n) => [`worktree:src/${'é'.repeat(20)}${n}`, 'a'.repeat(16)]))
    const few = M.storedReview([], marks)
    expect(few.seen.length).toBeGreaterThan(50)
    expect(few.seen.at(-1)![0]).toMatch(/2999$/)
    expect(M.bytes(few)).toBeLessThan(17000)
    expect(M.bytes(M.storedReview([{ text: 'x'.repeat(60000) }], marks))).toBeLessThan(65536)
  })

  it('merges with what another card stored: nothing lost, nothing removed comes back', () => {
    const c = (name: string, at = 1, text = name) => ({ id: name, at, text })
    const seen = new Map<string, string>()
    // Both knew a, b and c. The other card removed (or sent) b and added d; this one removed c and wrote e.
    const mine = { comments: [c('a', 5, 'editado'), c('b'), c('e')], seen, known: new Set(['a', 'b', 'c']), marks: new Map([['k1', 's2'], ['k2', '']]) }
    const merged = M.mergeReview({ comments: [c('a'), c('c'), c('d')], seen: new Map([['k1', 's1'], ['k2', 's'], ['k3', 's']]) }, mine)
    expect(merged.comments).toEqual([c('a', 5, 'editado'), c('d'), c('e')])
    expect([...merged.seen]).toEqual([['k3', 's'], ['k1', 's2']])
    // Read again before anything was written: the same result, c still gone.
    const again = M.mergeReview({ comments: [c('a'), c('c'), c('d')], seen }, { ...mine, ...merged })
    expect(again.comments.map(each => each.id)).toEqual(['a', 'd', 'e'])
    expect(M.mergeReview({ comments: [c('a', 9, 'deles')], seen }, { ...mine, comments: [c('a', 5)] }).comments).toEqual([c('a', 9, 'deles')])
  })

  it('marks a comment as outdated when its file changed or left the diff, also for the agent', () => {
    const comment = { ...M.anchorFor(diff(1, 3), 0, 1), scope: 'staged', text: 'ok', tree: 'index', stamp: 's1' }
    expect(M.outdated(comment, new Map([['index:src/f1.ts', 's1']]))).toBe(false)
    expect(M.outdated(comment, undefined)).toBe(false)
    expect(M.outdated(comment, new Map([['worktree:src/f1.ts', 's1']]))).toBe(true)
    const value = (stamp: string) => M.reviewValue(M.parseStatus(status())!, [comment], 'agora', new Map([['index:src/f1.ts', stamp]]))!.comments[0]
    expect(value('s2')).toMatchObject({ outdated: true })
    expect(value('s1')).not.toHaveProperty('outdated')
  })

  it('empties the list only when the request was delivered', () => {
    const step = (state: string) => M.reviewOutcome({ state }, 'Codex').step
    expect(['pending', 'sending'].map(step)).toEqual(['wait', 'wait'])
    expect(step('confirmed')).toBe('sent')
    expect(M.reviewOutcome({ state: 'confirmed' }, 'Codex', true).text).toContain('avisar que leu')
    expect(['denied', 'expired', 'failed_unsent', 'uncertain'].map(step)).toEqual(['keep', 'keep', 'keep', 'keep'])
  })

  it('formats commit times and leaves a non-date as plain text', () => {
    expect(M.when('2026-12-09T10:30:00Z')).toMatch(/^\d{2}\/\d{2}\/2026 \d{2}:\d{2}$/)
    expect(M.when('ontem')).toBe('ontem')
  })
})
