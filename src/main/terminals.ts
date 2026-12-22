import * as pty from 'node-pty'
import headless from '@xterm/headless'
import serializer from '@xterm/addon-serialize'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ProgramStatus, Snapshot, TerminalEvent } from '../../packages/protocol'
import { transportEnvironment, type Transport } from './transport'
import { SettleTracker } from './delivery/settle'
import type { Credentials } from '../cli/client'

// User configuration that selects the TUI's own login/config; everything else under these prefixes is a parent identity.
const PRESERVED = new Set(['CODEX_HOME', 'CLAUDE_CONFIG_DIR'])
export function agentEnvironment(source: NodeJS.ProcessEnv, transport?: Transport, credentials?: Credentials): Record<string, string> {
  const base = Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined && (PRESERVED.has(key.toUpperCase()) || !/^(CLAUDE|MAESTRI_|CODEX_|STCORE_|ELECTRON_|NODE_OPTIONS$)/i.test(key)))) as Record<string, string>
  return transport && credentials ? { ...base, ...transportEnvironment(transport, credentials, base) } : base
}
// As the Maestri does (5.65, progress/v5/maestri-referencia-2026-10-29.md): every PTY presents itself as a modern Unicode
// terminal. Claude Code reads only these signals (WT_SESSION, TERM, TERM_PROGRAM) and otherwise draws the ASCII ">"
// prompt and plain glyphs (D65); the WT_SESSION id is the app's own, one per run, and TERM_PROGRAM is dropped on Windows.
export function terminalIdentity(wtSessionId: string, platform = process.platform, lang?: string): Record<string, string> {
  return { TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: lang ?? 'en_US.UTF-8', ...(platform === 'win32' ? { WT_SESSION: wtSessionId } : { TERM_PROGRAM: 'staticCore' }) }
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
// The longest a prefill holds the PTY's resizes for its submit (the launcher waits 3 s for the echo).
const RESIZE_HOLD = 5000
// The emulator the delivery reads is built like the card's xterm (D71): on Windows the PTY is a ConPTY, and the
// renderer has declared it since D14 (4efd781) so that both grow rows the way ConPTY repaints. Same bytes, same rules.
export function headlessOptions(platform: NodeJS.Platform = process.platform) {
  return { cols: 90, rows: 24, scrollback: 2000, allowProposedApi: true, ...(platform === 'win32' ? { windowsPty: { backend: 'conpty' as const } } : {}) }
}
// D71 (user test 2026-11-03, reproduced with Codex 0.166 in a ConPTY): after a resize that changes the width, ConPTY
// hands over a repaint with the first eight columns of every row blank ("nAI Codex", "dex to do anything"): the card
// shows it and the delivery's emulator reads it, so the composer's "›" is gone and a request waits on no_composer
// until the TUI redraws everything. The next height-only resize gets a clean repaint, so a width change here is
// followed at once by one: one extra row, then the size asked for (back to back is enough; also clean for a shell).
export function resizeSteps(current: { cols: number; rows: number }, next: { cols: number; rows: number }, platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' && next.cols !== current.cols ? [{ cols: next.cols, rows: next.rows + 1 }, next] : [next]
}
// What the renderer's xterm sends by itself, never a person typing: focus reports, and its answers to a TUI's queries
// (device attributes, cursor position, mode reports, OSC colors, DCS replies). Counted as typing, they stopped a
// delivery's reply as human_input with nobody at the keyboard (D44, live test 2026-10-28).
// Mouse reports (SGR "\x1b[<b;x;yM"/"m" and X10 "\x1b[Mbxy") are the wheel or a click over the card while a TUI tracks
// the mouse: looking at a card is not typing either (D69, aceite 2026-10-29: an ask ended as human_input that way).
// D73 (5.69): the program-status protocol, OSC 7501 (https://www.superlogical.com/rex/docs/build/program-status).
// A program asks "ESC]7501;?ST" and reports only once a terminal answered with what it understands; Claude Code sends
// the probe before a DA1 and reports only if this answer comes first (Codex reports without asking). It reports
// "state=<s>[:app=<a>][:kind=<k>][:msg=<base64>]", and "state=clear" withdraws the report.
export const PROGRAM_STATUS_REPLY = '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\'
const STATES = new Set<ProgramStatus['state']>(['idle', 'working', 'blocked', 'done', 'error'])
const KINDS = new Set<NonNullable<ProgramStatus['kind']>>(['permission', 'question', 'auth'])
export type ProgramStatusReport = { probe: true } | { clear: true } | Omit<ProgramStatus, 'at'>
// The OSC's payload after "7501;"; null for anything malformed or unknown (ignored, nothing withdrawn).
export function parseProgramStatus(data: string): ProgramStatusReport | null {
  if (data === '?') return { probe: true }
  const fields = new Map<string, string>()
  for (const field of data.split(':')) { const at = field.indexOf('='); if (at > 0 && !fields.has(field.slice(0, at))) fields.set(field.slice(0, at), field.slice(at + 1)) }
  const state = fields.get('state'), kind = fields.get('kind'), app = fields.get('app'), msg = fields.get('msg')
  if (state === 'clear') return { clear: true }
  if (!STATES.has(state as ProgramStatus['state'])) return null
  const report: Omit<ProgramStatus, 'at'> = { state: state as ProgramStatus['state'] }
  if (KINDS.has(kind as NonNullable<ProgramStatus['kind']>)) report.kind = kind as ProgramStatus['kind']
  if (app && /^[\w.-]{1,40}$/.test(app)) report.app = app
  if (msg && /^[A-Za-z0-9+/=_-]{1,4096}$/.test(msg)) {
    const message = Buffer.from(msg, 'base64').toString('utf8').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 200)
    if (message) report.message = message
  }
  return report
}
// The bundled ConPTY (conpty.dll + OpenConsole.exe of node-pty, as the Maestri spawns): the inbox one answers DA1 and
// CPR itself, before the headless emulator, so Claude Code never reports (D73). It passes the queries through to the
// headless emulator, the single responder. STCORE_SYSTEM_CONPTY=1 keeps Windows' own, to compare.
export function bundledConpty(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  return platform === 'win32' && env.STCORE_SYSTEM_CONPTY !== '1'
}
const REPORT = /^(?:\x1b\[[IO]|\x1b\[[?>]?[\d;]*c|\x1b\[\??\d+;\d+R|\x1b\[\??[\d;]+\$y|\x1b\][\d;]+[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3})+$/
export const terminalReport = (data: string) => REPORT.test(data)
// pathPrepend: absolute directories placed first on PATH (the stcore CLI); env: internal STCORE_* variables and LAUNCH_SWITCHES only.
export type LaunchOptions = { args?: string[]; env?: Record<string, string>; id?: string; generation?: number; pathPrepend?: string[] }
// Colors of a styled run: -1 is the default color, 0..255 a palette index, 0x1000000 + rgb a 24-bit color.
export type StyledRun = { text: string; fg: number; bg: number; dim: boolean; italic: boolean; inverse: boolean }
export type Inspection = {
  sessionId: string; generation: number; seq: number; exited: boolean
  lines: string[]; cursor: { x: number; y: number }; cols: number; rows: number
  bracketedPaste: boolean; altScreen: boolean
  lastOutputAt: number | null; lastHumanInputAt: number | null
  humanInputRevision: number; promptRevision: number; promptSeq: number
  styled?: { row: number; runs: StyledRun[] }[]
  history?: string[]
  // D61 (delivery/settle.ts): the visible screen's hash, when it last changed and how many times.
  // Optional only for inspections that track none (test doubles): those are judged by quiet output alone.
  hash?: string; hashChangedAt?: number | null; hashChanges?: number
  // D62: the cursor's line up to the cursor, wrapped rows joined (delivery's Enter confirmation).
  textBeforeCursor?: string
  // D73: what the program declared by OSC 7501, null when nothing (or clear); known only, never a delivery input yet.
  reported?: ProgramStatus | null
  // S.2: the invocation active in this PTY when the report arrived (null: none, a legacy agent card or a plain shell).
  reportedInvocation?: string | null
}
// The state a prefill wrote over (§6.1 §4); submit presses Enter only if nothing of it changed since.
export type PrefillTicket = { generation: number; humanInputRevision: number; promptRevision: number; seq: number }
export type PrefillResult = { ok: true; ticket: PrefillTicket } | { ok: false; reason: 'busy' | 'timeout' | 'exited' | 'rejected' | 'human_typed' | 'cancelled' }
export type SubmitResult = { submitted: true; seq: number } | { submitted: false; reason: 'human_typed' | 'changed' | 'prompt_changed' | 'generation_changed' | 'exited' | 'reserve_failed' } | { submitted: 'unknown'; reason: 'write_failed' }
export type ShellPrompt = { sessionId: string; generation: number; seq: number; promptRevision: number }
type Session = { id: string; workspaceId: string; generation: number; pty: pty.IPty; terminal: InstanceType<typeof headless.Terminal>; serialize: InstanceType<typeof serializer.SerializeAddon>; seq: number; parsed: number; parsing: number; pending: Promise<void>; exited: boolean; exit: Promise<void>; ending: Promise<void> | null; queuedBytes: number; paused: boolean; lastOutputAt: number | null; lastHumanInputAt: number | null; lastTypedAt: number | null; program: 'pwsh' | 'claude' | 'codex'; prefilling: boolean; resizeHold: ReturnType<typeof setTimeout> | null; heldSize: { cols: number; rows: number } | null; atPrompt: boolean; humanInputRevision: number; promptRevision: number; promptSeq: number; settle: SettleTracker; scrolled: number; reported: ProgramStatus | null; reportedInvocation: string | null }
export class Terminals {
  private sessions = new Map<string, Session>()
  private promptListeners = new Set<(event: ShellPrompt) => void>()
  private retained: string[] = []
  private closing = false
  // The WT_SESSION every PTY of this run presents (terminalIdentity).
  private wtSessionId = randomUUID()
  // S.2: the invocation active in a PTY now (main sets it from the registry); asked when a report arrives.
  invocationOf: (ptyId: string) => string | null = () => null
  constructor(private emit: (event: TerminalEvent) => void, private exited: (id: string) => void = () => {}, private limits = { live: 12, retainedExited: 20 }, private transport?: Transport) {}
  launch(workspaceId: string, program: 'pwsh' | 'claude' | 'codex', cwd: string, options: string[] | LaunchOptions = {}) {
    const { args = [], env = {}, id = randomUUID(), generation = 1, pathPrepend = [] } = Array.isArray(options) ? { args: options } : options
    // A launch that resolves after close() (e.g. still detecting a version) would escape the shutdown.
    if (this.closing) throw new Error('O app está encerrando: nenhum terminal novo foi aberto')
    if (!/^[0-9a-f-]{36}$/i.test(id) || this.sessions.has(id)) throw new Error('Id de terminal inválido ou repetido')
    if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Geração inválida')
    for (const [key, value] of Object.entries(env)) if (!(/^STCORE_[A-Z0-9_]{1,64}$/.test(key) || LAUNCH_SWITCHES.has(key)) || typeof value !== 'string' || value.includes('\0') || value.length > 4096) throw new Error(`Variável interna recusada: ${key}`)
    for (const directory of pathPrepend) if (!isAbsolute(directory) || directory.includes(delimiter) || /[\0"]/.test(directory)) throw new Error('Diretório de PATH recusado')
    if ([...this.sessions.values()].filter(s => !s.exited).length >= this.limits.live) throw new Error('Limite de terminais por instância atingido')
    const terminal = new headless.Terminal(headlessOptions())
    const serialize = new serializer.SerializeAddon(); terminal.loadAddon(serialize)
    let child: pty.IPty
    try {
      const command = resolveCommand(program, process.env, args)
      const base = agentEnvironment(process.env, this.transport, env.STCORE_TOKEN ? { pipe: this.transport?.pipe ?? '', sessionId: id, generation, token: env.STCORE_TOKEN } : undefined)
      for (const key of Object.keys(base)) if (['TERM', 'COLORTERM', 'TERM_PROGRAM', 'WT_SESSION'].includes(key.toUpperCase())) delete base[key]
      Object.assign(base, terminalIdentity(this.wtSessionId, process.platform, process.env.LANG))
      const pathKey = Object.keys(base).find(key => key.toUpperCase() === 'PATH') ?? 'Path'
      if (pathPrepend.length) base[pathKey] = [...pathPrepend, base[pathKey] ?? ''].join(delimiter)
      if (!base.STCORE_PIPE && !env.STCORE_PIPE) console.warn(`[pty] spawning ${id} without inter-agent transport; STCORE_PIPE unset`)
      child = pty.spawn(command.file, command.args, {
        name: 'xterm-256color', cwd, cols: 90, rows: 24, env: { ...base, ...env }, useConptyDll: bundledConpty()
      })
    } catch (error) { terminal.dispose(); throw error }
    let exit!: () => void
    const s: Session = { id, workspaceId, generation, pty: child, terminal, serialize, seq: 0, parsed: 0, parsing: 0, pending: Promise.resolve(), exited: false, exit: new Promise<void>(resolve => { exit = resolve }), ending: null, queuedBytes: 0, paused: false, lastOutputAt: null, lastHumanInputAt: null, lastTypedAt: null, program, prefilling: false, resizeHold: null, heldSize: null, atPrompt: false, humanInputRevision: 0, promptRevision: 0, promptSeq: 0, settle: new SettleTracker(), scrolled: 0, reported: null, reportedInvocation: null }
    this.sessions.set(s.id, s)
    terminal.onScroll(() => { s.scrolled++ })
    // The Terminal card's shell marks each prompt it draws (shell-launch PROMPT_MARK); Enter leaves it (input/write).
    // Counted while parsing, so the mark belongs to the output chunk that drew it (s.parsing).
    terminal.parser.registerOscHandler(633, data => {
      if (data !== 'A') return true
      s.atPrompt = true; s.promptRevision++; s.promptSeq = s.parsing
      // S.1 (D70): the program that reported has exited; a report never outlives the return to the prompt.
      if (s.reported) {
        s.reported = null; s.reportedInvocation = null
        console.log(`[7501] ${s.id} ${s.program} clear (prompt) seq=${s.parsing}`)
        this.emit({ sessionId: s.id, reported: null })
      }
      const event = { sessionId: s.id, generation: s.generation, seq: s.parsing, promptRevision: s.promptRevision }
      for (const listener of this.promptListeners) { try { listener(event) } catch {} }
      return true
    })
    // D73: the probe is answered while parsed, so the answer is written before the emulator's to the DA1 that follows
    // it (Claude Code waits for that order). Each change of the declared state is kept, sent to the card and logged.
    terminal.parser.registerOscHandler(7501, data => {
      const report = parseProgramStatus(data)
      if (!report) return true
      if ('probe' in report) { if (!s.exited) { try { child.write(PROGRAM_STATUS_REPLY) } catch {} } return true }
      const next = 'clear' in report ? null : { ...report, at: Date.now() }
      const previous = s.reported, previousInvocation = s.reportedInvocation
      // S.2: the invocation active when the report arrived; only that invocation's label may use it.
      let invocation: string | null = null
      if (next) { try { invocation = this.invocationOf(s.id) } catch {} }
      s.reported = next; s.reportedInvocation = invocation
      if (previousInvocation === invocation && JSON.stringify(previous && { ...previous, at: 0 }) === JSON.stringify(next && { ...next, at: 0 })) return true
      console.log(`[7501] ${s.id} ${s.program} ${next ? `${next.state}${next.kind ? ':' + next.kind : ''}${next.app ? ' app=' + next.app : ''}${next.message ? ' msg=' + JSON.stringify(next.message) : ''}` : 'clear'} invocation=${invocation ?? '-'} seq=${s.parsing}`)
      this.emit({ sessionId: s.id, reported: next })
      return true
    })
    // The headless emulator is the single responder to terminal queries; the renderer forwards only human input.
    terminal.onData(data => { if (!s.exited) { try { child.write(data) } catch {} } })
    child.onData(data => {
      const seq = ++s.seq
      const size = Buffer.byteLength(data)
      s.queuedBytes += size
      if (s.queuedBytes > 1048576 && !s.paused) { child.pause(); s.paused = true }
      s.pending = s.pending.then(() => new Promise<void>(resolve => { s.parsing = seq; terminal.write(data, resolve) })).then(() => {
        s.parsed = seq; s.lastOutputAt = performance.now()
        s.settle.output(s.lastOutputAt, viewport(terminal), s.scrolled)
        this.emit({ sessionId: s.id, seq, data })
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
  // The live shell's process.
  pid(id: string) { const s = this.sessions.get(id); return s && !s.exited ? s.pty.pid : undefined }
  async snapshot(id: string): Promise<Snapshot> {
    const s = this.get(id); await s.pending
    return { sessionId: id, data: s.serialize.serialize({ scrollback: 2000 }), seq: s.parsed, cols: s.terminal.cols, rows: s.terminal.rows, exited: s.exited, reported: s.reported }
  }
  // styled: viewport rows (0-based, as `lines`) to return as runs of cells with the same style; out-of-range rows are
  // skipped. Placeholders and predictions are told from typed text by these styles (§6.2).
  // history: up to that many buffer rows ending at the viewport's last, scrollback included, with rows the terminal
  // wrapped joined into one line (D59: a long reply read whole, not only its visible end).
  async inspect(id: string, { styled, history }: { styled?: number[]; history?: number } = {}): Promise<Inspection> {
    const s = this.get(id); await s.pending
    const buffer = s.terminal.buffer.active
    const lines = viewport(s.terminal)
    const rows =[...new Set(styled ?? [])].filter(row => Number.isInteger(row) && row >= 0 && row < s.terminal.rows)
    let past: string[] | undefined
    if (history && history > 0) {
      past = []
      for (let row = Math.max(0, buffer.length - Math.floor(history)); row < buffer.length; row++) {
        const line = buffer.getLine(row)
        const text = line?.translateToString(false) ?? ''
        if (line?.isWrapped && past.length) past[past.length - 1] += text
        else past.push(text)
      }
      past = past.map(line => line.trimEnd())
    }
    return {
      sessionId: id, generation: s.generation, seq: s.parsed, exited: s.exited,
      lines, cursor: { x: buffer.cursorX, y: buffer.cursorY }, cols: s.terminal.cols, rows: s.terminal.rows,
      bracketedPaste: s.terminal.modes.bracketedPasteMode, altScreen: buffer.type === 'alternate',
      lastOutputAt: s.lastOutputAt, lastHumanInputAt: s.lastHumanInputAt, textBeforeCursor: textBeforeCursor(s.terminal),
      humanInputRevision: s.humanInputRevision, promptRevision: s.promptRevision, promptSeq: s.promptSeq,
      hash: s.settle.hash, hashChangedAt: s.settle.hashChangedAt, hashChanges: s.settle.hashChanges, reported: s.reported, reportedInvocation: s.reportedInvocation,
      ...(styled ? { styled: rows.map(row => ({ row, runs: styledRuns(s.terminal, row) })) } : {}),
      ...(past ? { history: past } : {})
    }
  }
  // Each prompt the shell marks (OSC 633;A), as it is parsed; a listener that throws does not affect the others.
  onShellPrompt(listener: (event: ShellPrompt) => void): () => void {
    this.promptListeners.add(listener)
    return () => { this.promptListeners.delete(listener) }
  }
  // Human keystrokes from the renderer; they hand control of the session to the human.
  // A focus report (the human focusing the card, with focus reporting on) is not typing: it does not cancel a prefill
  // nor count in humanInputRevision.
  input(id: string, data: string) {
    // Keystrokes and focus reports to a terminal that already ended are dropped, not an error: closing a card makes
    // xterm emit a focus-out at that very moment (D66, aceite 2026-10-29).
    const s = this.get(id); if (s.exited) return
    s.lastHumanInputAt = performance.now()
    if (!terminalReport(data)) { s.lastTypedAt = s.lastHumanInputAt; s.humanInputRevision++ }
    if (data.includes('\r')) s.atPrompt = false
    s.pty.write(data)
  }
  // What `stcore ask --raw` checks synchronously right before its write (plano-migracao R.4): a prefill (startup or
  // shell delivery) in course or its held resize, and the last human typing (performance.now clock).
  rawGuard(id: string): { exited: boolean; generation: number; prefilling: boolean; lastTypedAt: number | null } | undefined {
    const s = this.sessions.get(id)
    return s && { exited: s.exited, generation: s.generation, prefilling: s.prefilling || !!s.resizeHold, lastTypedAt: s.lastTypedAt }
  }
  // Supervisor-originated writes (delivery); never counted as human input.
  write(id: string, data: string) { const s = this.get(id); if (s.exited) throw new Error('Terminal encerrado'); if (data.includes('\r')) s.atPrompt = false; s.pty.write(data) }
  // Pre-types a fixed command at the shell's idle prompt, without Enter (L4.4): only on a pwsh card whose shell marked
  // a prompt with no Enter since (a program run from it draws no mark), once its last line is a bare `PS <path>> `
  // with the cursor right after it and no output for `quiet` ms. Gives up when the human types after the request, on
  // exit or after `timeout`; it never writes over a line the user is editing. The ticket records what it wrote over.
  // signal (auto-resume's cancel or deadline): checked right before the write, with no await between them.
  // holdResize (a prefill that submit follows): from the write until submit's final answer (at most RESIZE_HOLD ms),
  // a resize of the PTY waits. A wrapped prompt (a long cwd) redrawn at another width comes back garbled on screen
  // (gaps, overwritten cells), so the line would never match again and the Enter would never be written.
  async prefill(id: string, text: string, { timeout = 10000, quiet = 300, signal, holdResize = false }: { timeout?: number; quiet?: number; signal?: AbortSignal; holdResize?: boolean } = {}): Promise<PrefillResult> {
    const s = this.get(id)
    if (!/^[^\p{Cc}\p{Cf}]{1,512}$/u.test(text)) throw new Error('Texto pré-digitado recusado')
    if (s.program !== 'pwsh') return { ok: false, reason: 'rejected' }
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
    s.pending = s.pending.then(() => {
      if (s.exited) return
      for (const size of resizeSteps({ cols: s.terminal.cols, rows: s.terminal.rows }, { cols, rows })) { s.pty.resize(size.cols, size.rows); s.terminal.resize(size.cols, size.rows) }
    })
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
// D62: the text from the start of the cursor's line to the cursor, rows the terminal wrapped joined, in either buffer
// (a TUI draws in the alternate one): the delivery's Enter confirmation reads whether its text still sits there.
function textBeforeCursor(terminal: HeadlessTerminal) {
  const buffer = terminal.buffer.active
  let row = buffer.baseY + buffer.cursorY
  let line = buffer.getLine(row)?.translateToString(false, 0, buffer.cursorX) ?? ''
  while (row > 0 && buffer.getLine(row)?.isWrapped) line = (buffer.getLine(--row)?.translateToString(false) ?? '') + line
  return line
}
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
// The visible rows as text, right-trimmed.
function viewport(terminal: HeadlessTerminal): string[] {
  const buffer = terminal.buffer.active
  return Array.from({ length: terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
}
const color = (isDefault: boolean, isRGB: boolean, value: number) => isDefault ? -1 : isRGB ? 0x1000000 + value : value
function styledRuns(terminal: HeadlessTerminal, row: number): StyledRun[] {
  const buffer = terminal.buffer.active, line = buffer.getLine(buffer.baseY + row), cell = buffer.getNullCell(), runs: StyledRun[] = []
  for (let x = 0; line && x < line.length; x++) {
    // The second cell of a wide character has width 0 and no text of its own.
    if (!line.getCell(x, cell) || !cell.getWidth()) continue
    const style = { fg: color(cell.isFgDefault(), cell.isFgRGB(), cell.getFgColor()), bg: color(cell.isBgDefault(), cell.isBgRGB(), cell.getBgColor()), dim: !!cell.isDim(), italic: !!cell.isItalic(), inverse: !!cell.isInverse() }
    const text = cell.getChars() || ' ', last = runs[runs.length - 1]
    if (last && last.fg === style.fg && last.bg === style.bg && last.dim === style.dim && last.italic === style.italic && last.inverse === style.inverse) last.text += text
    else runs.push({ text, ...style })
  }
  return runs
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
