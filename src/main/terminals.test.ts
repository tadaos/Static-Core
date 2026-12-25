import { describe, expect, it, vi } from 'vitest'
import { Terminals, agentEnvironment, bundledConpty, headlessOptions, resizeSteps, resolveShell, terminalIdentity, terminalReport } from './terminals'

describe('the PTY backend', () => {
  it('spawns with the bundled ConPTY on Windows, unless STCORE_SYSTEM_CONPTY=1', () => {
    expect(bundledConpty('win32', {})).toBe(true)
    expect(bundledConpty('win32', { STCORE_SYSTEM_CONPTY: '1' })).toBe(false)
    expect(bundledConpty('linux', {})).toBe(false)
  })
})

describe('the screen main reads is the screen the card shows (D71)', () => {
  it('builds the headless emulator with the ConPTY compatibility of the renderer (D14), on Windows only', () => {
    expect(headlessOptions('win32')).toEqual({ cols: 90, rows: 24, scrollback: 2000, allowProposedApi: true, windowsPty: { backend: 'conpty' } })
    expect(headlessOptions('linux')).toEqual({ cols: 90, rows: 24, scrollback: 2000, allowProposedApi: true })
  })
  it('follows a width change with a height-only step on Windows, which makes ConPTY repaint the whole screen clean', () => {
    // Reproduced with Codex 0.166 in a ConPTY (2026-11-03): 116x24 -> 101x24 leaves the first eight columns of every
    // row blank, the composer's "›" among them; the next resize that changes only the height repaints everything.
    expect(resizeSteps({ cols: 116, rows: 24 }, { cols: 101, rows: 24 }, 'win32')).toEqual([{ cols: 101, rows: 25 }, { cols: 101, rows: 24 }])
    expect(resizeSteps({ cols: 116, rows: 24 }, { cols: 101, rows: 30 }, 'win32')).toEqual([{ cols: 101, rows: 31 }, { cols: 101, rows: 30 }])
    expect(resizeSteps({ cols: 101, rows: 24 }, { cols: 101, rows: 20 }, 'win32')).toEqual([{ cols: 101, rows: 20 }])
    expect(resizeSteps({ cols: 116, rows: 24 }, { cols: 101, rows: 24 }, 'linux')).toEqual([{ cols: 101, rows: 24 }])
  })
  it('resizes a live PTY through the steps and ends at the size asked for', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), process.cwd(), { args: ['-NoProfile', '-Command', 'Start-Sleep 20'], generation: 0 })
      await terminals.resize(id, 101, 24)
      expect(await terminals.snapshot(id)).toMatchObject({ cols: 101, rows: 24 })
      await terminals.resize(id, 101, 20)
      expect(await terminals.snapshot(id)).toMatchObject({ cols: 101, rows: 20 })
    } finally { terminals.close() }
  }, 20000)
})

describe('terminal identity (5.65, as the Maestri does)', () => {
  it('presents a Unicode truecolor terminal: WT_SESSION of its own on Windows, TERM_PROGRAM elsewhere, LANG kept or defaulted', () => {
    expect(terminalIdentity('11111111-1111-4111-8111-111111111111', 'win32', 'pt_BR.UTF-8')).toEqual({ TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'pt_BR.UTF-8', WT_SESSION: '11111111-1111-4111-8111-111111111111' })
    expect(terminalIdentity('x', 'linux')).toEqual({ TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8', TERM_PROGRAM: 'staticCore' })
  })
})
import { ISOLATED_SHELL } from './test-shell'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const lastLine = (screen: { lines: string[] }) => screen.lines.filter(line => line.trim()).at(-1)?.trimEnd() ?? ''
async function until(predicate: () => Promise<boolean>, timeout = 10000) {
  for (const start = Date.now(); Date.now() - start < timeout; await wait(50)) if (await predicate()) return
  throw new Error('Tempo esgotado')
}
describe('terminal supervisor', () => {
  it('does not pass parent agent identities or Node injection settings to children', () => {
    expect(agentEnvironment({ PATH: 'bin', CLAUDE_CODE_CHILD_SESSION: 'secret', CLAUDECODE: '1', CODEX_THREAD_ID: 'parent', MAESTRI_TOKEN: 'secret', STCORE_SESSION: 'parent', NODE_OPTIONS: '--require evil', ELECTRON_RUN_AS_NODE: '1' })).toEqual({ PATH: 'bin' })
  })
  it('keeps the user-selected TUI configuration directories', () => {
    expect(agentEnvironment({ PATH: 'bin', CODEX_HOME: 'C:\\codex', Claude_Config_Dir: 'C:\\claude' })).toEqual({ PATH: 'bin', CODEX_HOME: 'C:\\codex', Claude_Config_Dir: 'C:\\claude' })
  })
  it('refuses a repeated or malformed id, and gives the shell no STCORE_ variable nor the CLI on its PATH', async () => {
    const terminals = new Terminals(() => {}), before = { ...process.env }
    Object.assign(process.env, { STCORE_TOKEN: 'parent', STCORE_SESSION: 'parent' })
    try {
      expect(() => terminals.launch(randomUUID(), process.cwd(), { id: 'not-a-uuid' })).toThrow('inválido')
      const { id } = terminals.launch(randomUUID(), process.cwd(), { args: ['-NoProfile', '-Command', '"VARS=" + @(Get-ChildItem Env:STCORE_*).Count + " CLI=" + [bool](Get-Command stcore -ErrorAction SilentlyContinue)'] })
      expect(() => terminals.launch(randomUUID(), process.cwd(), { id })).toThrow('repetido')
      await until(async () => (await terminals.snapshot(id)).exited)
      expect((await terminals.inspect(id)).lines).toContain('VARS=0 CLI=False')
    } finally { for (const name of ['STCORE_TOKEN', 'STCORE_SESSION']) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; terminals.close() }
  }, 20000)
  it('never turns a passed-through terminal query into stray input', async () => {
    // ConPTY answers DSR/DA itself but passes XTVERSION, the kitty keyboard query and CSI 14t through.
    // The headless responder ignores those, and the renderer no longer answers, so no late reply lands
    // after ConPTY's DA1 sentinel as typed text.
    const terminals = new Terminals(() => {})
    try {
      // A short cwd: a long one wraps the prompt line and the assertion below would read the wrong row.
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      terminals.write(id, "[Console]::Write([char]27 + '[>q' + [char]27 + '[?u' + [char]27 + '[14t'); Write-Output QUERIES_SENT\r")
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'QUERIES_SENT'))
      await wait(1000)
      const screen = await terminals.inspect(id)
      expect(lastLine(screen)).toMatch(/^PS .*>$/)
      expect(terminals.guard(id)).toMatchObject({ atPrompt: true, lastTypedAt: null })
    } finally { terminals.close() }
  }, 20000)
  it('pre-types a command at the idle prompt without running it, and never as human input (L4.4)', async () => {
    const terminals = new Terminals(() => {})
    try {
      // A narrow terminal wraps the prompt of a long path: the prompt is recognized across the wrapped rows.
      const { id } = terminals.launch(randomUUID(), process.cwd(), { args: ISOLATED_SHELL })
      await terminals.resize(id, 20, 24)
      expect(await terminals.prefill(id, "claude --model 'a & b' ")).toMatchObject({ ok: true })
      // Rows come trimmed, so a space at a wrap is lost: compared without spaces.
      const typed = (screen: Awaited<ReturnType<Terminals['inspect']>>) => screen.lines.join('').replace(/ /g, '')
      await until(async () => typed(await terminals.inspect(id)).endsWith("claude--model'a&b'"))
        .catch(async error => { throw new Error(error.message + ': ' + JSON.stringify(await terminals.inspect(id))) })
      await wait(1000)
      const screen = await terminals.inspect(id)
      // Not run: still the prompt line with the text, nothing printed below it.
      expect(typed(screen)).toMatch(/^PS[^>]*>claude--model'a&b'$/)
      expect(terminals.guard(id)).toMatchObject({ atPrompt: true, lastTypedAt: null })
      // A line being edited is not a bare prompt anymore: a second prefill gives up instead of appending.
      expect(await terminals.prefill(id, 'codex ', { timeout: 1000 })).toEqual({ ok: false, reason: 'timeout' })
    } finally { terminals.close() }
  }, 20000)
  it('drops the prefill on human input after the request, on a busy shell, on exit and for non-shell text', async () => {
    const terminals = new Terminals(() => {})
    try {
      const typed = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL }).id
      const pending = terminals.prefill(typed, 'claude ')
      terminals.input(typed, "'TYPED_' + 1")
      expect(await pending).toEqual({ ok: false, reason: 'human_typed' })
      await wait(1500)
      expect((await terminals.inspect(typed)).lines.join('\n')).not.toContain('claude')
      // Earlier human input does not block a later request (the chips of an idle card).
      await terminals.input(typed, '\r')
      await until(async () => { const screen = await terminals.inspect(typed); return /^PS .*> ?$/.test(lastLine(screen)) && screen.lines.includes('TYPED_1') })
      expect(await terminals.prefill(typed, 'codex ')).toMatchObject({ ok: true })
      // Focusing the card (a focus report with focus reporting on) is not typing.
      const focused = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL }).id
      const prefilled = terminals.prefill(focused, 'claude ')
      terminals.input(focused, '\x1b[I')
      expect(await prefilled).toMatchObject({ ok: true })
      // A program run from the shell that draws a lookalike prompt and waits on stdin: no prompt mark, no prefill.
      const fake = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL }).id
      await until(async () => (await terminals.inspect(fake)).lines.some(line => line.startsWith('PS ')))
      terminals.write(fake, `& '${process.execPath}' -e "process.stdout.write('FAKE_READY\\nPS C:\\\\> '); process.stdin.resume()"\r`)
      await until(async () => { const screen = await terminals.inspect(fake); return screen.lines.includes('FAKE_READY') && lastLine(screen).startsWith('PS C:\\>') })
      expect(await terminals.prefill(fake, 'claude ', { timeout: 1500 })).toEqual({ ok: false, reason: 'timeout' })
      const busy = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ['-NoProfile', '-Command', 'Start-Sleep -Seconds 3'] }).id
      expect(await terminals.prefill(busy, 'claude ', { timeout: 800 })).toEqual({ ok: false, reason: 'timeout' })
      await until(async () => (await terminals.snapshot(busy)).exited)
      expect(await terminals.prefill(busy, 'claude ')).toEqual({ ok: false, reason: 'exited' })
      await expect(terminals.prefill(typed, 'claude\r')).rejects.toThrow('recusado')
      await expect(terminals.prefill(typed, 'claude \x1b[31m')).rejects.toThrow('recusado')
      await expect(terminals.prefill(typed, '')).rejects.toThrow('recusado')
    } finally { terminals.close() }
  }, 30000)
  it('submits a prefilled line only while its ticket holds, with beforeEnter right before the Enter (§6.1 §4)', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      const line = async () => lastLine(await terminals.inspect(id))
      const text = "'SUBMIT_' + 'OK'"
      const prefilled = await terminals.prefill(id, text)
      if (!prefilled.ok) throw new Error(prefilled.reason)
      const { ticket } = prefilled
      expect(ticket).toMatchObject({ generation: 1, humanInputRevision: 0 })
      expect(await terminals.inspect(id)).toMatchObject({ atPrompt: true, promptRevision: ticket.promptRevision })
      await until(async () => (await line()).endsWith(text))
      // A focus report is not typing; neither is any answer xterm gives a TUI's query (D44).
      // D69: mouse reports (wheel/click over a card whose TUI tracks the mouse) are not typing either.
      expect(['\x1b[O', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[?2026;2$y', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', '\x1bP>|xterm.js(5.5.0)\x1b\\', '\x1b[<64;12;5M', '\x1b[<0;3;9m\x1b[<0;3;9M', '\x1b[M !!'].every(terminalReport)).toBe(true)
      expect(['a', '\r', '\x1b[A', '\x1b[15~', '\x03', 'echo \x1b[12;40R', '\x1b'].some(terminalReport)).toBe(false)
      terminals.input(id, '\x1b[I')
      expect(terminals.guard(id)!.lastTypedAt).toBe(null)
      // Every check runs before beforeEnter, which a failed check never calls; a throwing beforeEnter writes nothing.
      let calls = 0
      const count = () => { calls++ }
      expect(terminals.submit(id, "'SUBMIT_' + 'NO'", ticket, count)).toEqual({ submitted: false, reason: 'changed' })
      expect(terminals.submit(id, text, { ...ticket, generation: 2 }, count)).toEqual({ submitted: false, reason: 'generation_changed' })
      expect(terminals.submit(id, text, { ...ticket, promptRevision: ticket.promptRevision - 1 }, count)).toEqual({ submitted: false, reason: 'prompt_changed' })
      expect(terminals.submit(id, text, { ...ticket, humanInputRevision: 5 }, count)).toEqual({ submitted: false, reason: 'human_typed' })
      expect(terminals.submit(id, text, ticket, () => { throw new Error('reserve') })).toEqual({ submitted: false, reason: 'reserve_failed' })
      expect(terminals.submit(randomUUID(), text, ticket, count)).toEqual({ submitted: false, reason: 'exited' })
      expect(calls).toBe(0)
      await wait(500)
      expect((await terminals.inspect(id)).lines).not.toContain('SUBMIT_OK')
      expect(terminals.submit(id, text, ticket, count)).toMatchObject({ submitted: true }); expect(calls).toBe(1)
      expect(terminals.guard(id)!.atPrompt).toBe(false)
      await until(async () => { const screen = await terminals.inspect(id); return screen.lines.includes('SUBMIT_OK') && screen.promptRevision > ticket.promptRevision })
      // The prompt after the run: the old ticket no longer holds.
      expect(terminals.submit(id, text, ticket, count)).toEqual({ submitted: false, reason: 'prompt_changed' })
      // Typing after the prefill invalidates its ticket.
      const second = await terminals.prefill(id, 'codex ')
      if (!second.ok) throw new Error(second.reason)
      await until(async () => (await line()).endsWith('codex'))
      terminals.input(id, 'x')
      expect(terminals.guard(id)!.lastTypedAt).toBeGreaterThan(0)
      expect(terminals.submit(id, 'codex ', second.ticket, count)).toEqual({ submitted: false, reason: 'human_typed' })
    } finally { terminals.close() }
  }, 30000)
  it('ends the whole process tree on close, including descendants with their own console, and nothing outside it', async () => {
    const descendants = (root: number) => {
      const rows = JSON.parse(execFileSync('pwsh.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress']).toString()) as { ProcessId: number; ParentProcessId: number; Name: string }[]
      const found: { pid: number; name: string }[] = []
      const walk = (parent: number) => { for (const row of rows) if (row.ParentProcessId === parent) { found.push({ pid: row.ProcessId, name: row.Name }); walk(row.ProcessId) } }
      walk(root); return found
    }
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    const outsider = spawn('ping.exe', ['-t', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      // One ping attached to the pseudoconsole, one with a console of its own (pty.kill alone leaves that one running).
      terminals.write(id, "'PID_' + $PID; Start-Process -WindowStyle Hidden ping.exe '-t 127.0.0.1'; ping.exe -t 127.0.0.1\r")
      await until(async () => (await terminals.inspect(id)).lines.some(line => /^PID_\d+$/.test(line)))
      const shell = Number((await terminals.inspect(id)).lines.find(line => /^PID_\d+$/.test(line))!.slice(4))
      let tree: { pid: number; name: string }[] = []
      await until(async () => (tree = descendants(shell)).filter(p => /^ping\.exe$/i.test(p.name)).length === 2, 15000)
      const pids = [shell, ...tree.map(p => p.pid)]
      await terminals.close()
      await until(async () => pids.every(pid => !alive(pid)), 5000).catch(() => { throw new Error('Sobreviventes: ' + JSON.stringify(tree.filter(p => alive(p.pid)))) })
      expect(alive(outsider.pid!)).toBe(true)
    } finally { await terminals.close(); outsider.kill() }
  }, 40000)
  // pty.kill() after the exit signals the console process list by pid number, which may already be reused.
  const countKills = (terminals: Terminals, id: string) => {
    const child = (terminals as unknown as { sessions: Map<string, { pty: { kill(): void } }> }).sessions.get(id)!.pty
    const counter = { kills: 0 }, kill = child.kill.bind(child)
    child.kill = () => { counter.kills++; kill() }
    return counter
  }
  it('shares one ending between concurrent stops and close, and never calls pty.kill after the exit', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      const counter = countKills(terminals, id)
      const first = terminals.stop(id)
      expect(terminals.stop(id)).toBe(first)
      await Promise.all([first, terminals.stop(id), terminals.close()])
      expect((await terminals.snapshot(id)).exited).toBe(true)
      expect(counter.kills).toBe(0)
      await terminals.stop(id)
      expect(counter.kills).toBe(0)
    } finally { await terminals.close() }
  }, 20000)
  it('does not call pty.kill when the shell exits on its own while being stopped', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 400'] })
      const counter = countKills(terminals, id)
      await wait(300)
      await terminals.stop(id)
      await until(async () => (await terminals.snapshot(id)).exited)
      expect(counter.kills).toBe(0)
    } finally { await terminals.close() }
  }, 20000)
  it('a resize that node-pty refuses (the shell already ended) stops neither the output nor the exit event', async () => {
    const events: any[] = [], terminals = new Terminals(event => events.push(event)), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      const child = (terminals as unknown as { sessions: Map<string, { pty: { resize(cols: number, rows: number): void } }> }).sessions.get(id)!.pty
      child.resize = () => { throw new Error('Cannot resize a pty that has already exited') }
      await terminals.resize(id, 100, 30)
      expect(warn).toHaveBeenCalledTimes(1)
      terminals.input(id, "'AFTER_' + 1; exit\r")
      await until(async () => events.some(event => event.exited))
      expect((await terminals.snapshot(id)).data).toContain('AFTER_1')
    } finally { warn.mockRestore(); await terminals.close() }
  }, 20000)
  it('tells an unfinished multi-line command from a running program', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      expect(terminals.guard(id)).toMatchObject({ atPrompt: true, continuation: false })
      terminals.input(id, 'if ($true) {\r')
      await until(async () => terminals.guard(id)!.continuation === true)
      terminals.input(id, 'Start-Sleep 2')
      await until(async () => lastLine(await terminals.inspect(id)).endsWith('Sleep 2'))
      expect(terminals.guard(id)).toMatchObject({ atPrompt: false, continuation: true })
      terminals.input(id, ' }\r')
      await until(async () => terminals.guard(id)!.continuation === false)
      expect(terminals.guard(id)!.atPrompt).toBe(false)
    } finally { await terminals.close() }
  }, 20000)
  it('refuses launches once closing, so a launch resolving late cannot escape the shutdown', async () => {
    const terminals = new Terminals(() => {})
    await terminals.close()
    expect(() => terminals.launch(randomUUID(), parse(process.cwd()).root, { args: ISOLATED_SHELL })).toThrow('encerrando')
  })
  it('retains a bounded number of exited sessions with their final screen', async () => {
    const terminals = new Terminals(() => {}, () => {}, { live: 12, retainedExited: 2 })
    try {
      const ids: string[] = []
      for (const marker of ['one', 'two', 'three']) {
        const { id } = terminals.launch(randomUUID(), process.cwd(), { args: ['-NoProfile', '-Command', `Write-Output FINAL_${marker}`] })
        ids.push(id)
        await until(async () => (await terminals.snapshot(id)).exited)
      }
      await until(async () => { try { await terminals.snapshot(ids[0]); return false } catch { return true } })
      expect((await terminals.snapshot(ids[2])).data).toContain('FINAL_three')
      terminals.dispose(ids[1])
      await expect(terminals.snapshot(ids[1])).rejects.toThrow('não existe')
    } finally { terminals.close() }
  }, 30000)
  it('resolves a shell and keeps terminal output after reattach and resize', async () => {
    expect(resolveShell()).toMatch(/pwsh.exe$/)
    const events: any[] = []
    const terminals = new Terminals(event => events.push(event))
    try {
      const { id } = terminals.launch(randomUUID(), process.cwd(), { args: ISOLATED_SHELL })
      // No prompt injection into agents: this is a disposable PowerShell test only.
      await wait(1000)
      terminals.input(id, "Write-Output ('PTY_' + 'ação_391')\r")
      let snapshot = await terminals.snapshot(id)
      const deadline = Date.now() + 10000
      while (!snapshot.data.includes('PTY_ação_391') && Date.now() < deadline) { await wait(50); snapshot = await terminals.snapshot(id) }
      expect(snapshot.data).toContain('PTY_ação_391')
      expect(snapshot.seq).toBeGreaterThan(0)
      const inspection = await terminals.inspect(id)
      expect(inspection).toMatchObject({ generation: 1, exited: false, cols: 90, rows: 24 })
      expect(inspection.lines.some(line => line.includes('PTY_ação_391'))).toBe(true)
      await terminals.resize(id, 100, 30)
      const reattached = await terminals.snapshot(id)
      expect(reattached.cols).toBe(100)
      expect(reattached.rows).toBe(30)
      expect(reattached.data).toContain('PTY_ação_391')
      terminals.input(id, 'exit\r')
      while (!(await terminals.snapshot(id)).exited && Date.now() < deadline) await wait(50)
      expect((await terminals.snapshot(id)).exited).toBe(true)
      expect(events.some(event => event.exited)).toBe(true)
    } finally { terminals.close() }
  }, 20000)
})
