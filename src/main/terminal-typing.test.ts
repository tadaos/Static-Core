import { expect, it, vi } from 'vitest'
import { readScreen, typeInTerminal } from './terminal-typing'

const ticket = { generation: 1, humanInputRevision: 0, promptRevision: 3, seq: 1 }
function fake(state: Partial<{ exited: boolean; prefilling: boolean; lastTypedAt: number | null; atPrompt: boolean; promptRevision: number; continuation: boolean }> | undefined = {}) {
  return {
    guard: () => state && { exited: false, prefilling: false, lastTypedAt: null, atPrompt: true, promptRevision: 3, ...state },
    prefill: vi.fn(async () => ({ ok: true as const, ticket })), submit: vi.fn((_id: string, _text: string, _ticket: unknown, beforeEnter: () => void) => { beforeEnter(); return { submitted: true as const, seq: 2 } }), write: vi.fn()
  }
}

it('runs one command line at the shell prompt, only on a free line', async () => {
  const terminals = fake()
  expect(await typeInTerminal(terminals, 't', 'npm test')).toEqual({ atPrompt: true, promptRevision: 3 })
  expect(terminals.prefill).toHaveBeenCalledWith('t', 'npm test', expect.objectContaining({ holdResize: true }))
  expect(terminals.submit).toHaveBeenCalledTimes(1)
  expect(terminals.write).not.toHaveBeenCalled()
  for (const text of ['a\nb', '', 'x'.repeat(513)]) await expect(typeInTerminal(fake(), 't', text)).rejects.toThrow('one command line')
  // What the person left on the line (or a prompt that is not free) keeps the command out.
  await expect(typeInTerminal({ ...fake(), prefill: async () => ({ ok: false, reason: 'timeout' }) }, 't', 'dir')).rejects.toThrow('nothing was written')
  await expect(typeInTerminal({ ...fake(), submit: () => ({ submitted: false, reason: 'human_typed' }) }, 't', 'dir')).rejects.toThrow('typed but not entered (human_typed)')
  await expect(typeInTerminal({ ...fake(), submit: () => ({ submitted: 'unknown', reason: 'write_failed' }) }, 't', 'dir')).rejects.toThrow('not confirmed')
})
it('hands the text and an Enter to a program running there, as they are', async () => {
  const terminals = fake({ atPrompt: false })
  expect(await typeInTerminal(terminals, 't', 'um\ndois')).toEqual({ atPrompt: false, promptRevision: 3 })
  expect(terminals.write).toHaveBeenCalledExactlyOnceWith('t', 'um\rdois\r')
  expect(terminals.prefill).not.toHaveBeenCalled()
})
it('writes nothing over a person, another command, a shell still starting or one that ended', async () => {
  for (const [state, reason] of [[{ lastTypedAt: 9000 }, 'human_control'], [{ prefilling: true }, 'terminal_busy'], [{ promptRevision: 0, atPrompt: false }, 'terminal_starting'], [{ atPrompt: false, continuation: true }, 'terminal_busy: the shell is in the middle'], [{ exited: true }, 'not running'], [undefined, 'not running']] as const) {
    const terminals = { ...fake(), guard: () => state && fake(state).guard() }
    await expect(typeInTerminal(terminals, 't', 'dir', () => 10_000)).rejects.toThrow(reason)
    expect(terminals.write).not.toHaveBeenCalled(); expect(terminals.prefill).not.toHaveBeenCalled()
  }
  await expect(typeInTerminal(fake({ lastTypedAt: 7000 }), 't', 'dir', () => 10_000)).resolves.toBeTruthy()
})
it('reads a bounded screen', async () => {
  const screen = await readScreen({ inspect: async () => ({ sessionId: 't', generation: 1, exited: false, lines: Array.from({ length: 300 }, () => 'x'.repeat(500)), cols: 90, rows: 24, atPrompt: true, promptRevision: 4 }) }, 't')
  expect(screen.lines).toHaveLength(200); expect(screen.lines[0]).toHaveLength(400)
  expect(screen).toMatchObject({ atPrompt: true, promptRevision: 4, exited: false })
  expect(screen).not.toHaveProperty('sessionId')
})
