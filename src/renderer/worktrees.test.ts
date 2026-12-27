import { expect, it, vi } from 'vitest'
import type { WorktreeEntry } from '../../packages/protocol/worktrees'
import { desiredAgents } from './engine/model'
import { commitsText, mergeOf, removalText } from './worktrees'

vi.mock('./api', () => ({ api: {} }))

it('runs a conversation in its own folder, else in the project\'s', () => {
  const conversation = (id: string, cwd?: string) => ({ id, workspaceId: 'w', nodeId: null, current: false, engineAgent: id, adapter: 'claude' as const, title: null, createdAt: 1, usedAt: null, ...(cwd ? { cwd } : {}) })
  expect(desiredAgents([{ id: 'w', cwd: 'C:\\r', layout: { nodes: [], edges: [] } }], [conversation('a', 'C:\\r.worktrees\\x'), conversation('b')]).map(agent => agent.cwd)).toEqual(['C:\\r.worktrees\\x', 'C:\\r'])
})

const entry = (branch: string | null, counts: [ahead: number, behind: number] | null, more: Partial<WorktreeEntry> = {}): WorktreeEntry => ({ path: `C:\\r.worktrees\\${branch}`, cwd: '', branch, main: false, missing: false, locked: false, changed: false, uses: [], commits: counts && { base: 'main', ahead: counts[0], behind: counts[1], last: 'x' }, ...more })

it('says how a branch stands against the main one', () => {
  expect(commitsText(entry('n', [3, 0]))).toBe('3 commits ainda não juntados a main')
  expect(commitsText(entry('n', [1, 2]))).toBe('1 commit ainda não juntado a main, e 2 commits de main que ela não tem')
  expect(commitsText(entry('n', [0, 0]))).toBe('todos os commits já estão em main')
  expect(commitsText(entry('n', null))).toContain('não deu para comparar')
  expect([commitsText(entry('main', [0, 0])), commitsText(entry(null, null))]).toEqual(['', ''])
})

it('warns before removing the folder of a branch not joined yet, or when it could not tell', () => {
  expect(removalText(entry('n', [1, 0]))).toBe('Atenção: 1 commit ainda não foi juntado a main e fica só na branch n. ')
  expect(removalText(entry('n', [0, 4]))).toBe('')
  expect(removalText(entry('n', null))).toContain('Não deu para conferir')
})

it('gives the merge command for the folder where the main branch is, and none that would change a branch', () => {
  const main = entry('main', [0, 0], { path: 'C:\\r', main: true }), n = entry('n', [2, 0])
  expect(mergeOf(n, [main, n])).toEqual({ command: 'git -C "C:/r" merge n' })
  expect(mergeOf(n, [{ ...main, branch: 'dev' }, n])).toEqual({ why: expect.stringContaining('abra antes a branch main') })
  expect(mergeOf(entry('a;b', [2, 0]), [main])).toEqual({ why: expect.stringContaining('caracteres especiais') })
  expect(mergeOf(entry('n', [0, 2]), [main])).toBeNull()
})
