import { describe, expect, it } from 'vitest'
import { attentionOf, reportRequests, setVisibleWorkspace } from './agent-count'

describe('workspace attention', () => {
  it('flags a hidden workspace: pending request, then a new reply; never the visible one; seen once visible', () => {
    setVisibleWorkspace('a')
    reportRequests('b', 'card-b', [{ id: 'r1', outcome: 'pending' }])
    expect(attentionOf('b')).toBe('pending')
    reportRequests('a', 'card-a', [{ id: 'r9', outcome: 'pending' }])
    expect(attentionOf('a')).toBeNull()
    reportRequests('b', 'card-b', [{ id: 'r1', outcome: 'replied' }])
    expect(attentionOf('b')).toBe('reply')
    setVisibleWorkspace('b')
    expect(attentionOf('b')).toBeNull()
    setVisibleWorkspace('a')
    expect(attentionOf('b')).toBeNull()
    reportRequests('b', 'card-b', [{ id: 'r1', outcome: 'replied' }, { id: 'r2', outcome: 'pending' }])
    expect(attentionOf('b')).toBe('pending')
    reportRequests('b', 'card-b', null)
    expect(attentionOf('b')).toBeNull()
  })
  it('puts an agent that waits for the person before the rest, until it is answered', () => {
    setVisibleWorkspace('a')
    reportRequests('d', 'card-d', [{ id: 'r-d1', outcome: 'replied' }])
    reportRequests('d', 'agent-d', [{ id: '7', outcome: 'waiting' }])
    reportRequests('d', 'card-e', [{ id: 'r-d2', outcome: 'pending' }])
    expect(attentionOf('d')).toBe('waiting')
    reportRequests('d', 'agent-d', [])
    expect(attentionOf('d')).toBe('reply')
    reportRequests('d', 'card-d', null); reportRequests('d', 'card-e', null); reportRequests('d', 'agent-d', null)
    expect(attentionOf('d')).toBeNull()
  })
  it('sees a reply that arrives while its workspace is visible', () => {
    setVisibleWorkspace('c')
    reportRequests('c', 'card-c', [{ id: 'r3', outcome: 'replied' }])
    setVisibleWorkspace('a')
    expect(attentionOf('c')).toBeNull()
  })
})
