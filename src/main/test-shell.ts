import { PROMPT_MARK } from './shell-launch'

// Arguments for an interactive pwsh launched by tests: no profile, and PSReadLine neither saves to the user's real
// history (ConsoleHost_history.txt; -NoProfile does not turn that off) nor shows predictions from it after the cursor.
// The prompt mark is the Terminal card's, so the prefill sees the same shell as in the app.
export const SHELL_ISOLATION = 'Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None'
export const ISOLATED_SHELL = ['-NoProfile', '-NoExit', '-Command', `${SHELL_ISOLATION}; ${PROMPT_MARK}`]
