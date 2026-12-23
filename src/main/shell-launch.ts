// The Terminal card's pwsh runs this after the user's profile (-NoExit -Command), so it wraps whatever prompt the
// profile set. Prompt mark: every prompt the shell itself draws starts with OSC 633;A (the shell-integration mark ConPTY
// passes through), which the headless terminal records. A program run from the shell that prints a lookalike `PS C:\> `
// draws no mark, so a prefill (the startup command, a command an agent card sends) does not land in it. Not a security
// boundary: a program can emit the mark itself.
export const PROMPT_MARK = '$global:__stcorePrompt = $function:prompt; function global:prompt { "$([char]27)]633;A$([char]7)" + (& $global:__stcorePrompt) }'
// For shells driven by tests (test-shell.ts, and the app under the smoke): PSReadLine neither saves to the user's real
// history (ConsoleHost_history.txt; -NoProfile does not turn that off) nor shows predictions from it after the cursor.
export const SHELL_ISOLATION = 'Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None'

// isolated: the app runs under the smoke (STCORE_SHELL_ISOLATION=1); the user's profile still loads, and in normal use
// the shell keeps its history.
export const shellArgs = (options: { isolated?: boolean } = {}) => ['-NoExit', '-Command', `${options.isolated ? `${SHELL_ISOLATION}; ` : ''}${PROMPT_MARK}`]
