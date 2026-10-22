import { expect, it } from 'vitest'
import { createDiscovery, classifyResumeFailure, type DiscoveryScope } from './discovery'
import { createOpenCodeDiscovery } from './opencode'
import { createAntigravityDiscovery } from './antigravity'
import { createClaudeDiscovery } from './claude'
import { createCodexDiscovery } from './codex'
import fixture from '../fixtures/resume/synthetic-inventory.json'

const scope: DiscoveryScope = { operationId: 'operation', workspaceId: 'workspace', nodeId: 'node', cardId: 'card', agentId: 'agent', generation: 1, provider: 'codex', cwd: 'C:\\repo' }
const entry = fixture.entry
it('requires scoped ownership evidence, not a globally new file or mtime', async () => {
  const adapter = createCodexDiscovery({ read: async () => [entry], belongs: (s, e) => e.evidenceKey === `${s.operationId}:${s.agentId}:${s.generation}` })
  const after = await adapter.inventory(scope, new AbortController().signal)
  expect(adapter.identify(scope, [], after)).toEqual({ kind: 'confirmed', providerId: entry.id, evidenceKey: entry.evidenceKey })
  expect(adapter.identify(scope, [entry], after).kind).toBe('indeterminate')
  expect(adapter.identify({ ...scope, agentId: null }, [], after).kind).toBe('indeterminate')
  expect(adapter.identify({ ...scope, generation: 2 }, [], after).kind).toBe('indeterminate')
  expect(adapter.identify({ ...scope, cwd: 'C:\\other' }, [], after).kind).toBe('indeterminate')
  expect(adapter.identify(scope, [], [entry, { ...entry, id: '22222222-2222-4222-8222-222222222222' }]).kind).toBe('indeterminate')
  const unowned = createDiscovery('codex', { read: async () => [entry], belongs: () => false })
  expect(unowned.identify(scope, [], after).kind).toBe('indeterminate')
})
it('encapsulates inventories, limits data, and respects cancellation', async () => {
  const adapter = createClaudeDiscovery({ read: async () => [entry], belongs: () => true })
  const controller = new AbortController()
  const result = await adapter.inventory({ ...scope, provider: 'claude' }, controller.signal)
  result[0].revision = 'mutated'
  expect(entry.revision).toBe('new')
  controller.abort()
  await expect(adapter.inventory(scope, controller.signal)).rejects.toThrow('superseded')
  const huge = createCodexDiscovery({ read: async () => Array(1001).fill(entry), belongs: () => true })
  await expect(huge.inventory(scope, new AbortController().signal)).rejects.toThrow('discovery_limit')
})
it('leaves unvalidated products indeterminate and all resume failure claims unproven', async () => {
  for (const adapter of [createOpenCodeDiscovery(), createAntigravityDiscovery()]) {
    expect(await adapter.inventory(scope, new AbortController().signal)).toEqual([])
    expect(adapter.identify(scope, [], [entry]).kind).toBe('indeterminate')
  }
  expect(classifyResumeFailure('claude', {}, { lines: ['No conversation found'], promptRevision: 2 })).toEqual({ kind: 'unproven' })
})
