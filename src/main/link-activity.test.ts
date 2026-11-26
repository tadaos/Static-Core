import { expect, it, vi } from 'vitest'
import { coalesceLinkActivity } from './link-activity'

it('emits immediately and shares the 400 ms limit across both directions of a workspace pair', () => {
  let time = 0
  const send = vi.fn()
  const report = coalesceLinkActivity(send, () => time)
  const first = { workspace: 'project', from: 'a', to: 'b' }
  const reverse = { ...first, from: 'b', to: 'a' }
  const otherPair = { ...first, to: 'c' }
  const otherWorkspace = { ...first, workspace: 'other' }

  report(first)
  time = 399
  report(first)
  report(reverse)
  report(otherPair)
  report(otherWorkspace)
  expect(send.mock.calls).toEqual([[first], [otherPair], [otherWorkspace]])

  time = 400
  report(reverse)
  report(first)
  expect(send.mock.calls).toEqual([[first], [otherPair], [otherWorkspace], [reverse]])
})
