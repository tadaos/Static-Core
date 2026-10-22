import { describe, expect, it } from 'vitest'
import { Terminals, agentEnvironment, resolveCommand } from './terminals'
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
  it('never turns a passed-through terminal query into stray input', async () => {
    // ConPTY answers DSR/DA itself but passes XTVERSION, the kitty keyboard query and CSI 14t through.
    // The headless responder ignores those, and the renderer no longer answers, so no late reply lands
    // after ConPTY's DA1 sentinel as typed text.
    const terminals = new Terminals(() => {})
    try {
      // A short cwd: a long one wraps the prompt line and the assertion below would read the wrong row.
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile'])
      await until(async () => (await terminals.inspect(id)).lines.some(line => line.startsWith('PS ')))
      terminals.write(id, "[Console]::Write([char]27 + '[>q' + [char]27 + '[?u' + [char]27 + '[14t'); Write-Output QUERIES_SENT\r")
      await until(async () => (await terminals.inspect(id)).lines.some(line => line === 'QUERIES_SENT'))
      await wait(1000)
      const screen = await terminals.inspect(id)
      expect(screen.lines.at(screen.cursor.y)).toMatch(/^PS .*> $/)
      expect(screen.lastHumanInputAt).toBe(null)
    } finally { terminals.close() }
  }, 20000)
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile'])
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile'])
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
    expect(() => terminals.launch(randomUUID(), 'pwsh', parse(process.cwd()).root, ['-NoProfile'])).toThrow('encerrando')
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
      const { id } = terminals.launch(randomUUID(), 'pwsh', process.cwd())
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
      const target = terminals.launch(randomUUID(), 'pwsh', process.cwd()).id
      requests.grant('origin', target, 'ask')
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
