import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { ComponentGitInput, ComponentGitResult } from '../../../packages/protocol/components'

const execute = promisify(execFile)
type Cursor = { owner: string, cwd: string, hash: string, skip: number, ref: string | null, expires: number }
export class ComponentGit {
  private cursors = new Map<string, Cursor>()
  async log(cwd: string, owner: string, input: ComponentGitInput, signal?: AbortSignal) {
    const params = ComponentGitInput.parse(input)
    const start = Date.now()
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
    // Git for Windows understands /dev/null, unlike Node's Win32 device path.
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: '', GIT_OPTIONAL_LOCKS: '0' })
    const run = async (args: string[]) => {
      const timeout = 5000 - (Date.now() - start)
      if (timeout <= 0) throw new Error('component_timeout')
      return (await execute('git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args], { cwd, shell: false, timeout, maxBuffer: 1024 * 1024, env, windowsHide: true, signal })).stdout
    }
    for (const [key, cursor] of this.cursors) {
      if (cursor.expires < start) this.cursors.delete(key)
    }
    let cursor = params.cursor ? this.cursors.get(params.cursor) : undefined
    if (params.cursor && (!cursor || cursor.owner !== owner || cursor.cwd !== cwd)) throw new Error('component_protocol_invalid')
    if (!cursor) {
      try {
        if ((await run(['rev-parse', '--is-inside-work-tree'])).trim() !== 'true') throw new Error()
      } catch (error) {
        const code = (error as { code?: unknown }).code
        throw new Error(typeof code === 'number' ? 'component_git_not_repo' : 'component_git_unavailable')
      }
      let ref: string | null = null
      try {
        ref = (await run(['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim().slice(0, 512)
      } catch (error) {
        if ((error as { code?: unknown }).code !== 1) throw new Error('component_git_unavailable')
      }
      let hash: string
      try {
        hash = (await run(['rev-parse', '--verify', 'HEAD'])).trim()
      } catch (error) {
        if ((error as { code?: unknown }).code !== 128 || ref === null) throw new Error('component_git_unavailable')
        // A genuinely unborn branch is empty; corruption/timeouts must not look like an empty repo.
        try {
          await run(['show-ref', '--verify', '--quiet', `refs/heads/${ref}`])
        } catch (missing) {
          if ((missing as { code?: unknown }).code === 1) return ComponentGitResult.parse({ commits: [], next: null, head: { ref, detached: false } })
        }
        throw new Error('component_git_unavailable')
      }
      if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('component_git_unavailable')
      cursor = { owner, cwd, hash, skip: 0, ref, expires: start + 60000 }
    }
    let output: string
    try {
      output = await run(['log', '--no-show-signature', '--no-decorate', '--no-color', `--max-count=${Math.min(params.limit + 1, 1001 - cursor.skip)}`, `--skip=${cursor.skip}`, '--format=%H%x00%h%x00%an%x00%aI%x00%s%x00', cursor.hash, '--'])
    } catch {
      throw new Error('component_git_unavailable')
    }
    const fields = output.split('\0')
    const commits = []
    const clean = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, max)
    for (let i = 0; i + 4 < fields.length; i += 5) {
      commits.push({ hash: fields[i].trim(), short: fields[i + 1], author: clean(fields[i + 2], 256), at: clean(fields[i + 3], 64), subject: clean(fields[i + 4], 2048) })
    }
    const more = commits.length > params.limit && cursor.skip + params.limit < 1000
    let next: string | null = null
    if (more) {
      if (this.cursors.size >= 256) this.cursors.delete(this.cursors.keys().next().value!)
      next = randomUUID()
      this.cursors.set(next, { ...cursor, skip: cursor.skip + params.limit })
    }
    return ComponentGitResult.parse({ commits: commits.slice(0, params.limit), next, head: { ref: cursor.ref, detached: cursor.ref === null } })
  }
  forget(owner: string) {
    for (const [key, cursor] of this.cursors) {
      if (cursor.owner === owner) this.cursors.delete(key)
    }
  }
}
