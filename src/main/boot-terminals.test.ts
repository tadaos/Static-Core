import { expect, it, vi } from 'vitest'
import type { TerminalOpened } from '../../packages/protocol'
import { BootTerminals } from './boot-terminals'
import type { ReopenOptions } from './reopen'

const W = 'w', cards = ['a', 'b', 'c'].map(nodeId => ({ workspaceId: W, nodeId }))
const ran = { prefilled: true, submitted: true, seq: 1 } as const
it('opens the saved terminals one at a time, running the command only of those that ask for it', async () => {
  const calls: [string, boolean | undefined][] = [], opened: TerminalOpened[] = []
  let running = 0
  const boot = new BootTerminals({
    card: (_w, nodeId) => nodeId === 'b' ? undefined : { autoRun: nodeId === 'a' },
    reopen: async (_w, nodeId, options) => { expect(running++).toBe(0); calls.push([nodeId, options?.enter]); await Promise.resolve(); running--; return { sessionId: `s-${nodeId}`, startup: ran } },
    opened: event => opened.push(event)
  })
  await boot.start(cards)
  expect(calls).toEqual([['a', true], ['c', false]])
  expect(opened).toEqual([{ workspaceId: W, nodeId: 'a', sessionId: 's-a', startup: ran }, { workspaceId: W, nodeId: 'c', sessionId: 's-c', startup: ran }])
})
it('a card that fails does not stop the next; a cancelled one is stopped and waited for; close ends the queue', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), opened: string[] = []
  const wait = (options?: ReopenOptions) => new Promise<never>((_, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('cancelada'))))
  const boot = new BootTerminals({
    card: () => ({ autoRun: false }),
    reopen: async (_w, nodeId, options) => { if (nodeId === 'a') throw new Error('limite'); if (nodeId === 'b') return wait(options); return { sessionId: nodeId, startup: ran } },
    opened: event => opened.push(event.nodeId)
  })
  const started = boot.start(cards)
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
  await boot.cancel(W, 'b')
  await started
  expect(opened).toEqual(['c'])
  expect(warn).toHaveBeenCalledTimes(1)
  const second = new BootTerminals({ card: () => ({ autoRun: false }), reopen: async (_w, _n, options) => wait(options), opened: () => {} })
  const again = second.start(cards)
  await second.close(); await again
  warn.mockRestore()
})
