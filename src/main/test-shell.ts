import { PROMPT_MARK, SHELL_ISOLATION } from './shell-launch'

// Arguments for an interactive pwsh launched by tests: no profile, and isolated from the user's real history
// (SHELL_ISOLATION). The prompt mark is the Terminal card's, so the prefill sees the same shell as in the app.
export { SHELL_ISOLATION }
export const ISOLATED_SHELL = ['-NoProfile', '-NoExit', '-Command', `${SHELL_ISOLATION}; ${PROMPT_MARK}`]
