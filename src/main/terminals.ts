import * as pty from 'node-pty'
import headless from '@xterm/headless'
import serializer from '@xterm/addon-serialize'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { Snapshot, TerminalEvent } from '../../packages/protocol'

// User configuration that selects the TUI's own login/config; everything else under these prefixes is a parent identity.
const PRESERVED = new Set(['CODEX_HOME', 'CLAUDE_CONFIG_DIR'])
export function agentEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined && (PRESERVED.has(key.toUpperCase()) || !/^(CLAUDE|MAESTRI_|CODEX_|STCORE_|ELECTRON_|NODE_OPTIONS$)/i.test(key)))) as Record<string, string>
}
export function resolveCommand(program: 'pwsh' | 'claude' | 'codex', source = process.env, extra: string[] = []): { file: string; args: string[] } {
  const paths = (source.Path || source.PATH || '').split(delimiter)
  for (const extension of ['.exe', '.cmd']) for (const directory of paths) {
    const file = join(directory.replace(/^"|"$/g, ''), program + extension)
    if (!existsSync(file)) continue
    if (extension === '.exe') return { file, args: [...(program === 'pwsh' ? ['-NoLogo'] : []), ...extra] }
    if (program === 'codex') {
      const script = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      const node = paths.map(directory => join(directory.replace(/^"|"$/g, ''), 'node.exe')).find(file => existsSync(file))
      if (node && existsSync(script)) return { file: node, args: [script, ...extra] }
    }
    // A .cmd wrapper re-parses its arguments through cmd.exe, so no quoting is safe for them.
    if (extra.length) throw new Error(`${program} só disponível via wrapper .cmd: argumentos extras (role, hooks) recusados`)
    return { file: 'pwsh.exe', args: ['-NoLogo', '-NoProfile', '-Command', `& '${file.replaceAll("'", "''")}'`] }
  }
  throw new Error(`${program} não encontrado no PATH`)
}
// Provider switches a launcher may set besides STCORE_*: the Claude auto-updater would replace the binary under an open
// session, after its version and hash were bound to the delivery rules (L4.1).
const LAUNCH_SWITCHES = new Set(['DISABLE_AUTOUPDATER'])
// pathPrepend: absolute directories placed first on PATH (the stcore CLI); env: internal STCORE_* variables and LAUNCH_SWITCHES only.
export type LaunchOptions = { args?: string[]; env?: Record<string, string>; id?: string; generation?: number; pathPrepend?: string[] }
export type Inspection = {
  sessionId: string; generation: number; seq: number; exited: boolean
  lines: string[]; cursor: { x: number; y: number }; cols: number; rows: number
  bracketedPaste: boolean; altScreen: boolean
  lastOutputAt: number | null; lastHumanInputAt: number | null
}
type Session = { id: string; workspaceId: string; generation: number; pty: pty.IPty; terminal: InstanceType<typeof headless.Terminal>; serialize: InstanceType<typeof serializer.SerializeAddon>; seq: number; parsed: number; pending: Promise<void>; exited: boolean; exit: Promise<void>; ending: Promise<void> | null; queuedBytes: number; paused: boolean; lastOutputAt: number | null; lastHumanInputAt: number | null; lastTypedAt: number | null; program: 'pwsh' | 'claude' | 'codex'; prefilling: boolean; atPrompt: boolean }
export class Terminals {
  private sessions = new Map<string, Session>()
  private retained: string[] = []
  private closing = false
  constructor(private emit: (event: TerminalEvent) => void, private exited: (id: string) => void = () => {}, private limits = { live: 12, retainedExited: 20 }) {}
  launch(workspaceId: string, program: 'pwsh' | 'claude' | 'codex', cwd: string, options: string[] | LaunchOptions = {}) {
    const { args = [], env = {}, id = randomUUID(), generation = 1, pathPrepend = [] } = Array.isArray(options) ? { args: options } : options
    // A launch that resolves after close() (e.g. still detecting a version) would escape the shutdown.
    if (this.closing) throw new Error('O app está encerrando: nenhum terminal novo foi aberto')
    if (!/^[0-9a-f-]{36}$/i.test(id) || this.sessions.has(id)) throw new Error('Id de terminal inválido ou repetido')
    if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Geração inválida')
    for (const [key, value] of Object.entries(env)) if (!(/^STCORE_[A-Z0-9_]{1,64}$/.test(key) || LAUNCH_SWITCHES.has(key)) || typeof value !== 'string' || value.includes('\0') || value.length > 4096) throw new Error(`Variável interna recusada: ${key}`)
    for (const directory of pathPrepend) if (!isAbsolute(directory) || directory.includes(delimiter) || /[\0"]/.test(directory)) throw new Error('Diretório de PATH recusado')
    if ([...this.sessions.values()].filter(s => !s.exited).length >= this.limits.live) throw new Error('Limite de terminais por instância atingido')
    const terminal = new headless.Terminal({ cols: 90, rows: 24, scrollback: 2000, allowProposedApi: true })
    const serialize = new serializer.SerializeAddon(); terminal.loadAddon(serialize)
    let child: pty.IPty
    try {
      const command = resolveCommand(program, process.env, args)
      const base = agentEnvironment(process.env)
      const pathKey = Object.keys(base).find(key => key.toUpperCase() === 'PATH') ?? 'Path'
      if (pathPrepend.length) base[pathKey] = [...pathPrepend, base[pathKey] ?? ''].join(delimiter)
      child = pty.spawn(command.file, command.args, {
        name: 'xterm-256color', cwd, cols: 90, rows: 24, env: { ...base, ...env }
      })
    } catch (error) { terminal.dispose(); throw error }
    let exit!: () => void
    const s: Session = { id, workspaceId, generation, pty: child, terminal, serialize, seq: 0, parsed: 0, pending: Promise.resolve(), exited: false, exit: new Promise<void>(resolve => { exit = resolve }), ending: null, queuedBytes: 0, paused: false, lastOutputAt: null, lastHumanInputAt: null, lastTypedAt: null, program, prefilling: false, atPrompt: false }
    this.sessions.set(s.id, s)
    // The Terminal card's shell marks each prompt it draws (shell-launch PROMPT_MARK); Enter leaves it (input/write).
    terminal.parser.registerOscHandler(633, data => { if (data === 'A') s.atPrompt = true; return true })
    // The headless emulator is the single responder to terminal queries; the renderer forwards only human input.
    terminal.onData(data => { if (!s.exited) { try { child.write(data) } catch {} } })
    child.onData(data => {
      const seq = ++s.seq
      const size = Buffer.byteLength(data)
      s.queuedBytes += size
      if (s.queuedBytes > 1048576 && !s.paused) { child.pause(); s.paused = true }
      s.pending = s.pending.then(() => new Promise<void>(resolve => terminal.write(data, resolve))).then(() => {
        s.parsed = seq; s.lastOutputAt = performance.now(); this.emit({ sessionId: s.id, seq, data })
        s.queuedBytes -= size
        if (s.paused && s.queuedBytes < 262144 && !s.exited) { child.resume(); s.paused = false }
      })
    })
    child.onExit(({ exitCode }) => {
      s.exited = true; exit()
      this.exited(s.id)
      void s.pending.then(() => { this.emit({ sessionId: s.id, exited: true, exitCode }); this.retain(s.id) })
    })
    return { id: s.id, generation }
  }
  // Exited sessions keep their final screen for reattach, up to a bounded count.
  private retain(id: string) {
    this.retained.push(id)
    while (this.retained.length > this.limits.retainedExited) this.release(this.retained.shift()!)
  }
  private release(id: string) {
    const s = this.sessions.get(id); if (!s) return
    s.terminal.dispose(); this.sessions.delete(id)
    this.retained = this.retained.filter(other => other !== id)
  }
  dispose(id: string) { const s = this.get(id); if (!s.exited) throw new Error('Terminal ainda ativo'); this.release(id) }
  private get(id: string) { const s = this.sessions.get(id); if (!s) throw new Error('Terminal não existe nesta execução'); return s }
  async snapshot(id: string): Promise<Snapshot> {
    const s = this.get(id); await s.pending
    return { sessionId: id, data: s.serialize.serialize({ scrollback: 2000 }), seq: s.parsed, cols: s.terminal.cols, rows: s.terminal.rows, exited: s.exited }
  }
  async inspect(id: string): Promise<Inspection> {
    const s = this.get(id); await s.pending
    const buffer = s.terminal.buffer.active
    const lines = Array.from({ length: s.terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
    return {
      sessionId: id, generation: s.generation, seq: s.parsed, exited: s.exited,
      lines, cursor: { x: buffer.cursorX, y: buffer.cursorY }, cols: s.terminal.cols, rows: s.terminal.rows,
      bracketedPaste: s.terminal.modes.bracketedPasteMode, altScreen: buffer.type === 'alternate',
      lastOutputAt: s.lastOutputAt, lastHumanInputAt: s.lastHumanInputAt
    }
  }
  // Human keystrokes from the renderer; they hand control of the session to the human.
  // A focus report (the human focusing the card, with focus reporting on) is not typing: it does not cancel a prefill.
  input(id: string, data: string) {
    const s = this.get(id); if (s.exited) throw new Error('Terminal encerrado')
    s.lastHumanInputAt = performance.now()
    if (data !== '\x1b[I' && data !== '\x1b[O') s.lastTypedAt = s.lastHumanInputAt
    if (data.includes('\r')) s.atPrompt = false
    s.pty.write(data)
  }
  // Supervisor-originated writes (delivery); never counted as human input.
  write(id: string, data: string) { const s = this.get(id); if (s.exited) throw new Error('Terminal encerrado'); if (data.includes('\r')) s.atPrompt = false; s.pty.write(data) }
  // Pre-types a fixed command at the shell's idle prompt, without Enter (L4.4): only on a pwsh card whose shell marked
  // a prompt with no Enter since (a program run from it draws no mark), once its last line is a bare `PS <path>> `
  // with the cursor right after it and no output for `quiet` ms. Gives up (false) when the
  // human types after the request, on exit or after `timeout`; it never writes over a line the user is editing.
  async prefill(id: string, text: string, { timeout = 10000, quiet = 300 } = {}): Promise<boolean> {
    const s = this.get(id)
    if (!/^[^\p{Cc}\p{Cf}]{1,512}$/u.test(text)) throw new Error('Texto pré-digitado recusado')
    if (s.program !== 'pwsh' || s.exited || s.prefilling) return false
    const requested = performance.now()
    s.prefilling = true
    try {
      for (const deadline = requested + timeout; performance.now() < deadline; await new Promise(resolve => setTimeout(resolve, 50))) {
        await s.pending
        if (s.exited || (s.lastTypedAt ?? -Infinity) >= requested) return false
        if (s.atPrompt && s.lastOutputAt !== null && performance.now() - s.lastOutputAt >= quiet && idlePrompt(s.terminal)) { s.pty.write(text); return true }
      }
      return false
    } finally { s.prefilling = false }
  }
  async resize(id: string, cols: number, rows: number) {
    const s = this.get(id)
    s.pending = s.pending.then(() => {
      if (s.exited) return
      s.pty.resize(cols, rows); s.terminal.resize(cols, rows)
    })
    await s.pending
  }
  // Ends the whole process tree; a missing session still throws synchronously.
  stop(id: string): Promise<void> { const s = this.get(id); return s.ending ?? (s.exited ? Promise.resolve() : end(s)) }
  // Refuses launches from here on; an Encerrar already running is awaited, not repeated.
  close() { this.closing = true; return Promise.all([...this.sessions.values()].filter(s => s.ending || !s.exited).map(end)).then(() => {}) }
}
// The logical line up to the cursor (a long path wraps the prompt) is exactly the prompt, with nothing after the cursor
// (typed text, a prediction), on the main screen. The prompt's last space may be a cursor move, not a written cell.
function idlePrompt(terminal: InstanceType<typeof headless.Terminal>) {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return false
  let row = buffer.baseY + buffer.cursorY
  const current = buffer.getLine(row)
  if (!current || current.translateToString(true, buffer.cursorX).trim()) return false
  let line = current.translateToString(false, 0, buffer.cursorX)
  while (row > 0 && buffer.getLine(row)?.isWrapped) line = (buffer.getLine(--row)?.translateToString(false) ?? '') + line
  // A Windows path has no '>', so anything typed after the prompt fails the match.
  return /^PS [^>]*> $/.test(line)
}
// Closing the pseudoconsole ends only the processes attached to it; descendants with a console of their own
// (Start-Process, detached servers) survive. taskkill /T walks the tree by parent pid, so it runs while the shell is
// still alive, and only from that pid down. Once one ending runs, every stop/close shares it.
// pty.kill() never runs after the exit was observed: node-pty releases the shell's handle on exit, and kill() then
// signals the console process list by pid number, which may already belong to another process. It remains only as
// the fallback for a shell that taskkill could not end. The pseudoconsole's conhost of an ended shell is not closed
// (node-pty drops it on exit); it ends with the app.
function end(s: Session) {
  return s.ending ??= killTree(s.pty.pid)
    .then(() => Promise.race([s.exit, new Promise(resolve => setTimeout(resolve, 3000))]))
    .then(() => { if (!s.exited) { try { s.pty.kill() } catch {} } })
}
function killTree(pid: number) {
  if (process.platform !== 'win32') return Promise.resolve()
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
  return new Promise<void>(resolve => { execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, timeout: 5000 }, () => resolve()) })
}
