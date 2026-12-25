import * as pty from 'node-pty'
import headless from '@xterm/headless'
import serializer from '@xterm/addon-serialize'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { Snapshot, TerminalEvent } from '../../packages/protocol'

// User configuration that selects the TUI's own login/config; everything else under these prefixes is a parent identity.
const PRESERVED = new Set(['CODEX_HOME', 'CLAUDE_CONFIG_DIR'])
export function agentEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined && (PRESERVED.has(key.toUpperCase()) || !/^(CLAUDE|MAESTRI_|CODEX_|STCORE_|ELECTRON_|NODE_OPTIONS$)/i.test(key)))) as Record<string, string>
}
// As the Maestri does (5.65, progress/v5/maestri-referencia-2026-10-29.md): every PTY presents itself as a modern Unicode
// terminal. Claude Code reads only these signals (WT_SESSION, TERM, TERM_PROGRAM) and otherwise draws the ASCII ">"
// prompt and plain glyphs (D65); the WT_SESSION id is the app's own, one per run, and TERM_PROGRAM is dropped on Windows.
export function terminalIdentity(wtSessionId: string, platform = process.platform, lang?: string): Record<string, string> {
  return { TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: lang ?? 'en_US.UTF-8', ...(platform === 'win32' ? { WT_SESSION: wtSessionId } : { TERM_PROGRAM: 'staticCore' }) }
}
export function resolveShell(source = process.env): string {
  for (const directory of (source.Path || source.PATH || '').split(delimiter)) {
    const file = join(directory.replace(/^"|"$/g, ''), 'pwsh.exe')
    if (existsSync(file)) return file
  }
  throw new Error('pwsh não encontrado no PATH')
}
// The longest a prefill holds the PTY's resizes for its submit (the launcher waits 3 s for the echo).
const RESIZE_HOLD = 5000
// The emulator read by main (snapshots, an agent card's check, the prompt) is built like the card's xterm (D71): on
// Windows the PTY is a ConPTY, and the renderer has declared it since D14 (4efd781) so that both grow rows the way
// ConPTY repaints. Same bytes, same rules.
export function headlessOptions(platform: NodeJS.Platform = process.platform) {
  return { cols: 90, rows: 24, scrollback: 2000, allowProposedApi: true, ...(platform === 'win32' ? { windowsPty: { backend: 'conpty' as const } } : {}) }
}
// D71 (user test 2026-11-03, reproduced with Codex 0.166 in a ConPTY): after a resize that changes the width, ConPTY
// hands over a repaint with the first eight columns of every row blank ("nAI Codex", "dex to do anything"): the card
// shows it until the TUI redraws everything. The next height-only resize gets a clean repaint, so a width change here is
// followed at once by one: one extra row, then the size asked for (back to back is enough; also clean for a shell).
export function resizeSteps(current: { cols: number; rows: number }, next: { cols: number; rows: number }, platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' && next.cols !== current.cols ? [{ cols: next.cols, rows: next.rows + 1 }, next] : [next]
}
// What the renderer's xterm sends by itself, never a person typing: focus reports, and its answers to a TUI's queries
// (device attributes, cursor position, mode reports, OSC colors, DCS replies). Not typing: nobody is at the keyboard (D44).
// Mouse reports (SGR "\x1b[<b;x;yM"/"m" and X10 "\x1b[Mbxy") are the wheel or a click over the card while a TUI tracks
// the mouse: looking at a card is not typing either (D69).
// The bundled ConPTY (conpty.dll + OpenConsole.exe of node-pty, as the Maestri spawns): the inbox one answers DA1 and
// CPR itself; this one passes the queries through to the headless emulator, the single responder. STCORE_SYSTEM_CONPTY=1 keeps Windows' own, to compare.
export function bundledConpty(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  return platform === 'win32' && env.STCORE_SYSTEM_CONPTY !== '1'
}
const REPORT = /^(?:\x1b\[[IO]|\x1b\[[?>]?[\d;]*c|\x1b\[\??\d+;\d+R|\x1b\[\??[\d;]+\$y|\x1b\][\d;]+[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3})+$/
export const terminalReport = (data: string) => REPORT.test(data)
export type LaunchOptions = { args?: string[]; id?: string; generation?: number }
export type Inspection = {
  sessionId: string; generation: number; exited: boolean
  lines: string[]; cols: number; rows: number
  // atPrompt: the shell's prompt is free (no Enter since it was drawn); promptRevision: how many it has drawn.
  atPrompt: boolean; promptRevision: number
}
// The state a prefill wrote over (§6.1 §4); submit presses Enter only if nothing of it changed since.
export type PrefillTicket = { generation: number; humanInputRevision: number; promptRevision: number; seq: number }
export type PrefillResult = { ok: true; ticket: PrefillTicket } | { ok: false; reason: 'busy' | 'timeout' | 'exited' | 'human_typed' | 'cancelled' }
export type SubmitResult = { submitted: true; seq: number } | { submitted: false; reason: 'human_typed' | 'changed' | 'prompt_changed' | 'generation_changed' | 'exited' | 'reserve_failed' } | { submitted: 'unknown'; reason: 'write_failed' }
type Session = { id: string; workspaceId: string; generation: number; pty: pty.IPty; terminal: InstanceType<typeof headless.Terminal>; serialize: InstanceType<typeof serializer.SerializeAddon>; seq: number; parsed: number; pending: Promise<void>; exited: boolean; exit: Promise<void>; ending: Promise<void> | null; queuedBytes: number; paused: boolean; lastOutputAt: number | null; lastTypedAt: number | null; prefilling: boolean; resizeHold: ReturnType<typeof setTimeout> | null; heldSize: { cols: number; rows: number } | null; atPrompt: boolean; humanInputRevision: number; promptRevision: number }
export class Terminals {
  private sessions = new Map<string, Session>()
  private retained: string[] = []
  private closing = false
  // The WT_SESSION every PTY of this run presents (terminalIdentity).
  private wtSessionId = randomUUID()
  constructor(private emit: (event: TerminalEvent) => void, private exited: (id: string) => void = () => {}, private limits = { live: 12, retainedExited: 20 }) {}
  launch(workspaceId: string, cwd: string, { args = [], id = randomUUID(), generation = 1 }: LaunchOptions = {}) {
    // A launch that resolves after close() would escape the shutdown.
    if (this.closing) throw new Error('O app está encerrando: nenhum terminal novo foi aberto')
    if (!/^[0-9a-f-]{36}$/i.test(id) || this.sessions.has(id)) throw new Error('Id de terminal inválido ou repetido')
    if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Geração inválida')
    if ([...this.sessions.values()].filter(s => !s.exited).length >= this.limits.live) throw new Error('Limite de terminais por instância atingido')
    const terminal = new headless.Terminal(headlessOptions())
    const serialize = new serializer.SerializeAddon(); terminal.loadAddon(serialize)
    let child: pty.IPty
    try {
      // The shell carries no STCORE_* variable: a terminal has no identity on the canvas.
      const env = agentEnvironment(process.env)
      for (const key of Object.keys(env)) if (['TERM', 'COLORTERM', 'TERM_PROGRAM', 'WT_SESSION'].includes(key.toUpperCase())) delete env[key]
      child = pty.spawn(resolveShell(), ['-NoLogo', ...args], {
        name: 'xterm-256color', cwd, cols: 90, rows: 24, env: { ...env, ...terminalIdentity(this.wtSessionId, process.platform, process.env.LANG) }, useConptyDll: bundledConpty()
      })
    } catch (error) { terminal.dispose(); throw error }
    let exit!: () => void
    const s: Session = { id, workspaceId, generation, pty: child, terminal, serialize, seq: 0, parsed: 0, pending: Promise.resolve(), exited: false, exit: new Promise<void>(resolve => { exit = resolve }), ending: null, queuedBytes: 0, paused: false, lastOutputAt: null, lastTypedAt: null, prefilling: false, resizeHold: null, heldSize: null, atPrompt: false, humanInputRevision: 0, promptRevision: 0 }
    this.sessions.set(s.id, s)
    // The shell marks each prompt it draws (shell-launch PROMPT_MARK); Enter leaves it (input/write).
    terminal.parser.registerOscHandler(633, data => {
      if (data === 'A') { s.atPrompt = true; s.promptRevision++ }
      return true
    })
    // The headless emulator is the single responder to terminal queries; the renderer forwards only human input.
    terminal.onData(data => { if (!s.exited) { try { child.write(data) } catch {} } })
    child.onData(data => {
      const seq = ++s.seq
      const size = Buffer.byteLength(data)
      s.queuedBytes += size
      if (s.queuedBytes > 1048576 && !s.paused) { child.pause(); s.paused = true }
      s.pending = s.pending.then(() => new Promise<void>(resolve => { terminal.write(data, resolve) })).then(() => {
        s.parsed = seq; s.lastOutputAt = performance.now()
        s.queuedBytes -= size
        if (s.paused && s.queuedBytes < 262144 && !s.exited) { child.resume(); s.paused = false }
        this.emit({ sessionId: s.id, seq, data })
      }).catch(error => console.warn('[terminal] output', s.id, error))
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
  // The live shell's process.
  pid(id: string) { const s = this.sessions.get(id); return s && !s.exited ? s.pty.pid : undefined }
  async snapshot(id: string): Promise<Snapshot> {
    const s = this.get(id); await s.pending
    return { sessionId: id, data: s.serialize.serialize({ scrollback: 2000 }), seq: s.parsed, cols: s.terminal.cols, rows: s.terminal.rows, exited: s.exited }
  }
  async inspect(id: string): Promise<Inspection> {
    const s = this.get(id); await s.pending
    return { sessionId: id, generation: s.generation, exited: s.exited, lines: viewport(s.terminal), cols: s.terminal.cols, rows: s.terminal.rows, atPrompt: s.atPrompt, promptRevision: s.promptRevision }
  }
  // Human keystrokes from the renderer; they hand control of the session to the human.
  // A focus report (the human focusing the card, with focus reporting on) is not typing: it does not cancel a prefill
  // nor count in humanInputRevision.
  input(id: string, data: string) {
    // Keystrokes and focus reports to a terminal that already ended are dropped, not an error: closing a card makes
    // xterm emit a focus-out at that very moment (D66, aceite 2026-10-29).
    const s = this.get(id); if (s.exited) return
    if (!terminalReport(data)) { s.lastTypedAt = performance.now(); s.humanInputRevision++ }
    if (data.includes('\r')) s.atPrompt = false
    s.pty.write(data)
  }
  // What is checked synchronously right before an agent card's text is typed (terminal-typing.ts): a prefill in course or
  // its held resize, the last human typing (performance.now clock), the shell's prompt and whether it is in the middle of
  // an unfinished command (continuation).
  guard(id: string): { exited: boolean; prefilling: boolean; lastTypedAt: number | null; atPrompt: boolean; promptRevision: number; continuation?: boolean } | undefined {
    const s = this.sessions.get(id)
    return s && { exited: s.exited, prefilling: s.prefilling || !!s.resizeHold, lastTypedAt: s.lastTypedAt, atPrompt: s.atPrompt, promptRevision: s.promptRevision, continuation: !s.exited && !s.atPrompt && continuationLine(s.terminal) }
  }
  // Supervisor-originated writes (what an agent card sends); never counted as human input.
  write(id: string, data: string) { const s = this.get(id); if (s.exited) throw new Error('Terminal encerrado'); if (data.includes('\r')) s.atPrompt = false; s.pty.write(data) }
  // Pre-types a fixed command at the shell's idle prompt, without Enter (L4.4): only once the shell marked
  // a prompt with no Enter since (a program run from it draws no mark), once its last line is a bare `PS <path>> `
  // with the cursor right after it and no output for `quiet` ms. Gives up when the human types after the request, on
  // exit or after `timeout`; it never writes over a line the user is editing. The ticket records what it wrote over.
  // signal (the boot item's cancel): checked right before the write, with no await between them.
  // holdResize (a prefill that submit follows): from the write until submit's final answer (at most RESIZE_HOLD ms),
  // a resize of the PTY waits. A wrapped prompt (a long cwd) redrawn at another width comes back garbled on screen
  // (gaps, overwritten cells), so the line would never match again and the Enter would never be written.
  async prefill(id: string, text: string, { timeout = 10000, quiet = 300, signal, holdResize = false }: { timeout?: number; quiet?: number; signal?: AbortSignal; holdResize?: boolean } = {}): Promise<PrefillResult> {
    const s = this.get(id)
    if (!/^[^\p{Cc}\p{Cf}]{1,512}$/u.test(text)) throw new Error('Texto pré-digitado recusado')
    if (s.exited) return { ok: false, reason: 'exited' }
    if (s.prefilling) return { ok: false, reason: 'busy' }
    const requested = performance.now(), typed = s.humanInputRevision
    s.prefilling = true
    try {
      for (const deadline = requested + timeout; performance.now() < deadline; await new Promise(resolve => setTimeout(resolve, 50))) {
        await s.pending
        if (signal?.aborted) return { ok: false, reason: 'cancelled' }
        if (s.exited) return { ok: false, reason: 'exited' }
        if (s.humanInputRevision !== typed) return { ok: false, reason: 'human_typed' }
        if (s.atPrompt && s.lastOutputAt !== null && performance.now() - s.lastOutputAt >= quiet && idlePrompt(s.terminal)) {
          s.pty.write(text)
          if (holdResize) this.holdResize(s)
          return { ok: true, ticket: { generation: s.generation, humanInputRevision: s.humanInputRevision, promptRevision: s.promptRevision, seq: s.parsed } }
        }
      }
      return { ok: false, reason: 'timeout' }
    } finally { s.prefilling = false }
  }
  // Presses Enter on a prefilled line (§6.1 §4), synchronously: same PTY generation, no typing and no new prompt since
  // the ticket, and the logical line is exactly the prompt plus `text` with nothing typed after the cursor. The screen
  // is read as parsed so far: a caller waits for the echo of the prefill first, or gets 'changed'. beforeEnter runs
  // after every check and right before the write, with no await between them; if it throws nothing is written. A
  // failed write may have reached the shell: 'unknown', never retried. seq: the last output received before the Enter.
  // Any final answer (all but 'changed', which the caller asks again) lets a held resize through.
  submit(id: string, text: string, ticket: PrefillTicket, beforeEnter: () => void): SubmitResult {
    const s = this.sessions.get(id)
    const result = this.trySubmit(s, text, ticket, beforeEnter)
    if (s && !(result.submitted === false && result.reason === 'changed')) this.releaseResize(s)
    return result
  }
  private trySubmit(s: Session | undefined, text: string, ticket: PrefillTicket, beforeEnter: () => void): SubmitResult {
    if (!s || s.exited) return { submitted: false, reason: 'exited' }
    if (s.generation !== ticket.generation) return { submitted: false, reason: 'generation_changed' }
    if (s.humanInputRevision !== ticket.humanInputRevision) return { submitted: false, reason: 'human_typed' }
    if (s.promptRevision !== ticket.promptRevision) return { submitted: false, reason: 'prompt_changed' }
    if (!prefilledLine(s.terminal, text)) return { submitted: false, reason: 'changed' }
    try { beforeEnter() } catch { return { submitted: false, reason: 'reserve_failed' } }
    try { s.pty.write('\r') } catch { return { submitted: 'unknown', reason: 'write_failed' } }
    s.atPrompt = false
    return { submitted: true, seq: s.seq }
  }
  async resize(id: string, cols: number, rows: number) {
    const s = this.get(id)
    // During a prefill's hold only the last size is kept; it is applied when the hold ends.
    if (s.resizeHold) { s.heldSize = { cols, rows }; return }
    // node-pty throws for a shell that ended before its exit event got here. Nothing appended to pending may reject: the
    // output after it, the snapshots and the exit event all wait on that chain.
    s.pending = s.pending.then(() => {
      if (s.exited) return
      for (const size of resizeSteps({ cols: s.terminal.cols, rows: s.terminal.rows }, { cols, rows })) { s.pty.resize(size.cols, size.rows); s.terminal.resize(size.cols, size.rows) }
    }).catch(error => console.warn('[terminal] resize', s.id, error))
    await s.pending
  }
  private holdResize(s: Session) {
    if (s.resizeHold) clearTimeout(s.resizeHold)
    s.resizeHold = setTimeout(() => this.releaseResize(s), RESIZE_HOLD)
    s.resizeHold.unref?.()
  }
  private releaseResize(s: Session) {
    if (!s.resizeHold) return
    clearTimeout(s.resizeHold); s.resizeHold = null
    const size = s.heldSize; s.heldSize = null
    if (size && !s.exited) void this.resize(s.id, size.cols, size.rows).catch(() => {})
  }
  // Ends the whole process tree; a missing session still throws synchronously.
  stop(id: string): Promise<void> { const s = this.get(id); return s.ending ?? (s.exited ? Promise.resolve() : end(s)) }
  // Refuses launches from here on; an Encerrar already running is awaited, not repeated.
  close() { this.closing = true; return Promise.all([...this.sessions.values()].filter(s => s.ending || !s.exited).map(end)).then(() => {}) }
}
type HeadlessTerminal = InstanceType<typeof headless.Terminal>
// The logical line up to the cursor (a long path wraps the prompt) on the main screen, or null when something is
// written after the cursor. With `prediction`, dim cells after it (PSReadLine's inline prediction, which Enter does not
// accept) do not count. The prompt's last space may be a cursor move, not a written cell.
function cursorLine(terminal: HeadlessTerminal, { prediction = false } = {}) {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return null
  let row = buffer.baseY + buffer.cursorY
  const current = buffer.getLine(row)
  if (!current) return null
  const cell = buffer.getNullCell()
  for (let x = buffer.cursorX; x < current.length; x++) if (current.getCell(x, cell)?.getChars().trim() && !(prediction && cell.isDim())) return null
  let line = current.translateToString(false, 0, buffer.cursorX)
  while (row > 0 && buffer.getLine(row)?.isWrapped) line = (buffer.getLine(--row)?.translateToString(false) ?? '') + line
  return line
}
// Exactly the prompt, with nothing after the cursor (typed text, a prediction). A Windows path has no '>', so anything
// typed after the prompt fails the match.
function idlePrompt(terminal: HeadlessTerminal) {
  const line = cursorLine(terminal)
  return line !== null && /^PS [^>]*> $/.test(line)
}
// Exactly the prompt followed by `text`, ignoring a prediction after the cursor.
function prefilledLine(terminal: HeadlessTerminal, text: string) {
  const line = cursorLine(terminal, { prediction: true }), prompt = line === null ? null : /^PS [^>]*> /.exec(line)
  return !!prompt && line!.slice(prompt[0].length) === text
}
// The cursor is on a line of pwsh's continuation prompt, whatever is typed on it: an unfinished command, which draws no
// prompt mark and so is not told from a running program by atPrompt.
function continuationLine(terminal: HeadlessTerminal) {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return false
  let row = buffer.baseY + buffer.cursorY
  while (row > 0 && buffer.getLine(row)?.isWrapped) row--
  return buffer.getLine(row)?.translateToString(false, 0, 3) === '>> '
}
// The visible rows as text, right-trimmed.
function viewport(terminal: HeadlessTerminal): string[] {
  const buffer = terminal.buffer.active
  return Array.from({ length: terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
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
