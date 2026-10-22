import { describe, expect, it } from 'vitest'
import { withMainData, type LiveCardData } from './card-data'
import type { Layout } from '../../packages/protocol'

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id, ...data } })
const ID = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b', OTHER = '7d1c5a52-3f0e-4a8e-9a0c-2b3c4d5e6f70'
const none: LiveCardData = { providerId: () => undefined, agent: () => undefined, command: () => undefined }
const clone = (layout: Layout): Layout => JSON.parse(JSON.stringify(layout))

describe('card data owned by main (L1.3, L4.4)', () => {
  it('ignores what the renderer sends; this run wins over the saved node; a Terminal keeps agent and command', () => {
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'pwsh', sessionId: 's', agent: { provider: 'claude', providerId: ID }, agentCommand: { provider: 'claude', argv: ['--model', 'opus'] } }), node('n', 'note', {})], edges: [] }
    const planted = clone(saved)
    Object.assign(planted.nodes[0].data, { agent: { provider: 'codex', providerId: OTHER }, agentCommand: { provider: 'codex', argv: ['x'] }, providerId: OTHER })
    Object.assign(planted.nodes[1].data, { agent: { provider: 'codex', providerId: OTHER } })
    expect(withMainData(clone(planted), saved, none).nodes.map(node => node.data)).toEqual(saved.nodes.map(node => node.data))
    const live: LiveCardData = { providerId: () => OTHER, agent: () => ({ provider: 'codex', providerId: OTHER }), command: () => ({ provider: 'codex', argv: ['-m', 'o3'] }) }
    expect(withMainData(clone(planted), saved, live).nodes[0].data).toEqual({ title: 't', program: 'pwsh', sessionId: 's', agent: { provider: 'codex', providerId: OTHER }, agentCommand: { provider: 'codex', argv: ['-m', 'o3'] } })
  })
  it('a legacy card keeps data.providerId; turned into a Terminal (Reabrir/Continuar), its conversation becomes data.agent', () => {
    const saved: Layout = { nodes: [node('t', 'terminal', { program: 'codex', sessionId: 'old', providerId: ID })], edges: [] }
    expect(withMainData(clone(saved), saved, none).nodes[0].data).toEqual(saved.nodes[0].data)
    const reopened = clone(saved)
    reopened.nodes[0].data = { ...reopened.nodes[0].data, program: 'pwsh', sessionId: 'new' }
    expect(withMainData(reopened, saved, none).nodes[0].data).toEqual({ title: 't', program: 'pwsh', sessionId: 'new', agent: { provider: 'codex', providerId: ID } })
  })
})
