// Per-invocation hook configuration (M0 T6): Claude via --settings (merges with user/project hooks, no trust prompt);
// Codex via -c hooks.<Event> (requires trust by hash once per exact command: changing the command means a new trust).
// Never a bypass flag, never a global hooks file.
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'] as const
export type HookEvent = typeof HOOK_EVENTS[number]
export const HOOK_TIMEOUT_SECONDS = 3

// Dispatcher command line ("... hook"; the event is appended). Each agent runs it through a different shell on
// Windows: Claude Code through Git Bash, Codex through PowerShell, where a quoted path at the start is a parse error
// unless it follows the call operator (M1 acceptance: Codex 0.163 reported "Hook failed"). PowerShell gets
// single-quoted literals, so $ and backticks in a path are never expanded.
export function dispatcherCommand(node: string, cli: string, shell: 'bash' | 'powershell') {
  if ([node, cli].some(path => /["'\r\n\0]/.test(path))) throw new Error('Caminho do dispatcher inválido')
  return shell === 'powershell' ? `& '${node}' '${cli}' hook` : `"${node}" "${cli}" hook`
}
// `command` is the absolute dispatcher command line ending in "hook"; the event name is appended per hook.
function commandFor(command: string, event: HookEvent) {
  if (!command || command.length > 2048 || /[\r\n\0]/.test(command)) throw new Error('Comando de hook inválido')
  return `${command} ${event}`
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
