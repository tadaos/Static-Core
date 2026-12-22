// The component SDK's types (window.staticcore, contract v1.3). A module: nothing here is global, so the app's own code
// never sees a window.staticcore. A component's code can use it as `/** @type {import('./staticcore').StaticCore} */`.

export type ComponentEvent = 'theme' | 'workspace' | 'settings' | 'usage' | 'readers' | 'actions' | 'git' | 'message'

// v2 V3 (§6.4 §22): the receipt of a proposal (a declared action, a dispatch or a note append). Nothing is sent
// before the user approves it in the host's band; state says where it is, status is the service's http status when
// there is one, code a closed error code. Never the parameters.
export type ComponentActionState = 'pending' | 'denied' | 'expired' | 'sending' | 'confirmed' | 'rejected' | 'failed_unsent' | 'uncertain'
export interface ComponentActionReceipt {
  id: string, requestId: string, action: string, state: ComponentActionState, digest: string, duplicate: boolean
  status: number | null, code: string | null, actorKind?: 'component' | 'agent', body?: unknown
}
// v2 V5 (requests.dispatch, §23): an agent linked to this card by an edge. id is opaque and valid for this instance.
export interface ComponentDispatchTarget { id: string, label: string, state: 'idle' | 'busy' | 'unknown' }
// v2 V6 (requests.notes, §24): a note linked to this card by an edge. id is opaque and valid for this instance.
export interface ComponentNoteTarget { id: string, label: string }

// v1.5 (requests.usage): plan and usage of the user's AI CLIs. Counters and metadata only. usedPercent is 0–100
// (may pass 100 when over the allowance); resetsAt and sampledAt are ISO strings; limitsApply false = API mode
// (no plan limits). Only detected and enabled providers are listed.
export interface ComponentUsageWindow { id: string, kind: 'session' | 'weekly' | 'extra', label?: string, usedPercent: number, resetsAt: string | null, durationSeconds: number | null }
export interface ComponentUsageProvider {
  id: string, name: string
  state: 'ready' | 'stale' | 'unavailable' | 'not_signed_in' | 'error' | 'reading'
  version?: string, plan?: string, limitsApply: boolean, windows: ComponentUsageWindow[], sampledAt: string | null
  error?: 'timeout' | 'output_too_large' | 'invalid_output' | 'spawn_failed' | 'exit_failed' | 'not_signed_in'
  history?: ComponentUsageHistory
}
// v1.5 (U5): what staticCore observed from its own readings, never data from the source. since: the oldest sample;
// session.points: the short window since its last reset, null = a gap; days.items: today and the 6 local days before,
// rise = sum of the weekly percent's increases that day (null = no sample, never zero), partial = covered in part.
export interface ComponentUsageHistory {
  since: string | null
  session: { windowId: string, points: ({ at: string, usedPercent: number } | null)[] } | null
  days: { windowId: string, items: { date: string, rise: number | null, partial: boolean }[] } | null
}
export interface ComponentUsageState { providers: ComponentUsageProvider[], scannedAt: string | null }

// v1.3: what staticcore.on('message') receives. Built by the host only; payload is the sender's data, never trusted:
// validate it before use and render it as text. from.name and from.provider are labels; from.agentId is the identity
// ('preview' for the studio's test sender). id is the host's opaque id; at is the host's epoch milliseconds.
export interface ComponentMessage<T = unknown> {
  id: string
  from: { agentId: string, name: string, provider: string }
  at: number
  payload: T
}

// GT1 (requests.git, §6.4 §25): read-only repository data. Paths are display text (control and format characters
// replaced by U+FFFD); the id is the only handle to a file and is valid for this card while the repository binding
// stays the same. Every line of a diff is the repository's content: render it as text, never as HTML.
export interface ComponentGitEntry {
  id: string, path: string, origPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'unmerged' | 'untracked'
  kind: 'file' | 'directory' | 'submodule'
  // Changes when the file does; absent in a commit's list.
  stamp?: string
}
export interface ComponentGitStatus {
  revision: string
  repo: { root: string, repoId: string, worktreeId: string, linked: boolean }
  head: { ref: string | null, oid: string | null, detached: boolean, unborn: boolean }
  upstream: { ref: string, ahead: number | null, behind: number | null } | null
  operation: 'merge' | 'rebase' | 'am' | 'cherry-pick' | 'revert' | 'bisect' | null
  staged: ComponentGitEntry[], modified: ComponentGitEntry[], untracked: ComponentGitEntry[], conflicted: ComponentGitEntry[]
  counts: { staged: number, modified: number, untracked: number, conflicted: number }
  truncated: boolean
}
export interface ComponentGitLine { type: 'context' | 'add' | 'del', old: number | null, new: number | null, text: string, cut?: true, noNewline?: true }
export interface ComponentGitHunk { hunkId: string, header: string, section: string, oldStart: number, oldLines: number, newStart: number, newLines: number, lines: ComponentGitLine[] }
export interface ComponentGitFileDiff {
  id: string, path: string
  source: { side: 'worktree' | 'index' } | { commit: string } | { base: string }
  kind: 'text' | 'binary' | 'large' | 'directory' | 'submodule' | 'conflict' | 'missing'
  hunks: ComponentGitHunk[], truncated: boolean
}
// git.log: commits newest first; next is an opaque cursor (null at the end); head.oid is the commit the listing
// started from (HEAD when the first page was read), null on a branch without commits.
export interface ComponentGitLog {
  commits: { hash: string, short: string, author: string, at: string, subject: string }[]
  next: string | null
  head: { ref: string | null, detached: boolean, oid: string | null }
}
// GT2: the 'git' event. watching false = no live watch (card not visible, not a repository, watch failed): use the
// manual refresh. target = the bound terminal's id (git.targets) or null; when it changes, every id, cursor and
// query of the old binding is void.
export interface ComponentGitEvent { revision: string | null, watching: boolean, target: string | null }
export interface ComponentGitTargets { targets: { id: string, label: string, bound: boolean }[], bound: string | null }
export interface ComponentGitCommitFiles { commit: string, parent: string | null, files: ComponentGitEntry[], truncated: boolean }
// git.bases: full branch names (refs/heads/…, refs/remotes/…) other than the current one; default = its upstream, else the
// main branch. git.diff({base}): the work tree against the merge base of HEAD and that branch (untracked files left out).
export interface ComponentGitBases { bases: string[], default: string | null }
export interface ComponentGitBaseFiles { base: string, mergeBase: string, files: ComponentGitEntry[], truncated: boolean }

export interface ComponentExposeResult { key: string, bytes: number, revision: number, dropped?: true }
export interface ComponentExposeListed { key: string, bytes: number, updatedAt: number, revision: number }

export interface ComponentEventValue {
  theme: Record<string, string>
  workspace: { id: string, name: string, cwd?: string }
  settings: Record<string, unknown>
  usage: ComponentUsageState
  // How many terminal and agent cards are linked to this card (never who).
  readers: { count: number }
  // This card's receipts, newest first.
  actions: ComponentActionReceipt[]
  git: ComponentGitEvent
  // unknown on purpose: narrow the payload yourself.
  message: ComponentMessage<unknown>
}

export interface StaticCore {
  expose: ((key: string, value: unknown) => Promise<ComponentExposeResult>) & { list(): Promise<ComponentExposeListed[]> }
  unexpose(key: string): Promise<{ key: string, revision: number, dropped?: true }>
  workspace: { info(): Promise<{ id: string, name: string, cwd?: string }> }
  // requests.dispatch (§23): the agents linked to this card and a short text (up to 1 KiB) proposed to one of them;
  // the host's band approves each send. Refused in the studio preview. agents.list/status/context and the 'agents'
  // event were removed in 2026-12-21.
  agents: { targets(): Promise<ComponentDispatchTarget[]>, dispatch(target: string, text: string, requestId?: string): Promise<ComponentActionReceipt> }
  // requests.notes (§24): the notes linked to this card and a text (up to 8 KiB) proposed for the end of one.
  notes: { targets(): Promise<ComponentNoteTarget[]>, append(target: string, text: string, requestId?: string): Promise<ComponentActionReceipt> }
  // No grant: how many terminal and agent cards are linked to this card (0 in the studio preview).
  readers: { get(): Promise<{ count: number }> }
  // §22: propose an action declared in the manifest's actions (only inside a user gesture; grant action:<key>); the
  // host's band approves each use. receipts(): this card's receipts.
  actions: {
    propose(key: string, params?: Record<string, string | boolean | number>, requestId?: string): Promise<ComponentActionReceipt>
    receipts(): Promise<ComponentActionReceipt[]>
  }
  git: {
    log(options?: { limit?: number, cursor?: string }): Promise<ComponentGitLog>
    status(): Promise<ComponentGitStatus>
    // GT2: the terminals linked to this card and the current binding; bind(null) = the workspace's root.
    targets(): Promise<ComponentGitTargets>
    bind(target: string | null): Promise<ComponentGitTargets>
    diff(options: { id: string, side: 'worktree' | 'index' }): Promise<ComponentGitFileDiff>
    diff(options: { commit: string }): Promise<ComponentGitCommitFiles>
    diff(options: { commit: string, id: string }): Promise<ComponentGitFileDiff>
    bases(): Promise<ComponentGitBases>
    diff(options: { base: string }): Promise<ComponentGitBaseFiles>
    diff(options: { base: string, id: string }): Promise<ComponentGitFileDiff>
  }
  storage: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<unknown>, remove(key: string): Promise<unknown> }
  http: { request(options: { url: string, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', headers?: Record<string, string>, body?: string }): Promise<unknown> }
  // status (T1): each declared key, whether the manifest marks it required and whether it has a value; required && !set
  // is what is missing.
  settings: { get(): Promise<Record<string, unknown>>, status(): Promise<{ key: string, required: boolean, set: boolean }[]> }
  theme: { get(): Promise<Record<string, string>> }
  secrets: { status(): Promise<{ key: string, set: boolean, allowed: boolean, required: boolean }[]> }
  // v1.6: opens an https url of a requests.open origin in the system browser; only inside a user gesture, with the
  // grant open:<origin>; at most one per second (component_busy).
  open(url: string): Promise<null>
  // refresh respects the 60 s minimum between readings and resolves with the current state; the reading comes as 'usage'.
  usage: { get(): Promise<ComponentUsageState>, refresh(): Promise<ComponentUsageState> }
  escape(): void
  // Returns the unsubscribe function. A listener's exception never propagates (for 'message' it goes to console.error).
  on<E extends ComponentEvent>(event: E, listener: (value: ComponentEventValue[E]) => void): () => void
}
