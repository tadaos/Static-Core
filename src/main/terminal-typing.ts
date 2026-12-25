// What an agent card does to a Terminal its card is connected to (contrato 6.7): type a text and read the screen. Plain
// input to the PTY: the program in it gets the text as if typed, and nothing says whether it understood.
import { performance } from 'node:perf_hooks'
import { startupLauncher } from './startup-launch'
import type { Terminals } from './terminals'

// A person who typed in the terminal this recently has it: nothing is written.
export const HUMAN_QUIET_MS = 2000
type Typable = Pick<Terminals, 'guard' | 'prefill' | 'submit' | 'write'>
export type Typed = { atPrompt: boolean; promptRevision: number }

// At the shell's prompt, one command line, entered only on an otherwise empty line (a person's draft is never run
// together with it). With a program running there, the text and an Enter go to it as they are. atPrompt says which it
// was; the shell is back at its prompt once promptRevision grows (screen). Within the pipe's 3 s.
export async function typeInTerminal(terminals: Typable, id: string, text: string, now = () => performance.now(), current?: () => boolean): Promise<Typed> {
  const state = terminals.guard(id)
  if (!state || state.exited) throw new Error('This terminal is not running; ask the user to reopen it')
  if (state.prefilling) throw new Error('terminal_busy: another command is being typed in this terminal; nothing was written')
  if (state.lastTypedAt !== null && now() - state.lastTypedAt < HUMAN_QUIET_MS) throw new Error('human_control: the user typed in this terminal in the last 2 s; nothing was written')
  if (!state.promptRevision) throw new Error('terminal_starting: the shell has not shown its prompt yet; nothing was written, try again in a few seconds')
  // The Enter would run or extend what the person left half written.
  if (!state.atPrompt && state.continuation) throw new Error('terminal_busy: the shell is in the middle of an unfinished multi-line command (its >> prompt), perhaps the user\'s; nothing was written, ask the user to finish or cancel it')
  const typed = { atPrompt: state.atPrompt, promptRevision: state.promptRevision }
  if (!state.atPrompt) { terminals.write(id, text.replace(/\n/g, '\r') + '\r'); return typed }
  if (!/^[^\p{Cc}\p{Cf}]{1,512}$/u.test(text)) throw new Error('This terminal is at its shell prompt, which takes one command line: a single line, no control characters, up to 512 characters; nothing was written')
  const result = await startupLauncher({ terminals, noAutorun: false, prefill: { timeout: 1200, quiet: 200 }, echo: { timeout: 1000, interval: 50 } })(id, text, { current })
  if (result.submitted === true) return typed
  // The edge or the conversation went away while the line was being typed (current): the Enter was not pressed.
  if (result.reason === 'config_changed') throw new Error('The connection to this terminal was removed while the command was being typed: it was not entered, and may be left typed at the prompt')
  if (!result.prefilled) throw new Error(`terminal_busy (${result.reason}): the prompt was not free, perhaps with something the user is typing; nothing was written`)
  throw new Error(result.submitted === 'unknown' ? 'The Enter was not confirmed: read the screen with check before anything else' : `The command was typed but not entered (${result.reason}): read the screen with check and tell the user; do not send it again`)
}

// The visible screen, bounded for the pipe.
export async function readScreen(terminals: Pick<Terminals, 'inspect'>, id: string) {
  const { lines, cols, rows, exited, atPrompt, promptRevision } = await terminals.inspect(id)
  return { lines: lines.slice(-200).map(line => line.slice(0, 400)), cols, rows, exited, atPrompt, promptRevision }
}
