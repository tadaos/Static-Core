import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { parse } from 'node:path'
import { PROMPT_MARK, SHELL_ISOLATION, shellArgs } from './shell-launch'
import { Terminals } from './terminals'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate: () => Promise<boolean>, timeout = 10000) {
  for (const start = Date.now(); Date.now() - start < timeout; await wait(50)) if (await predicate()) return
  throw new Error('Tempo esgotado')
}
it('marks each prompt and, only under the smoke, keeps the shell off the user\'s history; claude and codex are the user\'s own', async () => {
  expect(shellArgs()).toEqual(['-NoExit', '-Command', PROMPT_MARK])
  const args = shellArgs({ isolated: true })
  expect(args[2]).toBe(`${SHELL_ISOLATION}; ${PROMPT_MARK}`)
  const terminals = new Terminals(() => {})
  try {
    // The app's script as is, after -NoProfile only (this test loads no profile); it writes nothing to the history.
    const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ['-NoProfile', ...args] })
    await until(async () => terminals.guard(id)!.atPrompt)
    terminals.write(id, "'STYLE_' + (Get-PSReadLineOption).HistorySaveStyle + '_' + (Get-PSReadLineOption).PredictionSource + '_' + @(Get-Command claude, codex -CommandType Function -ErrorAction SilentlyContinue).Count\r")
    await until(async () => (await terminals.inspect(id)).lines.includes('STYLE_SaveNothing_None_0'))
    // The output line is on screen before the next prompt is marked.
    await until(async () => terminals.guard(id)!.promptRevision > 1)
  } finally { await terminals.close() }
}, 30000)
