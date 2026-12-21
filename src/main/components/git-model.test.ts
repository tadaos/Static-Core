import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ComponentManifest } from '../../../packages/protocol/components'

// The Git factory component's pure rules (components/git/model.js, a classic script setting globalThis.GitModel).
type Entry = { id: string, path: string, origPath?: string, status: string, kind: string }
type Line = { type: string, old: number | null, new: number | null, text: string, cut?: boolean, noNewline?: boolean }
type Status = { revision: string, root: string, linked: boolean, truncated: boolean, head: { ref: string | null, oid: string | null, detached: boolean, unborn: boolean }, upstream: { ref: string, ahead: number | null, behind: number | null } | null, operation: string | null, counts: Record<string, number> } & Record<'staged' | 'modified' | 'untracked' | 'conflicted', Entry[]>
type Diff = { id: string, path: string, kind: string, truncated: boolean, hunks: { hunkId: string, header: string, section: string, lines: Line[] }[] }
type Model = {
  BUDGET: Record<string, number>, MAX_DIFFS: number, ROW: number, FOLD_LINES: number
  bytes(value: unknown): number
  parseRequest(payload: unknown): null | { op: string, id?: string }
  code(error: unknown): string
  problem(error: unknown): { phase: string, text: string, agent: string }
  parseStatus(raw: unknown): Status | null
  parseDiff(raw: unknown): Diff | null
  parseLog(raw: unknown): null | { commits: { hash: string }[], next: string | null, head: unknown }
  parseCommitFiles(raw: unknown): null | { files: Entry[], truncated: boolean }
  branchText(status: Status): string
  syncText(status: Status): string
  operationText(status: Status): string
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
  it('has a manifest the host accepts, asks only for git and declares the three exposes and the messages', () => {
    const manifest = ComponentManifest.parse(JSON.parse(readFileSync(join(root, 'component.json'), 'utf8')))
    expect(manifest.id).toBe('git')
    expect(manifest.requests).toEqual({ git: true })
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
    // Four fixed keys plus the pinned diffs stay under the instance's 256 KiB and 32 keys.
    expect(M.BUDGET.status + M.BUDGET.changes + M.BUDGET.log + M.BUDGET.requests + M.MAX_DIFFS * M.BUDGET.diff).toBeLessThan(262144)
  })

  it('formats commit times and leaves a non-date as plain text', () => {
    expect(M.when('2026-12-09T10:30:00Z')).toMatch(/^\d{2}\/\d{2}\/2026 \d{2}:\d{2}$/)
    expect(M.when('ontem')).toBe('ontem')
  })
})
