import { describe, expect, it } from 'vitest'
import { PROGRAM_STATUS_REPLY, Terminals, agentEnvironment, bundledConpty, headlessOptions, parseProgramStatus, resizeSteps, resolveCommand, terminalIdentity, terminalReport, type ShellPrompt } from './terminals'

describe('program status by OSC 7501 (D73)', () => {
  it('parses probes, states with app, kind and message, and clear; ignores what it does not know', () => {
    expect(parseProgramStatus('?')).toEqual({ probe: true })
    expect(parseProgramStatus('state=clear')).toEqual({ clear: true })
    expect(parseProgramStatus('state=idle')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=working:app=claude-code')).toEqual({ state: 'working', app: 'claude-code' })
    expect(parseProgramStatus(`state=blocked:kind=permission:msg=${Buffer.from('Allow Bash?\n').toString('base64')}`)).toEqual({ state: 'blocked', kind: 'permission', message: 'Allow Bash?' })
    expect(parseProgramStatus('state=done:kind=other:app=a b')).toEqual({ state: 'done' })
    for (const data of ['', 'state=sleeping', 'kind=permission', 'idle', '?x']) expect(parseProgramStatus(data)).toBe(null)
    expect(PROGRAM_STATUS_REPLY).toBe('\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\')
  })
  it('spawns with the bundled ConPTY on Windows, unless STCORE_SYSTEM_CONPTY=1', () => {
    expect(bundledConpty('win32', {})).toBe(true)
    expect(bundledConpty('win32', { STCORE_SYSTEM_CONPTY: '1' })).toBe(false)
    expect(bundledConpty('linux', {})).toBe(false)
  })
  it('answers the probe before the DA1 that follows it, and keeps, sends and withdraws each declared state', async () => {
    // A fake program as Claude Code asks: the probe, then a DA1, reading raw what the terminal answers, in order.
    const script = join(mkdtempSync(join(tmpdir(), 'stcore-7501-')), 'fake.js')
    writeFileSync(script, [
      "const ESC = '\\x1b', ST = ESC + '\\\\'",
      "process.stdin.setRawMode(true); process.stdin.resume()",
      "let got = ''; process.stdin.on('data', data => { got += data.toString('latin1') })",
      "process.stdout.write(ESC + ']7501;?' + ST + ESC + '[c')",
      "const report = data => process.stdout.write(ESC + ']7501;' + data + ST)",
      "setTimeout(() => {",
      "  process.stdout.write('ORDER probe=' + got.indexOf(']7501;?:states=') + ' da=' + got.indexOf('[?') + '\\r\\n')",
      "  report('state=working:app=fake'); report('state=working:app=fake')",
      "  report('state=blocked:kind=permission:msg=' + Buffer.from('Allow?').toString('base64'))",
      "  process.stdout.write('BLOCKED\\r\\n')",
      "  setTimeout(() => { report('state=clear'); process.stdout.write('CLEARED\\r\\n') }, 1500)",
      "}, 2000)",
      "setTimeout(() => {}, 20000)"
    ].join('\n'))
    const events: any[] = []
    const terminals = new Terminals(event => events.push(event))
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', `& '${process.execPath}' '${script}'`] })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'BLOCKED'), 15000)
      const order = /ORDER probe=(-?\d+) da=(-?\d+)/.exec((await terminals.inspect(id)).lines.join('\n'))!
      expect(Number(order[1])).toBeGreaterThanOrEqual(0)
      expect(Number(order[2])).toBeGreaterThan(Number(order[1]))
      const blocked = await terminals.inspect(id)
      expect(blocked.reported).toMatchObject({ state: 'blocked', kind: 'permission', message: 'Allow?', at: expect.any(Number) })
      expect((await terminals.snapshot(id)).reported).toMatchObject({ state: 'blocked' })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'CLEARED'))
      expect((await terminals.inspect(id)).reported).toBe(null)
      // The same state twice is one change.
      expect(events.filter(event => 'reported' in event).map(event => event.reported?.state ?? null)).toEqual(['working', 'blocked', null])
    } finally { await terminals.close() }
  }, 30000)
  it('keeps the invocation active when a report arrives and clears the report when the shell draws its prompt (S)', async () => {
    const script = join(mkdtempSync(join(tmpdir(), 'stcore-7501-')), 'prompt.js')
    writeFileSync(script, [
      "const ESC = '\\x1b', ST = ESC + '\\\\'",
      "process.stdout.write(ESC + ']7501;state=idle' + ST + 'REPORTED\\r\\n')",
      "setTimeout(() => process.stdout.write(ESC + ']633;A' + ST + 'PROMPT\\r\\n'), 1500)",
      "setTimeout(() => {}, 20000)"
    ].join('\n'))
    const events: any[] = []
    const terminals = new Terminals(event => events.push(event))
    terminals.invocationOf = () => 'invocation-1'
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', `& '${process.execPath}' '${script}'`] })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'REPORTED'), 15000)
      expect(await terminals.inspect(id)).toMatchObject({ reported: { state: 'idle' }, reportedInvocation: 'invocation-1' })
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'PROMPT'))
      expect(await terminals.inspect(id)).toMatchObject({ reported: null, reportedInvocation: null })
      expect(events.filter(event => 'reported' in event).map(event => event.reported?.state ?? null)).toEqual(['idle', null])
    } finally { await terminals.close() }
  }, 30000)
})

describe('the screen the delivery reads is the screen the card shows (D71)', () => {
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', 'Start-Sleep 20'], env: {}, generation: 0 })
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
import { Store } from './store'
import { Requests } from './requests'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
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
  it('refuses extra arguments through a .cmd wrapper, which cmd.exe would re-parse', () => {
    const directory = mkdtempSync(join(tmpdir(), 'stcore-cmd-'))
    writeFileSync(join(directory, 'claude.cmd'), '@echo off\r\n')
    expect(() => resolveCommand('claude', { PATH: directory }, ['--append-system-prompt-file', 'a & calc'])).toThrow('recusados')
    expect(resolveCommand('claude', { PATH: directory }).file).toBe('pwsh.exe')
  })
  it('rejects launch overrides outside the internal STCORE_ namespace and repeated ids', () => {
    const terminals = new Terminals(() => {})
    expect(() => terminals.launch(randomUUID(), 'pwsh', process.cwd(), { env: { PATH: 'evil' } })).toThrow('recusada')
    expect(() => terminals.launch(randomUUID(), 'pwsh', process.cwd(), { env: { DISABLE_AUTOUPDATER_X: '1' } })).toThrow('recusada')
    expect(() => terminals.launch(randomUUID(), 'pwsh', process.cwd(), { id: 'not-a-uuid' })).toThrow('inválido')
    expect(() => terminals.launch(randomUUID(), 'pwsh', process.cwd(), { pathPrepend: ['relative\bin'] })).toThrow('PATH')
    expect(() => terminals.launch(randomUUID(), 'pwsh', process.cwd(), { pathPrepend: ['C:\a;C:\b'] })).toThrow('PATH')
  })
  it('passes internal STCORE_ variables and puts the CLI directory first on PATH', async () => {
    const terminals = new Terminals(() => {})
    const bin = mkdtempSync(join(tmpdir(), 'stcore bin '))
    // pwsh itself may put $PSHOME first; the CLI directory must still precede every inherited entry.
    const inherited = (process.env.Path ?? process.env.PATH ?? '').split(';').find(Boolean)!
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', 'Write-Output "S=$env:STCORE_SESSION U=$env:DISABLE_AUTOUPDATER"; $p = $env:Path.Split(";"); Write-Output ("P=" + [array]::IndexOf($p, "' + bin + '") + "<" + [array]::IndexOf($p, "' + inherited + '"))'], env: { STCORE_SESSION: 'abc', DISABLE_AUTOUPDATER: '1' }, pathPrepend: [bin] })
      await until(async () => (await terminals.snapshot(id)).exited)
      const lines = (await terminals.inspect(id)).lines
      expect(lines).toContain('S=abc U=1')
      const [, cli, first] = /^P=(-?\d+)<(-?\d+)$/.exec(lines.find(line => line.startsWith('P='))!)!.map(Number)
      expect(cli).toBeGreaterThanOrEqual(0)
      expect(cli).toBeLessThan(first)
    } finally { terminals.close() }
  }, 20000)
  it('reads the scrollback on request, rows the terminal wrapped joined into one line (D59)', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', '1..300 | ForEach-Object { "L$_" }; Write-Output ("W" + ("x" * 150) + "END")'] })
      await until(async () => (await terminals.snapshot(id)).exited)
      const screen = await terminals.inspect(id, { history: 2000 })
      expect(screen.lines).not.toContain('L1')
      expect(screen.history).toContain('L1')
      expect(screen.history).toContain('L300')
      expect(screen.history).toContain('W' + 'x'.repeat(150) + 'END')
      expect((await terminals.inspect(id)).history).toBeUndefined()
      // D61: the settle tracker saw the output scroll the screen; its hash is the visible rows' plus the scroll count.
      expect(screen).toMatchObject({ hash: expect.stringMatching(/^[0-9a-f]{40}$/), hashChangedAt: expect.any(Number), hashChanges: expect.any(Number) })
      expect(screen.hashChanges).toBeGreaterThan(1)
      expect(screen.hashChangedAt).toBeLessThanOrEqual(screen.lastOutputAt!)
    } finally { terminals.close() }
  }, 20000)
  // D62: the delivery's Enter confirmation reads the cursor's line up to the cursor, the rows the terminal wrapped joined.
  it('reads the text before the cursor across a wrapped line', async () => {
    const terminals = new Terminals(() => {})
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), { args: ['-NoProfile', '-Command', '[Console]::Write("W" + ("y" * 150) + "FIM"); Start-Sleep -Seconds 30'] })
      await until(async () => /FIM$/.test((await terminals.inspect(id)).textBeforeCursor ?? ''))
      expect((await terminals.inspect(id)).textBeforeCursor).toBe('W' + 'y'.repeat(150) + 'FIM')
    } finally { terminals.close() }
  }, 20000)
  it('never turns a passed-through terminal query into stray input', async () => {
    // ConPTY answers DSR/DA itself but passes XTVERSION, the kitty keyboard query and CSI 14t through.
    // The headless responder ignores those, and the renderer no longer answers, so no late reply lands
    // after ConPTY's DA1 sentinel as typed text.
    const terminals = new Terminals(() => {})
    try {
      // A short cwd: a long one wraps the prompt line and the assertion below would read the wrong row.
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL)
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      terminals.write(id, "[Console]::Write([char]27 + '[>q' + [char]27 + '[?u' + [char]27 + '[14t'); Write-Output QUERIES_SENT\r")
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'QUERIES_SENT'))
      await wait(1000)
      const screen = await terminals.inspect(id)
      expect(screen.lines.at(screen.cursor.y)).toMatch(/^PS .*> $/)
      expect(screen.lastHumanInputAt).toBe(null)
    } finally { terminals.close() }
  }, 20000)
  it('pre-types a command at the idle prompt without running it, and never as human input (L4.4)', async () => {
    const terminals = new Terminals(() => {})
    try {
      // A narrow terminal wraps the prompt of a long path: the prompt is recognized across the wrapped rows.
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), ISOLATED_SHELL)
      await terminals.resize(id, 20, 24)
      expect(await terminals.prefill(id, "claude --model 'a & b' ")).toMatchObject({ ok: true })
      // Only what is before the cursor was typed (after it, PSReadLine may show a prediction). Rows come trimmed, so
      // a space at a wrap is lost: compared without spaces.
      const typed = (screen: Awaited<ReturnType<Terminals['inspect']>>) => (screen.lines.slice(0, screen.cursor.y).join('') + screen.lines[screen.cursor.y].slice(0, screen.cursor.x)).replace(/ /g, '')
      await until(async () => typed(await terminals.inspect(id)).endsWith("claude--model'a&b'"))
        .catch(async error => { throw new Error(error.message + ': ' + JSON.stringify(await terminals.inspect(id))) })
      await wait(1000)
      const screen = await terminals.inspect(id)
      // Not run: still the prompt line with the text, nothing printed below it.
      expect(typed(screen)).toMatch(/^PS[^>]*>claude--model'a&b'$/)
      expect(screen.lines.slice(screen.cursor.y + 1).filter(Boolean)).toEqual([])
      expect(screen.lastHumanInputAt).toBe(null)
      // A line being edited is not a bare prompt anymore: a second prefill gives up instead of appending.
      expect(await terminals.prefill(id, 'codex ', { timeout: 1000 })).toEqual({ ok: false, reason: 'timeout' })
    } finally { terminals.close() }
  }, 20000)
  it('drops the prefill on human input after the request, on a busy shell, on exit and for non-shell text', async () => {
    const terminals = new Terminals(() => {})
    try {
      const typed = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL).id
      const pending = terminals.prefill(typed, 'claude ')
      terminals.input(typed, "'TYPED_' + 1")
      expect(await pending).toEqual({ ok: false, reason: 'human_typed' })
      await wait(1500)
      expect((await terminals.inspect(typed)).lines.join('\n')).not.toContain('claude')
      // Earlier human input does not block a later request (the chips of an idle card).
      await terminals.input(typed, '\r')
      await until(async () => { const screen = await terminals.inspect(typed); return /^PS .*> ?$/.test(screen.lines[screen.cursor.y]) && screen.lines.includes('TYPED_1') })
      expect(await terminals.prefill(typed, 'codex ')).toMatchObject({ ok: true })
      // Focusing the card (a focus report with focus reporting on) is not typing.
      const focused = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL).id
      const prefilled = terminals.prefill(focused, 'claude ')
      terminals.input(focused, '\x1b[I')
      expect(await prefilled).toMatchObject({ ok: true })
      // A program run from the shell that draws a lookalike prompt and waits on stdin: no prompt mark, no prefill.
      const fake = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL).id
      await until(async () => (await terminals.inspect(fake)).lines.some(line => line.startsWith('PS ')))
      terminals.write(fake, `& '${process.execPath}' -e "process.stdout.write('FAKE_READY\\nPS C:\\\\> '); process.stdin.resume()"\r`)
      await until(async () => { const screen = await terminals.inspect(fake); return screen.lines.includes('FAKE_READY') && screen.lines[screen.cursor.y] === 'PS C:\\> ' })
      expect(await terminals.prefill(fake, 'claude ', { timeout: 1500 })).toEqual({ ok: false, reason: 'timeout' })
      const busy = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile', '-Command', 'Start-Sleep -Seconds 3']).id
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
    const prompts: ShellPrompt[] = []
    terminals.onShellPrompt(() => { throw new Error('a failing listener does not stop the others') })
    const stop = terminals.onShellPrompt(event => prompts.push(event))
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL)
      const line = async () => { const screen = await terminals.inspect(id); return screen.lines[screen.cursor.y].slice(0, screen.cursor.x) }
      const text = "'SUBMIT_' + 'OK'"
      const prefilled = await terminals.prefill(id, text)
      if (!prefilled.ok) throw new Error(prefilled.reason)
      const { ticket } = prefilled
      // The prompt mark is counted while parsed, with the seq of the chunk that drew it.
      expect(ticket).toMatchObject({ generation: 1, humanInputRevision: 0 })
      expect(prompts.at(-1)).toMatchObject({ sessionId: id, generation: 1, promptRevision: ticket.promptRevision })
      const before = await terminals.inspect(id)
      expect(before).toMatchObject({ promptRevision: ticket.promptRevision, promptSeq: prompts.at(-1)!.seq })
      expect(before.promptSeq).toBeGreaterThan(0); expect(before.promptSeq).toBeLessThanOrEqual(ticket.seq)
      await until(async () => (await line()).endsWith(text))
      // A focus report is not typing; neither is any answer xterm gives a TUI's query (D44).
      // D69: mouse reports (wheel/click over a card whose TUI tracks the mouse) are not typing either.
      expect(['\x1b[O', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[?2026;2$y', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', '\x1bP>|xterm.js(5.5.0)\x1b\\', '\x1b[<64;12;5M', '\x1b[<0;3;9m\x1b[<0;3;9M', '\x1b[M !!'].every(terminalReport)).toBe(true)
      expect(['a', '\r', '\x1b[A', '\x1b[15~', '\x03', 'echo \x1b[12;40R', '\x1b'].some(terminalReport)).toBe(false)
      terminals.input(id, '\x1b[I')
      expect((await terminals.inspect(id)).humanInputRevision).toBe(0)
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
      const submitted = terminals.submit(id, text, ticket, count)
      expect(submitted).toMatchObject({ submitted: true }); expect(calls).toBe(1)
      await until(async () => { const screen = await terminals.inspect(id); return screen.lines.includes('SUBMIT_OK') && screen.promptRevision > ticket.promptRevision })
      // The prompt after the run comes from output received after the Enter; the old ticket no longer holds.
      expect(prompts.at(-1)!.seq).toBeGreaterThan((submitted as { seq: number }).seq)
      expect(terminals.submit(id, text, ticket, count)).toEqual({ submitted: false, reason: 'prompt_changed' })
      // Typing after the prefill invalidates its ticket.
      const second = await terminals.prefill(id, 'codex ')
      if (!second.ok) throw new Error(second.reason)
      await until(async () => (await line()).endsWith('codex '))
      terminals.input(id, 'x')
      expect((await terminals.inspect(id)).humanInputRevision).toBe(1)
      expect(terminals.submit(id, 'codex ', second.ticket, count)).toEqual({ submitted: false, reason: 'human_typed' })
      terminals.input(id, '\x03')
      // Styled runs of the requested rows: default colors are -1, a palette color its index; out-of-range rows skipped.
      // Written by the Console, not Write-Output: PSStyle drops the escape under NO_COLOR, set in some environments.
      terminals.write(id, "[Console]::Out.WriteLine('STY' + [char]27 + '[2;3;31mDIM' + [char]27 + '[0m')\r")
      await until(async () => (await terminals.inspect(id)).lines.includes('STYDIM'))
      const row = (await terminals.inspect(id)).lines.indexOf('STYDIM')
      const { styled } = await terminals.inspect(id, { styled: [row, 999, -1] })
      expect(styled).toHaveLength(1)
      expect(styled![0].runs.slice(0, 2)).toEqual([
        { text: 'STY', fg: -1, bg: -1, dim: false, italic: false, inverse: false },
        { text: 'DIM', fg: 1, bg: -1, dim: true, italic: true, inverse: false }
      ])
      expect((await terminals.inspect(id)).styled).toBeUndefined()
      const marks = prompts.length, revision = (await terminals.inspect(id)).promptRevision
      stop()
      terminals.write(id, '\r')
      await until(async () => (await terminals.inspect(id)).promptRevision > revision)
      expect(prompts).toHaveLength(marks)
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL)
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL)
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 400'])
      const counter = countKills(terminals, id)
      await wait(300)
      await terminals.stop(id)
      await until(async () => (await terminals.snapshot(id)).exited)
      expect(counter.kills).toBe(0)
    } finally { await terminals.close() }
  }, 20000)
  it('refuses launches once closing, so a launch resolving late cannot escape the shutdown', async () => {
    const terminals = new Terminals(() => {})
    await terminals.close()
    expect(() => terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ISOLATED_SHELL)).toThrow('encerrando')
  })
  it('retains a bounded number of exited sessions with their final screen', async () => {
    const terminals = new Terminals(() => {}, () => {}, { live: 12, retainedExited: 2 })
    try {
      const ids: string[] = []
      for (const marker of ['one', 'two', 'three']) {
        const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), ['-NoProfile', '-Command', `Write-Output FINAL_${marker}`])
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
    expect(resolveCommand('pwsh').file).toMatch(/pwsh.exe$/)
    const events: any[] = []
    const terminals = new Terminals(event => events.push(event))
    try {
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd(), ISOLATED_SHELL)
      // No prompt injection into agents: this is a disposable PowerShell test only.
      await wait(1000)
      terminals.input(id, "Write-Output ('PTY_' + 'ação_391')\r")
      let snapshot = await terminals.snapshot(id)
      const deadline = Date.now() + 10000
      while (!snapshot.data.includes('PTY_ação_391') && Date.now() < deadline) { await wait(50); snapshot = await terminals.snapshot(id) }
      expect(snapshot.data).toContain('PTY_ação_391')
      expect(snapshot.seq).toBeGreaterThan(0)
      const inspection = await terminals.inspect(id)
      expect(inspection).toMatchObject({ generation: 1, exited: false, cols: 90, rows: 24, altScreen: false })
      expect(inspection.lines.some(line => line.includes('PTY_ação_391'))).toBe(true)
      expect(inspection.lastHumanInputAt).not.toBe(null)
      expect(inspection.lastOutputAt).toBeGreaterThan(inspection.lastHumanInputAt!)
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
  it('classifies real PTY exit for queued and uncertain deliveries', async () => {
    const store = new Store(':memory:')
    const requests = new Requests(store.db)
    let exitObserved = false
    const terminals = new Terminals(() => {}, id => { requests.targetExited(id); exitObserved = true })
    try {
      const target = terminals.launch(randomUUID(), 'pwsh', process.cwd(), ISOLATED_SHELL).id
      const queued = requests.send('origin', target, 'not delivered')
      const attempted = requests.send('origin', target, 'attempted')
      requests.attempted(attempted.id)
      await wait(1000)
      terminals.input(target, 'exit\r')
      const deadline = Date.now() + 10000
      while (!exitObserved && Date.now() < deadline) await wait(50)
      expect(exitObserved).toBe(true)
      expect(requests.get(queued.id)).toMatchObject({ outcome: 'failed', reason: 'target_exited' })
      expect(requests.get(attempted.id)).toMatchObject({ outcome: 'unknown', reason: 'target_exited' })
    } finally { terminals.close(); store.close() }
  }, 20000)
})
