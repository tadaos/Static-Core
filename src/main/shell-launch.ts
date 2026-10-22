import { existsSync } from 'node:fs'

// The card is a pwsh; `claude` and `codex` typed in it are session functions that hand the invocation to
// `stcore agent <provider>` (L4.4), which reserves it with the supervisor and starts the real binary. Functions, not
// .cmd wrappers on PATH: cmd.exe would re-parse the typed arguments (& % ^ quotes), while a function passes @args as
// PowerShell split them; an inline -Command needs no execution policy; and a function wins over aliases and PATH, so
// `claude.exe` typed in full stays the deliberate bypass. The user's profile still loads, before the definitions.
// Known limit: PowerShell consumes the first bare `--` of a function call; the user types '--' quoted.
export const AGENT_FUNCTIONS = (['claude', 'codex'] as const).map(provider => `function ${provider} { & $env:STCORE_NODE $env:STCORE_AGENT agent ${provider} @args }`).join('; ')

// Without the external Node or the CLI the functions would only fail, so the shell starts plain and the agents run
// unmanaged, as when the user bypasses them.
export function shellLaunch(node: string | undefined, cli: string): { args: string[]; env: Record<string, string> } {
  if (!node || !existsSync(node) || !existsSync(cli)) return { args: [], env: {} }
  return { args: ['-NoExit', '-Command', AGENT_FUNCTIONS], env: { STCORE_NODE: node, STCORE_AGENT: cli } }
}
