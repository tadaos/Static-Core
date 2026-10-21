// Per-invocation hook configuration (M0 T6): Claude via --settings (merges with user/project hooks, no trust prompt);
// Codex via -c hooks.<Event> (requires trust by hash once per exact command: changing the command means a new trust).
// Never a bypass flag, never a global hooks file.
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'] as const
export type HookEvent = typeof HOOK_EVENTS[number]
export const HOOK_TIMEOUT_SECONDS = 3

// `command` is the absolute dispatcher command line ending in "hook"; the event name is appended per hook.
function commandFor(command: string, event: HookEvent) {
  if (!command || command.length > 2048 || /[\r\n\0]/.test(command)) throw new Error('Comando de hook inválido')
  return `${command} ${event}`
}
// Content of the JSON file passed with `claude --settings <file>`.
export function claudeHookSettings(command: string) {
  return { hooks: Object.fromEntries(HOOK_EVENTS.map(event => [event, [{ hooks: [{ type: 'command', command: commandFor(command, event), timeout: HOOK_TIMEOUT_SECONDS }] }]])) }
}
// Arguments for codex; JSON string escaping is valid TOML basic-string escaping.
export function codexHookArgs(command: string): string[] {
  return HOOK_EVENTS.flatMap(event => ['-c', `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(commandFor(command, event))},timeout=${HOOK_TIMEOUT_SECONDS}}]}]`])
}
