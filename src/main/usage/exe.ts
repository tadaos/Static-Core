import { statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

// Resolves the real executable of a CLI: .exe/.com only, never .cmd, .bat or .ps1 (those need a shell).

export interface ResolvedExe { path: string; mtimeMs: number }
export type StatFile = (path: string) => { mtimeMs: number; isFile(): boolean } | null

const realStat: StatFile = path => { try { return statSync(path) } catch { return null } }

/** Usual install folders, after the PATH, in order. */
export function usualDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.USERPROFILE ?? env.HOME ?? ''
  const local = env.LOCALAPPDATA ?? (home && join(home, 'AppData', 'Local'))
  const roaming = env.APPDATA ?? (home && join(home, 'AppData', 'Roaming'))
  return [
    home && join(home, '.local', 'bin'), home && join(home, '.bun', 'bin'), home && join(home, '.volta', 'bin'), home && join(home, '.cargo', 'bin'),
    local && join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), local && join(local, 'agy', 'bin'), roaming && join(roaming, 'npm'),
  ].filter((dir): dir is string => !!dir)
}

/** Folders a provider adds (the Codex .exe inside its npm package). */
export function codexPackageDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.USERPROFILE ?? env.HOME ?? ''
  const roaming = env.APPDATA ?? (home && join(home, 'AppData', 'Roaming'))
  if (!roaming) return []
  return [join(roaming, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin')]
}

export function resolveExe(name: string, options: { env?: NodeJS.ProcessEnv; extraDirs?: string[]; stat?: StatFile } = {}): ResolvedExe | null {
  const env = options.env ?? process.env
  const stat = options.stat ?? realStat
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  const dirs = [...pathValue.split(delimiter).map(dir => dir.trim().replace(/^"|"$/g, '')).filter(Boolean), ...usualDirs(env), ...(options.extraDirs ?? [])]
  for (const dir of dirs) {
    for (const ext of ['.exe', '.com']) {
      const path = join(dir, name + ext)
      const info = stat(path)
      if (info?.isFile()) return { path, mtimeMs: info.mtimeMs }
    }
  }
  return null
}

/** First version-looking token of a `--version` output. */
export function parseVersion(text: string): string | undefined {
  return /\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/.exec(text)?.[0]
}

/** `--version` runs again only when the executable's path or mtime changed. */
export class VersionCache {
  private entries = new Map<string, { mtimeMs: number; version: string | undefined }>()
  async get(exe: ResolvedExe, fetch: () => Promise<string | undefined>): Promise<string | undefined> {
    const known = this.entries.get(exe.path)
    if (known && known.mtimeMs === exe.mtimeMs) return known.version
    const version = await fetch()
    this.entries.set(exe.path, { mtimeMs: exe.mtimeMs, version })
    return version
  }
}
