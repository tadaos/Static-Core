import { describe, expect, it } from 'vitest'
import headless from '@xterm/headless'
import { forwardHumanInput } from './human-input'
const write = (terminal: InstanceType<typeof headless.Terminal>, data: string) => new Promise<void>(resolve => terminal.write(data, resolve))
describe('renderer input forwarding', () => {
  it('forwards human input and focus reports but never duplicates query replies', async () => {
    const terminal = new headless.Terminal({ allowProposedApi: true })
    const sent: string[] = []
    const forwarding = forwardHumanInput(terminal, data => sent.push(data))
    terminal.input('ls\r', true)
    terminal.input('\x1b[A', true)
    await write(terminal, '\x1b[>q\x1b[6n\x1b[c')
    terminal.input('\x1b[I', false)
    terminal.input('synthetic', false)
    expect(sent).toEqual(['ls\r', '\x1b[A', '\x1b[I'])
    forwarding.dispose(); terminal.input('after', true)
    expect(sent).toHaveLength(3)
    terminal.dispose()
  })
  it('refuses to forward anything when the internal user-input event is missing', () => {
    expect(() => forwardHumanInput({ onData: () => ({ dispose() {} }) }, () => {})).toThrow('onUserInput')
  })
})
