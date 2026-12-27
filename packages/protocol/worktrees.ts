// Worktrees (contrato 6.8): separate folders of one repository, each with its own branch. Created and removed by main
// only when the person asks in the app; never offered to a component or an agent.

// The branch and the folder of a feature, from the name the person typed: a-z, 0-9 and single hyphens inside, at most
// 32 characters. So it is always a valid ref and a valid Windows folder, never an option (-x), a path (.. or /) or a
// name git or Windows reserve. null: nothing usable is left.
const RESERVED = /^(?:head|con|prn|aux|nul|com\d|lpt\d)$/
export function featureSlug(name: string): string | null {
  const slug = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 32).replace(/-$/, '')
  return slug && !RESERVED.test(slug) ? slug : null
}

// Where a folder is: its worktree's folder name and branch (null: no branch checked out), whether that worktree is a
// separate one (not the repository's own folder), the repository's branches and where a new worktree would go.
export type WorktreeInfo = { name: string; branch: string | null; linked: boolean; branches: string[]; folder: string }
// cwd: the folder a card starts in there (the project's own subfolder when it is not the repository's root).
// lfs: the repository uses Git LFS, whose files come as pointers.
export type WorktreeCreated = { path: string; cwd: string; branch: string; lfs: boolean }
// A branch against the repository's main one (base), both local, as they are on this disk: how many commits only the
// branch (ahead) or only the base (behind) has, and the subject of the branch's last commit.
export type WorktreeCommits = { base: string; ahead: number; behind: number; last: string }
// changed: uncommitted changes; null when git could not tell. uses: the cards and projects in it. commits: null without
// a branch, without a main branch, or when git could not tell.
export type WorktreeEntry = { path: string; cwd: string; branch: string | null; main: boolean; missing: boolean; locked: boolean; changed: boolean | null; commits: WorktreeCommits | null; uses: string[] }

// The command that joins the branch, for the person to run: in the folder where the base is checked out, so it changes
// no folder's branch. It is pasted in a shell (cmd, PowerShell or bash) and its names come from the repository: null when
// one has anything a shell reads as more than text.
export function mergeCommand(folder: string, branch: string): string | null {
  const path = folder.replace(/\\/g, '/')
  return /^[\p{L}\p{N}_][\p{L}\p{N}._/+-]*$/u.test(branch) && /^[\p{L}\p{M}\p{N} ._/+:()~,=@#&-]+$/u.test(path) ? `git -C "${path}" merge ${branch}` : null
}
