// Per-invocation hook configuration (M0 T6): Claude via --settings (merges with user/project hooks, no trust prompt);
// Codex via -c hooks.<Event> (requires trust by hash once per exact command: changing the command means a new trust).
// Never a bypass flag, never a global hooks file.
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'] as const
export type HookEvent = typeof HOOK_EVENTS[number]
export const HOOK_TIMEOUT_SECONDS = 3

// Claude uses Git Bash. Codex's selected shell may be PowerShell OR COMSPEC.
// Encode only public paths; both outer shells invoke an explicit PowerShell,
// and its literal paths cannot expand $, backticks or shell metacharacters.
export function dispatcherCommand(node: string, cli: string, _shell?: 'bash' | 'powershell') {
  if ([node, cli].some(path => /["'‘’‚‛\r\n\0]/.test(path))) throw new Error('Caminho do dispatcher inválido')
  // Codex can use either the selected PowerShell or the COMSPEC fallback. A bare
  // `& 'node' ...` works only in the former. The encoded script is public (paths
  // only), and gives both outer shells a command with no embedded quoting.
  const quote = (path: string) => '"' + path.replace(/[$`\\]/g, '\\$&') + '"'
  return process.platform === 'win32' ? windowsCommand(`& '${node}' '${cli}' hook`) : `${quote(node)} ${quote(cli)} hook`
}
const windowsPrefix = 'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '
function windowsCommand(script: string) { return windowsPrefix + Buffer.from(script, 'utf16le').toString('base64') }
function append(command: string, suffix: string) {
  return command.startsWith(windowsPrefix) ? windowsCommand(Buffer.from(command.slice(windowsPrefix.length), 'base64').toString('utf16le') + suffix) : command + suffix
}
// `command` is the absolute dispatcher command line ending in "hook"; the event name is appended per hook.
function commandFor(command: string, event: HookEvent) {
  if (!command || command.length > 16384 || /[\r\n\0]/.test(command)) throw new Error('Comando de hook inválido')
  return append(command, ` ${event}`)
}
// stcore subcommands the agent may run without a permission prompt in a session launched by the app.
// Approved by the user (2026-10-21, broad scope). `hook` is internal and stays out. Compound commands are split by
// Claude Code and every part must match a rule, so this never covers anything but stcore itself. What the agent
// can actually do with these commands is decided by the supervisor from the canvas edges, not by this list.
export const STCORE_ALLOWED_SUBCOMMANDS = ['list', 'send', 'ask', 'reply', 'status', 'cancel', 'note', 'role'] as const
// `Bash(stcore list *)` also matches the bare `stcore list`; PowerShell rules share the Bash shape.
export function stcorePermissionRules(): string[] {
  return ['Bash', 'PowerShell'].flatMap(tool => STCORE_ALLOWED_SUBCOMMANDS.map(sub => `${tool}(stcore ${sub} *)`))
}
// Content of the JSON file passed with `claude --settings <file>`. Lists merge with the user's and the project's own.
export function claudeHookSettings(command: string) {
  return {
    hooks: Object.fromEntries(HOOK_EVENTS.map(event => [event, [{ hooks: [{ type: 'command', command: commandFor(command, event), timeout: HOOK_TIMEOUT_SECONDS }] }]])),
    permissions: { allow: stcorePermissionRules() },
    // 2.1.306 draws a grayed-out prompt suggestion in the input box after a turn; the readiness detector reads text,
    // not attributes, and would take it for typed input (M1 acceptance: input-not-empty while idle).
    promptSuggestionEnabled: false
  }
}
// Arguments for codex; JSON string escaping is valid TOML basic-string escaping.
export function codexHookArgs(command: string): string[] {
  return HOOK_EVENTS.flatMap(event => ['-c', `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(commandFor(command, event))},timeout=${HOOK_TIMEOUT_SECONDS}}]}]`])
}
