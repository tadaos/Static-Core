import { expect, it } from 'vitest'
import { desiredAgents } from './engine/model'

it('runs a conversation in its own folder, else in the project\'s', () => {
  const conversation = (id: string, cwd?: string) => ({ id, workspaceId: 'w', nodeId: null, current: false, engineAgent: id, adapter: 'claude' as const, title: null, createdAt: 1, usedAt: null, ...(cwd ? { cwd } : {}) })
  expect(desiredAgents([{ id: 'w', cwd: 'C:\\r', layout: { nodes: [], edges: [] } }], [conversation('a', 'C:\\r.worktrees\\x'), conversation('b')]).map(agent => agent.cwd)).toEqual(['C:\\r.worktrees\\x', 'C:\\r'])
})
