// A Terminal card's options (contract §6.1): its effective folder, and the checks of the startup command the user types.
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { StartupSchema } from '../../packages/protocol'

export const isDirectory = (path: string) => { try { return statSync(path).isDirectory() } catch { return false } }
// The card's cwd when it is an existing absolute directory, else the workspace's (§1).
export function effectiveCwd(cwd: unknown, workspaceCwd: string, directory = isDirectory) {
  return typeof cwd === 'string' && cwd && isAbsolute(cwd) && directory(cwd) ? cwd : workspaceCwd
}

export const SECRET_WARNING = 'Este comando parece conter um segredo; ele será salvo em disco como está.'
const SECRETS = [
  /--(api-key|token|password|secret)(=|\s+)\S/i,
  /[A-Za-z0-9]_(KEY|TOKEN)=\S/i,
  /(?<![\w-])(sk-ant-|sk-|ghp_|gho_|github_pat_|xox[a-z]?-|AKIA|AIza)[A-Za-z0-9_-]{8,}/,
  // A long base64 or hex run (not a uuid, whose hyphens break it).
  /(?<![A-Za-z0-9+/_])[A-Za-z0-9+/_]{32,}={0,2}/
]
// Warns, never blocks: the startup is the user's (§7).
export function secretWarning(startup: string): string | null {
  return SECRETS.some(pattern => pattern.test(startup)) ? SECRET_WARNING : null
}
export function checkStartup(startup: unknown): { warning: string | null; error?: string } {
  const parsed = StartupSchema.safeParse(startup)
  if (!parsed.success) return { warning: null, error: 'O comando de inicialização tem até 512 caracteres, em uma linha, sem caracteres de controle.' }
  return { warning: secretWarning(parsed.data) }
}
