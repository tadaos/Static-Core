// Prepares a Claude Code launch for a staticCore session (M0 T5/T6): the provider id is fixed with --session-id,
// hooks come from a per-session --settings file (merged with user/project hooks; no trust prompt), and the optional
// role from --append-system-prompt-file (L2.2; the stcore primer became a skill, D16). The cwd is never changed and no global or repository settings are written; no
// permission is granted. Files live only under runtimeDir/claude/<sessionId>.
// Not yet verified inside the app: the merge of --settings hooks and the combination with --session-id (M0 used the harness).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { claudeHookSettings } from '../hooks/settings'
import { agentEnvironment, resolveCommand } from './terminals'

// hooks: the claude preset's flag (D61: off by default; delivery needs no hook, a Stop event only speeds it up). Off, or
// without a dispatcher command, no --settings is passed and no hook arrives.
// resume: an earlier provider id ("Continuar conversa"); Claude reopens that conversation with --resume instead of a new
// --session-id, and the SessionStart hook still has to confirm the same id before delivery turns on.
// unbound: the user chose the conversation in their own command (--continue, a picker, --fork-session; L4.4), so no id
// is fixed here and the first SessionStart binds it.
export type ClaudeLaunchInput = { sessionId: string; cwd: string; roleText?: string; dispatcherCommand: string | null; hooks?: boolean; runtimeDir: string; resume?: string; unbound?: boolean; workRoot?: string }
// env: the version and hash measured here bind the session's delivery rules, so the auto-updater must not swap the
// binary under it (L4.1); the user updates Claude outside the app.
export type ClaudeLaunch = { args: string[]; env: Record<string, string>; version: string | null; providerId?: string; directory: string }
const MAX_ROLE_BYTES = 65536
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Runs the resolved binary directly (no shell) with a short deadline and bounded output.
// Any failure yields null, which keeps automatic delivery off for the session.
export function detectClaudeVersion(command: { file: string; args: string[] }, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string | null> {
  // The .cmd fallback goes through pwsh/cmd.exe; never run it to probe a version.
  if (basename(command.file).toLowerCase() === 'pwsh.exe') return Promise.resolve(null)
  return new Promise(done => {
    try {
      execFile(command.file, [...command.args, '--version'], { timeout: options.timeoutMs ?? 5000, maxBuffer: 4096, windowsHide: true, shell: false, env: options.env ?? agentEnvironment(process.env) }, (error, stdout) => {
        done(error ? null : /^(\d+\.\d+\.\d+) \(Claude Code\)\s*$/.exec(String(stdout))?.[1] ?? null)
      })
    } catch { done(null) }
  })
}

function sessionDirectory(runtimeDir: string, sessionId: string) {
  if (!isAbsolute(runtimeDir)) throw new Error('runtimeDir precisa ser absoluto')
  if (!UUID.test(sessionId)) throw new Error('sessionId inválido')
  const directory = resolve(runtimeDir, 'claude', sessionId)
  const inside = relative(resolve(runtimeDir), directory)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error('Diretório fora do runtimeDir')
  return directory
}

// write is replaceable only so the tests can fail a write after the session directory exists.
export async function prepareClaudeLaunch(input: ClaudeLaunchInput, detectVersion: () => Promise<string | null> = () => detectClaudeVersion(resolveCommand('claude')), write: typeof writeFileSync = writeFileSync): Promise<ClaudeLaunch> {
  const directory = sessionDirectory(input.runtimeDir, input.sessionId)
  if (!isAbsolute(input.cwd)) throw new Error('cwd precisa ser absoluto')
  if (input.roleText !== undefined && (!input.roleText.trim() || Buffer.byteLength(input.roleText) > MAX_ROLE_BYTES)) throw new Error('Role vazia ou grande demais')
  if (input.resume !== undefined && !UUID.test(input.resume)) throw new Error('Conversa para continuar inválida')
  if (input.resume !== undefined && input.unbound) throw new Error('Conversa para continuar e escolha do usuário ao mesmo tempo')
  const settings = input.dispatcherCommand === null || !input.hooks ? null : JSON.stringify(claudeHookSettings(input.dispatcherCommand), null, 2)
  const version = await detectVersion().catch(() => null)
  // A session directory is never reused: a repeated id fails instead of overwriting another session's files.
  mkdirSync(join(directory, '..'), { recursive: true })
  mkdirSync(directory)
  // From here the directory is ours: any failure removes it, and the caller gets nothing to release.
  try {
    const providerId = input.unbound ? undefined : input.resume ?? randomUUID()
    const args = providerId === undefined ? [] : input.resume ? ['--resume', providerId] : ['--session-id', providerId]
    if (settings !== null) {
      const settingsFile = join(directory, 'settings.json')
      write(settingsFile, settings, { flag: 'wx' })
      args.push('--settings', settingsFile)
    }
    // Only the role: how stcore works is in the stcore skill (D16, primer.ts), not in the system prompt.
    if (input.roleText) {
      const instructionsFile = join(directory, 'instructions.md')
      write(instructionsFile, input.roleText, { flag: 'wx' })
      args.push('--append-system-prompt-file', instructionsFile)
    }
    if (input.workRoot) args.push('--add-dir=' + input.workRoot)
    return { args, env: { DISABLE_AUTOUPDATER: '1' }, version, providerId, directory }
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error }
}

// Removes a session's launch files once its process has exited.
export function releaseClaudeLaunch(runtimeDir: string, sessionId: string) {
  rmSync(sessionDirectory(runtimeDir, sessionId), { recursive: true, force: true })
}
