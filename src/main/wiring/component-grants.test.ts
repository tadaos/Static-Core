import { describe, expect, it } from 'vitest'
import { asked, decisionKey, grants, proofOf, proven, sameInstance } from './component-grants'

const binding = { workspaceId: '00000000-0000-4000-8000-000000000001', nodeId: '00000000-0000-4000-8000-000000000002', componentId: 'smoke', manifestHash: 'a'.repeat(64), instance: '00000000-0000-4000-8000-000000000003', generation: 2 }
const manifest = { schemaVersion: 1 as const, id: 'smoke', name: 'Smoke', icon: 'component' as const, defaultSize: { width: 320, height: 200 }, requests: { agents: true, git: false, storage: true, http: ['https://a.example', 'http://127.0.0.1:8080'] } }
const node = { workspaceId: binding.workspaceId, nodeId: binding.nodeId }

describe('component grants (B2 part 2)', () => {
  it('lists only what the manifest asks for, each http origin on its own, with its saved decision', () => {
    // agents (removed in 2026-12-21) is accepted in the manifest and never asked.
    expect(asked(manifest)).toEqual(['storage', 'http:https://a.example', 'http:http://127.0.0.1:8080'])
    expect(grants(manifest, [{ capability: 'storage', allowed: true }, { capability: 'http:https://a.example', allowed: false }, { capability: 'git', allowed: true }])).toEqual([
      { capability: 'storage', decision: 'allowed' },
      { capability: 'http:https://a.example', decision: 'denied' }, { capability: 'http:http://127.0.0.1:8080', decision: 'undecided' }
    ])
  })
  it('saves a decision under the projected tuple only', () => {
    expect(decisionKey(binding, 'storage')).toEqual({ componentId: 'smoke', manifestHash: 'a'.repeat(64), workspaceId: binding.workspaceId, capability: 'storage' })
  })
  it('accepts the frozen proof only for the card\'s live instance with the same identity', () => {
    expect(proven(binding, node, proofOf(binding))).toBe(binding)
    for (const changed of [{ instance: '00000000-0000-4000-8000-000000000009' }, { generation: 3 }, { manifestHash: 'b'.repeat(64) }, { componentId: 'other' }]) {
      expect(() => proven(binding, node, { ...proofOf(binding), ...changed })).toThrow('component_document_changed')
    }
    expect(() => proven(undefined, node, proofOf(binding))).toThrow('component_document_changed')
    expect(() => proven(binding, { ...node, nodeId: binding.instance }, proofOf(binding))).toThrow('component_document_changed')
    expect(() => proven(binding, node, { ...proofOf(binding), extra: true })).toThrow()
  })
  it('compares instances by their whole identity', () => {
    expect(sameInstance(binding, { ...binding })).toBe(true)
    expect(sameInstance(binding, { ...binding, generation: 1 })).toBe(false)
    expect(sameInstance(binding, { ...binding, nodeId: binding.instance })).toBe(false)
  })
})
