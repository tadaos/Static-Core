// Main's side of `invocation.reserve` (L4.4 F1, contract in progress/m2/terminal-primeiro.md): turns the command the
// user typed in a Terminal card (`claude …`, `codex …`) into the final launch of the real binary, with staticCore's
// hooks, primer, role and expected conversation. This is the only place that merges the user's argv, refuses flags
// that would replace staticCore's (invocation_conflict) and picks the executable, outside any wrapper.
import type { InvocationInput, InvocationLaunch } from '../../packages/protocol/invocations'
import type { RoleInfo } from '../../packages/protocol'
import type { PrepareInvocation, PreparedInvocation } from './invocations'
import { prepareClaudeLaunch, releaseClaudeLaunch } from './claude-launch'
import { prepareCodexLaunch } from './codex-launch'
import { rememberIdentity } from './identity'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const conflict = (reason: string) => new Error(`invocation_conflict: ${reason}`)
// `--flag value` or `--flag=value`.
const named = (token: string, ...flags: string[]) => flags.some(flag => token === flag || token.startsWith(flag + '='))

// args: the user's argv to append after staticCore's; resume: the conversation it continues, expected at SessionStart;
// unbound: the user picks the conversation (--continue, a picker, a fork), so the first SessionStart binds it.
export type ClaudePlan = { args: string[]; resume?: string; unbound: boolean }
export function planClaude(argv: string[]): ClaudePlan {
  for (const token of argv) if (named(token, '--settings', '--append-system-prompt-file', '--session-id')) throw conflict(`${token.split('=')[0]} digitado substituiria o do staticCore`)
  // Two conversations to resume leave the expected one ambiguous.
  if (argv.filter(token => named(token, '--resume') || token === '-r').length > 1) throw conflict('mais de um --resume digitado')
  if (argv.some(token => token === '--fork-session' || token === '--continue' || token === '-c')) return { args: argv, unbound: true }
  const at = argv.findIndex(token => named(token, '--resume') || token === '-r')
  if (at < 0) return { args: argv, unbound: false }
  const inline = argv[at].startsWith('--resume=') ? argv[at].slice('--resume='.length) : undefined
  const id = inline ?? argv[at + 1]
  // Without an id (or with a search term) Claude opens its picker.
  if (!id || !UUID.test(id)) return { args: argv, unbound: true }
  return { args: argv.filter((_, index) => index !== at && (inline !== undefined || index !== at + 1)), resume: id, unbound: false }
}

// Codex options that take a value (0.163.0), so a value is never read as the initial prompt; --image takes several.
const CODEX_VALUE = new Set(['-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env', '-m', '--model', '--local-provider', '-p', '--profile', '-s', '--sandbox', '-C', '--cd', '--add-dir', '-a', '--ask-for-approval'])
// Subcommands (0.163.0): only resume and fork open an interactive session in the card.
const CODEX_SUBCOMMANDS = new Set(['agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'resume', 'queue', 'archive', 'delete', 'migrate-rollouts', 'unarchive', 'fork', 'cloud', 'exec-server', 'features', 'help'])
const CODEX_INTERACTIVE = new Set(['resume', 'fork'])
export type CodexPlan = ClaudePlan
export function planCodex(argv: string[]): CodexPlan {
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    // -c KEY=V, --config KEY=V, --config=KEY=V, -cKEY=V and -c=KEY=V (clap takes all of them).
    const value = token === '-c' || token === '--config' ? argv[index + 1] : token.startsWith('--config=') ? token.slice('--config='.length) : token.startsWith('-c') && token.length > 2 && !token.startsWith('--') ? token.slice(2).replace(/^=/, '') : undefined
    const key = value?.split('=')[0].trim()
    if (key && (key === 'hooks' || key.startsWith('hooks.') || key === 'developer_instructions')) throw conflict(`-c ${key} digitado substituiria o do staticCore`)
  }
  // Global options may come before the subcommand (`codex -m o3 exec x`); after `--` it is the prompt.
  const { index: at, prompt } = firstPositional(argv)
  const command = at >= 0 && !prompt ? argv[at] : undefined
  if (command !== undefined && CODEX_SUBCOMMANDS.has(command) && !CODEX_INTERACTIVE.has(command)) throw conflict(`codex ${command} não abre uma sessão no card`)
  if (command === 'resume' && argv[at + 1] !== undefined && UUID.test(argv[at + 1])) return { args: argv.filter((_, index) => index !== at && index !== at + 1), resume: argv[at + 1], unbound: false }
  if (command !== undefined && CODEX_INTERACTIVE.has(command)) return { args: argv, unbound: true }
  return { args: argv, unbound: false }
}
// The first positional token (a subcommand or the prompt), skipping options and their values; -1 if none.
function firstPositional(argv: string[]): { index: number; prompt: boolean } {
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token === '--') return { index: index + 1 < argv.length ? index + 1 : -1, prompt: true }
    if (!token.startsWith('-') || token === '-') return { index, prompt: false }
    // --opt=value, -o=value and -ovalue carry their value.
    if (token.includes('=') || (!token.startsWith('--') && token.length > 2)) continue
    if (token === '-i' || token === '--image') { while (argv[index + 1] !== undefined && !argv[index + 1].startsWith('-')) index++; continue }
    if (CODEX_VALUE.has(token)) index++
  }
  return { index: -1, prompt: false }
}

// The command a card remembers for "Reabrir" (data.agentCommand, L4.4), written to the layout on disk: the user's
// options only. These are persistence allowlists, apart from the parser's lists above: a value is remembered only for
// an option listed here, in any form (`--x v`, `--x=v`, `-xv`); an option outside them keeps its name and never a value
// in any form, and the line is pre-typed without Enter, for review. Never remembered: prompts (positional text,
// anything after `--`), free text, JSON or file payloads (system prompts, MCP config, settings, agents), the options
// that pick a conversation, and Codex -c keys outside a list of settings that carry no secret.
type Remember = { value: Set<string>; variadic: Set<string>; forget: Set<string>; forgetFlag: Set<string> }
const REMEMBER: Record<AgentCommand['provider'], Remember> = {
  claude: {
    value: new Set(['--model', '--advisor', '--fallback-model', '--permission-mode', '--agent', '--effort', '--max-turns']),
    variadic: new Set(['--add-dir', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--betas', '--tools']),
    // With a value (separate or inline) that goes with them.
    forget: new Set(['--resume', '-r', '--session-id', '--system-prompt', '--append-system-prompt', '--system-prompt-file', '--append-system-prompt-file', '--mcp-config', '--settings', '--agents', '--plugin-dir', '--debug-file']),
    forgetFlag: new Set(['--continue', '-c', '--fork-session'])
  },
  codex: {
    value: new Set(['-m', '--model', '-p', '--profile', '-s', '--sandbox', '-a', '--ask-for-approval', '-C', '--cd', '--add-dir', '--enable', '--disable', '--local-provider']),
    variadic: new Set(['-i', '--image']),
    forget: new Set(['--remote', '--remote-auth-token-env']),
    forgetFlag: new Set(['--last', '--all'])
  }
}
// Codex -c/--config keys remembered, with their value; any other key (providers, headers, MCP servers, env) is dropped.
const CODEX_CONFIG_KEYS = new Set(['model', 'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity', 'model_provider', 'sandbox_mode', 'approval_policy', 'profile'])
export type AgentCommand = { provider: 'claude' | 'codex'; argv: string[] }
export function rememberedArgv(provider: 'claude' | 'codex', argv: string[]): string[] {
  const { value, variadic, forget, forgetFlag } = REMEMBER[provider]
  const kept: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index], next = argv[index + 1]
    if (token === '--') break
    if (!token.startsWith('-') || token === '-') continue
    // Codex -c KEY=V in every form clap takes, normalized to `-c KEY=V` when the key is listed.
    if (provider === 'codex' && (token === '-c' || token === '--config' || token.startsWith('--config=') || (token.startsWith('-c') && !token.startsWith('--')))) {
      const separate = token === '-c' || token === '--config'
      if (separate && next?.startsWith('-')) continue
      const setting = separate ? next : token.startsWith('--config=') ? token.slice('--config='.length) : token.slice(2).replace(/^=/, '')
      if (separate) index++
      if (setting?.includes('=') && CODEX_CONFIG_KEYS.has(setting.split('=')[0].trim())) kept.push('-c', setting)
      continue
    }
    const inline = token.startsWith('--') && token.includes('='), name = inline ? token.slice(0, token.indexOf('=')) : token
    if (forgetFlag.has(name)) continue
    if (forget.has(name)) { if (!inline && next !== undefined && !next.startsWith('-')) index++; continue }
    // A token starting with '-' is never taken as a value: it goes through its own filter, and this option keeps none.
    if (value.has(name)) { kept.push(token); if (!inline && next !== undefined && !next.startsWith('-')) kept.push(argv[++index]); continue }
    if (variadic.has(name)) { kept.push(token); if (!inline) while (argv[index + 1] !== undefined && !argv[index + 1].startsWith('-')) kept.push(argv[++index]); continue }
    // A short option with something attached (-mo3, or flags run together): kept only as a listed option's value.
    if (!token.startsWith('--') && token.length > 2) { if (value.has(token.slice(0, 2))) kept.push(token); continue }
    // Unknown: its name only.
    kept.push(name)
  }
  return kept
}
// The line pre-typed in the card (never run): `claude <argv> --resume <id> ` or `codex <argv> resume <id> `, each
// argument quoted for PowerShell when it is not plain (a bare `--` would be taken by the function call). Without a
// line that fits the prefill (512 characters, no control characters), only the provider.
export function agentCommandLine(command: AgentCommand, resume?: string): string {
  // PowerShell also closes a single-quoted string on the typographic single quotes; each is doubled like '.
  const quote = (arg: string) => /^[A-Za-z0-9_.:\/\\=+-]+$/.test(arg) && arg !== '--' ? arg : `'${arg.replace(/['‘’‚‛]/g, mark => mark + mark)}'`
  const resumeArgs = resume === undefined ? [] : command.provider === 'claude' ? ['--resume', resume] : ['resume', resume]
  const line = [command.provider, ...command.argv, ...resumeArgs].map(quote).join(' ') + ' '
  if (line.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(line)) return line
  return [command.provider, ...resumeArgs].join(' ') + ' '
}

export type Role = RoleInfo & { instructions: string }
export type PreparerDeps = {
  runtimeDir: string
  hookCommand(shell: 'bash' | 'powershell'): string | null
  // The codex preset's hooks flag (5.10: off by default, no hooks by argv).
  codexHooks?(): boolean
  // The claude preset's hooks flag (D61: off by default; --settings only when on).
  claudeHooks?(): boolean
  // Installs (or keeps) the stcore skill the provider reads (D16, primer.ts); never throws.
  skill(provider: 'claude' | 'codex'): unknown
  // The role for this invocation (the project's default for the provider), or undefined.
  role(workspaceId: string, provider: 'claude' | 'codex'): Role | undefined
  // The real executable with the final argv; throws when only a .cmd wrapper exists (cmd.exe would re-parse the argv).
  resolve(provider: 'claude' | 'codex', args: string[]): { file: string; args: string[] }
  claudeVersion(): Promise<string | null>
  codexVersion(): Promise<string | null>
  workRoot?(workspaceId: string): Promise<string>
  // The card's command for "Reabrir", once the invocation is prepared (a refused one is not remembered).
  remember?(shellId: string, command: AgentCommand): void
}
export function invocationPreparer(deps: PreparerDeps): PrepareInvocation {
  return async ({ shell, invocation, input }) => {
    if (input.provider !== invocation.provider) throw new Error('Provedor da invocação divergente')
    const role = deps.role(shell.workspaceId, input.provider)
    const frozen = role ? { name: role.name, hash: role.hash, source: role.source, path: role.path } : undefined
    deps.skill(input.provider)
    const workRoot = await deps.workRoot?.(shell.workspaceId)
    const prepared = await (input.provider === 'claude' ? claude(deps, invocation.id, input, role, frozen, workRoot) : codex(deps, input, role, frozen, workRoot))
    rememberIdentity(invocation, input.provider)
    try { deps.remember?.(shell.id, { provider: input.provider, argv: rememberedArgv(input.provider, input.argv) }) } catch {}
    return prepared
  }
}
async function claude(deps: PreparerDeps, invocationId: string, input: InvocationInput, role: Role | undefined, frozen: PreparedInvocation['role'], workRoot?: string): Promise<PreparedInvocation> {
  const plan = planClaude(input.argv)
  const prepared = await prepareClaudeLaunch({ sessionId: invocationId, cwd: input.cwd, roleText: role?.instructions, dispatcherCommand: deps.hookCommand('bash'), hooks: deps.claudeHooks?.() ?? false, runtimeDir: deps.runtimeDir, resume: plan.resume, unbound: plan.unbound }, deps.claudeVersion)
  let released = false
  const release = () => { if (released) return; released = true; releaseClaudeLaunch(deps.runtimeDir, invocationId) }
  try {
    const args = [...prepared.args, ...plan.args]
    if (workRoot) {
      // Keep Claude's variadic option away from positional prompt text.
      const delimiter = args.indexOf('--')
      args.splice(delimiter < 0 ? args.length : delimiter, 0, '--add-dir=' + workRoot)
    }
    const command = deps.resolve('claude', args)
    const preparedFiles = prepared.args.flatMap((arg, index) => ['--settings', '--append-system-prompt-file'].includes(prepared.args[index - 1]) ? [arg] : [])
    const launch: InvocationLaunch = { file: command.file, args: command.args, env: { DISABLE_AUTOUPDATER: '1' }, preparedFiles, version: prepared.version, sha256: null }
    return { launch, ...(prepared.providerId ? { providerId: prepared.providerId } : {}), role: frozen, workRoot, release }
  } catch (error) { release(); throw error }
}
async function codex(deps: PreparerDeps, input: InvocationInput, role: Role | undefined, frozen: PreparedInvocation['role'], workRoot?: string): Promise<PreparedInvocation> {
  const plan = planCodex(input.argv)
  // Only the role (the stcore skill replaces the primer, D16); delivery needs neither a bootstrap nor a human turn.
  const prepared = prepareCodexLaunch({ roleText: role?.instructions, dispatcherCommand: deps.hookCommand('powershell'), hooks: deps.codexHooks?.() ?? false, resume: plan.resume, workRoot: plan.unbound ? undefined : workRoot })
  // Codex 0.166 runs its tools in a shared app-server daemon that outlives the card and keeps the environment of whoever
  // started it, so the shell would lack STCORE_* (user test 2026-11-05). --no-daemon keeps the card's own environment.
  const noDaemon = plan.args.includes('--no-daemon') ? [] : ['--no-daemon']
  const argv = [...plan.args]
  if (plan.unbound && workRoot) argv.splice(firstPositional(argv).index + 1, 0, '--add-dir', workRoot)
  const command = deps.resolve('codex', [...noDaemon, ...prepared.args, ...argv])
  const version = await deps.codexVersion()
  const launch: InvocationLaunch = { file: command.file, args: command.args, env: {}, preparedFiles: [], version, sha256: null }
  const flags = input.argv.slice(0, input.argv.includes('--') ? input.argv.indexOf('--') : undefined)
  const readOnly = flags.some((arg, i) => (arg === '-s' || arg === '--sandbox') && flags[i + 1] === 'read-only' ||
    /^(?:--sandbox=|-s=?)read-only$/.test(arg) || /sandbox_mode\s*=\s*["']?read-only/.test(arg))
  return { launch, ...(plan.resume ? { providerId: plan.resume } : {}), role: frozen, workRoot: readOnly ? undefined : workRoot, release: () => {} }
}
