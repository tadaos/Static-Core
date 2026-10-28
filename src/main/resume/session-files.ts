import { existsSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import { validConversationId } from './identity'

const claudeProjects = (cwd: string) => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
// Claude writes a conversation's transcript only at its first prompt, though SessionStart already confirmed its id
// (D39, live test 2026-10-28): `--resume` of one never prompted fails with "No conversation found".
export const claudeConversationSaved = (cwd: string, providerId: string, root = claudeProjects(cwd)) => existsSync(join(root, `${providerId}.jsonl`))
type Candidate ={ providerId: string; cwd: string; mtime: number; birthtime: number }
const sameCwd = (a: string, b: string) => /^[A-Za-z]:[\\/]/.test(a) ? win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase() : resolve(a) === resolve(b)

// Read only a bounded prefix for metadata. Neither transcript bodies nor paths
// leave discovery, and no token/secret is retained in its result.
export async function discoverSessionFile(provider: 'claude' | 'codex', cwd: string, launchedAt: number, options: { root?: string; signal?: AbortSignal } = {}): Promise<Candidate | null> {
  const base = options.root ?? (provider === 'claude' ? claudeProjects(cwd) : join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'))
  let visited = 0
  const candidates: Candidate[] = []
  const walk = async (directory: string, depth: number): Promise<void> => {
    options.signal?.throwIfAborted()
    if (depth > 5 || visited >= 10000) return
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => b.name.localeCompare(a.name))
    for (const entry of entries) {
      options.signal?.throwIfAborted()
      if (++visited > 10000) break
      const file = join(directory, entry.name)
      if (entry.isDirectory() && provider === 'codex') { await walk(file, depth + 1); continue }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const metadata = await stat(file).catch(() => null)
      if (!metadata || !Number.isFinite(metadata.birthtimeMs) || metadata.birthtimeMs < launchedAt || metadata.birthtimeMs > launchedAt + 30000) continue
      const handle = await open(file, 'r').catch(() => null)
      if (!handle) continue
      let text: string
      try { const buffer = Buffer.alloc(131072); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); text = buffer.toString('utf8', 0, bytesRead) }
      finally { await handle.close() }
      for (const line of text.split('\n').slice(0, 100)) {
        let value: Record<string, unknown>
        try { value = JSON.parse(line) } catch { continue }
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue
        const record = provider === 'codex' ? value.type === 'session_meta' ? value.payload as Record<string, unknown> : undefined : value
        if (!record || typeof record.cwd !== 'string' || !sameCwd(cwd, record.cwd)) continue
        const id = provider === 'claude' ? record.sessionId : record.id
        if (typeof id === 'string' && validConversationId(provider, id)) { candidates.push({ providerId: id, cwd, mtime: metadata.mtimeMs, birthtime: metadata.birthtimeMs }); break }
      }
    }
  }
  await walk(base, 0)
  options.signal?.throwIfAborted()
  candidates.sort((a, b) => a.birthtime - b.birthtime)
  // Recency cannot prove ownership when another card/process uses the same cwd.
  return candidates.length === 1 ? candidates[0] : null
}
