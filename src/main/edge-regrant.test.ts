import { describe, expect, it } from 'vitest'
import { regrantCard } from './edge-regrant'
import type { Capability, Layout } from '../../packages/protocol'

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, schemaVersion: 1 as const, position: { x: 0, y: 0 }, data: { title: id, ...data } })
const CARD = '00000000-0000-4000-8000-00000000000a', OTHER = '00000000-0000-4000-8000-00000000000b', NOTE = '00000000-0000-4000-8000-00000000000c', SHELL = '00000000-0000-4000-8000-0000000000aa'

describe('the remembered selection granted again to the card\'s current agent (L4.4 F3)', () => {
  it('authorizes each remembered edge of the card, in both directions; skips the empty and the refused ones', () => {
    const layout: Layout = {
      nodes: [node(CARD, 'terminal', { sessionId: SHELL }), node(OTHER, 'terminal', { sessionId: '00000000-0000-4000-8000-0000000000bb' }), node(NOTE, 'note', {})],
      edges: [
        { id: 'to-note', source: CARD, target: NOTE, data: { capabilities: ['read-note'] } },
        { id: 'from-other', source: OTHER, target: CARD, data: { capabilities: ['ask'] } },
        { id: 'to-other', source: CARD, target: OTHER, data: { capabilities: ['ask'] } },
        { id: 'nothing', source: OTHER, target: NOTE, data: { capabilities: [] } },
        { id: 'unrelated', source: OTHER, target: NOTE, data: { capabilities: ['edit-note'] } }
      ]
    }
    const calls: string[] = []
    const granted = regrantCard(layout, SHELL, (edgeId: string, selection: Capability[]) => {
      calls.push(`${edgeId}:${selection.join('+')}`)
      if (edgeId === 'to-other') throw new Error('Capability ask não se aplica a este destino')
      return selection
    })
    expect(calls).toEqual(['to-note:read-note', 'from-other:ask', 'to-other:ask'])
    expect(granted).toEqual({ 'to-note': ['read-note'], 'from-other': ['ask'] })
    expect(regrantCard(layout, 'not-a-card', () => { throw new Error('não chamado') })).toEqual({})
  })
})
