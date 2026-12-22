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
// changed: uncommitted changes; null when git could not tell. uses: the cards and projects in it.
export type WorktreeEntry = { path: string; cwd: string; branch: string | null; main: boolean; missing: boolean; locked: boolean; changed: boolean | null; uses: string[] }
