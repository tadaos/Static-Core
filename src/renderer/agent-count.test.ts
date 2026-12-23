import { describe, expect, it } from 'vitest'
import { attentionOf, reportWaiting, setVisibleWorkspace } from './agent-count'

describe('workspace attention', () => {
  it('flags a hidden workspace while one of its agents waits for the person, never the visible one', () => {
    setVisibleWorkspace('a')
    reportWaiting('b', 'agent-1', true); reportWaiting('b', 'agent-2', true); reportWaiting('a', 'agent-3', true)
    expect([attentionOf('a'), attentionOf('b')]).toEqual([false, true])
    setVisibleWorkspace('b')
    expect([attentionOf('a'), attentionOf('b')]).toEqual([true, false])
    setVisibleWorkspace('a')
    reportWaiting('b', 'agent-1', false)
    expect(attentionOf('b')).toBe(true)
    reportWaiting('b', 'agent-2', false)
    expect(attentionOf('b')).toBe(false)
  })
})
