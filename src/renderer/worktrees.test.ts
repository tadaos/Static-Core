import { expect, it } from 'vitest'
import { desiredAgents } from './engine/model'

it('runs an agent card in its own folder, else in the project\'s', () => {
  const card = (id: string, cwd?: string) => ({ id, type: 'agent', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: id, engineAgent: id, adapter: 'claude', ...(cwd ? { cwd } : {}) } })
  const layout = { nodes: [card('a', 'C:\\r.worktrees\\x'), card('b')], edges: [] }
  expect(desiredAgents([{ cwd: 'C:\\r', layout: layout as never }]).map(agent => agent.cwd)).toEqual(['C:\\r.worktrees\\x', 'C:\\r'])
})
