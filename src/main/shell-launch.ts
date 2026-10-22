import { existsSync } from 'node:fs'

// The Terminal card's pwsh runs this after the user's profile (-NoExit -Command), so it wraps whatever prompt and
// aliases the profile set.
// Prompt mark (L4.4): every prompt the shell itself draws starts with OSC 633;A (the shell-integration mark ConPTY passes
// through), which the supervisor's headless terminal records. A program run from the shell that prints a lookalike
// `PS C:\> ` draws no mark, so a prefill does not land in it. Not a security boundary: a program can emit the mark
// itself, and then gets only the fixed text (`claude `, `codex `, the remembered command), never an Enter.
export const PROMPT_MARK = '$global:__stcorePrompt = $function:prompt; function global:prompt { "$([char]27)]633;A$([char]7)" + (& $global:__stcorePrompt) }'
// `claude` and `codex` typed in the card are session functions that hand the invocation to `stcore agent <provider>`,
// which reserves it with the supervisor and starts the real binary. Functions, not .cmd wrappers on PATH: cmd.exe would
// re-parse the typed arguments (& % ^ quotes), while a function passes @args as PowerShell split them; an inline
// -Command needs no execution policy. An alias outranks a function, so one the profile defined is removed first, with a
// line saying so (a Constant alias cannot be removed: the line says the agent bypasses the canvas); `claude.exe` typed
// in full stays the deliberate bypass.
// Known limit: PowerShell consumes the first bare `--` of a function call; the user types '--' quoted.
export const AGENT_FUNCTIONS = (['claude', 'codex'] as const).map(provider =>
  `if (Test-Path Alias:${provider}) { Remove-Item Alias:${provider} -Force -ErrorAction SilentlyContinue; ` +
  `if (Test-Path Alias:${provider}) { Write-Host 'staticCore: alias ${provider} do perfil é constante; ${provider} roda sem integração ao canvas neste terminal.' } ` +
  `else { Write-Host 'staticCore: alias ${provider} do perfil desativado neste terminal; ${provider} passa pelo canvas.' } }; ` +
  `function global:${provider} { & $env:STCORE_NODE $env:STCORE_AGENT agent ${provider} @args }`).join('; ')
export const AGENTS_UNAVAILABLE = "Write-Host 'staticCore: Node ou o CLI stcore não encontrados; claude e codex rodam sem integração ao canvas neste terminal.'"
// For shells driven by tests (test-shell.ts, and the app under the smoke): PSReadLine neither saves to the user's real
// history (ConsoleHost_history.txt; -NoProfile does not turn that off) nor shows predictions from it after the cursor.
export const SHELL_ISOLATION = 'Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None'

// Without the external Node or the CLI the functions would only fail, so the agents run unmanaged, as when the user
// bypasses them, and a line says so; the prompt mark stays, for the prefill. isolated: the app runs under the smoke
// (STCORE_SHELL_ISOLATION=1); the user's profile still loads, and in normal use the shell keeps its history.
export function shellLaunch(node: string | undefined, cli: string, options: { isolated?: boolean } = {}): { args: string[]; env: Record<string, string> } {
  const prefix = options.isolated ? `${SHELL_ISOLATION}; ` : ''
  if (!node || !existsSync(node) || !existsSync(cli)) return { args: ['-NoExit', '-Command', `${prefix}${PROMPT_MARK}; ${AGENTS_UNAVAILABLE}`], env: {} }
  return { args: ['-NoExit', '-Command', `${prefix}${PROMPT_MARK}; ${AGENT_FUNCTIONS}`], env: { STCORE_NODE: node, STCORE_AGENT: cli } }
}
