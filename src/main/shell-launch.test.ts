import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { AGENT_FUNCTIONS, AGENTS_UNAVAILABLE, PROMPT_MARK, shellLaunch } from './shell-launch'
import { Terminals } from './terminals'
import { SHELL_ISOLATION } from './test-shell'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate: () => Promise<boolean>, timeout = 10000) {
  for (const start = Date.now(); Date.now() - start < timeout; await wait(50)) if (await predicate()) return
  throw new Error('Tempo esgotado')
}

describe('agent functions in the card shell (L4.4)', () => {
  it('keeps only the prompt mark, and says the agents run unmanaged, when the external Node or the CLI is missing', () => {
    const plain = { args: ['-NoExit', '-Command', `${PROMPT_MARK}; ${AGENTS_UNAVAILABLE}`], env: {} }
    expect(shellLaunch(undefined, process.execPath)).toEqual(plain)
    expect(shellLaunch(process.execPath, join(tmpdir(), 'missing-' + randomUUID(), 'index.cjs'))).toEqual(plain)
  })
  it('under the smoke, isolates the card shell from the user\'s history before anything is typed; in normal use, not', async () => {
    const isolated = shellLaunch(process.execPath, process.execPath, { isolated: true }), normal = shellLaunch(process.execPath, process.execPath)
    expect(isolated.args[2]).toBe(`${SHELL_ISOLATION}; ${normal.args[2]}`)
    expect(normal.args[2]).not.toContain('HistorySaveStyle')
    expect(shellLaunch(undefined, process.execPath, { isolated: true }).args[2].startsWith(`${SHELL_ISOLATION}; `)).toBe(true)
    const terminals = new Terminals(() => {})
    try {
      // The app's script as is, after -NoProfile only (this test loads no profile); it writes nothing to the history.
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, { args: ['-NoProfile', ...isolated.args], env: isolated.env })
      const screen = async () => (await terminals.inspect(id)).lines.join('\n')
      await until(async () => /PS [^>]*>/.test(await screen()))
      terminals.write(id, "'STYLE_' + (Get-PSReadLineOption).HistorySaveStyle + '_' + (Get-PSReadLineOption).PredictionSource\r")
      await until(async () => (await screen()).includes('STYLE_SaveNothing_None'))
    } finally { await terminals.close() }
  }, 30000)
  it('says so when a Constant alias of the profile cannot be removed', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, { args: ['-NoProfile', '-NoExit', '-Command', `${SHELL_ISOLATION}; Set-Alias codex Write-Output -Option Constant; ${PROMPT_MARK}; ${AGENT_FUNCTIONS}`], env: { STCORE_NODE: process.execPath, STCORE_AGENT: process.execPath } })
      const screen = async () => (await terminals.inspect(id)).lines.join('\n')
      await until(async () => /PS [^>]*>/.test(await screen()))
      // The line wraps at 90 columns.
      expect((await terminals.inspect(id)).lines.join('')).toContain('staticCore: alias codex do perfil é constante; codex roda sem integração ao canvas neste terminal.')
      expect(await screen()).not.toMatch(/desativado|Remove-Item/)
    } finally { await terminals.close() }
  }, 30000)
  it('defines claude and codex as functions that pass the typed arguments to `stcore agent` untouched', async () => {
    // A fake CLI: prints the argv it received and the exit code the function returns to pwsh.
    const directory = mkdtempSync(join(tmpdir(), 'stcore agent '))
    const cli = join(directory, 'index.cjs')
    writeFileSync(cli, "process.stdout.write('ARGV=' + JSON.stringify(process.argv.slice(2)) + '\\n'); process.exitCode = 7\n")
    const launch = shellLaunch(process.execPath, cli)
    expect(launch).toEqual({ args: ['-NoExit', '-Command', `${PROMPT_MARK}; ${AGENT_FUNCTIONS}`], env: { STCORE_NODE: process.execPath, STCORE_AGENT: cli } })
    const terminals = new Terminals(() => {})
    try {
      // The same script, after the isolation from the user's history that every test shell gets and a profile that
      // aliases claude (an alias outranks a function): the alias is removed, with a line saying so.
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, { args: ['-NoProfile', '-NoExit', '-Command', `${SHELL_ISOLATION}; Set-Alias claude Write-Output; ${launch.args[2]}`], env: launch.env })
      const screen = async () => (await terminals.inspect(id)).lines.join('\n')
      await until(async () => /PS [^>]*>/.test(await screen()))
      expect(await screen()).toContain('staticCore: alias claude do perfil desativado neste terminal; claude passa pelo canvas.')
      expect(await screen()).not.toContain('alias codex')
      terminals.write(id, "(Get-Command claude).CommandType, (Get-Command codex).CommandType -join ','\r")
      await until(async () => (await screen()).includes('Function,Function'))
      // Metacharacters cmd.exe would re-parse, quotes and switches the function must not bind. Known limit: PowerShell
      // takes the first bare `--` of a function call as its own end-of-parameters token (a native call keeps it);
      // quoted, '--' passes.
      terminals.write(id, `claude --model 'a & b' '%PATH%' '^x' 'say "hi"' -p -- --resume '--'; "EXIT=$LASTEXITCODE"\r`)
      await until(async () => (await terminals.inspect(id)).lines.some(line => /^EXIT=\d+$/.test(line)))
      // The printed argv wraps at 90 columns; it has no ']' before its end.
      const printed = async () => [...(await terminals.inspect(id)).lines.join('').matchAll(/ARGV=(\[[^\]]*\])/g)].map(match => JSON.parse(match[1]))
      expect(await printed()).toEqual([['agent', 'claude', '--model', 'a & b', '%PATH%', '^x', 'say "hi"', '-p', '--resume', '--']])
      expect((await terminals.inspect(id)).lines).toContain('EXIT=7')
      terminals.write(id, 'codex resume 0199\r')
      await until(async () => (await printed()).length === 2)
      expect((await printed())[1]).toEqual(['agent', 'codex', 'resume', '0199'])
    } finally { await terminals.close() }
  }, 30000)
})
