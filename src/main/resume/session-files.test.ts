import { expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { discoverSessionFile } from './session-files'
import { SessionRegistry } from '../session-registry'

it.each(['claude', 'codex'] as const)('%s refuses multiple matching files even with different mtimes and limits birthtime to the launch window', async provider => {
  const root = await mkdtemp(join(tmpdir(), 'stcore-discovery-')), cwd = process.cwd(), since = Date.now() - 1000
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  const value = (id: string, folder: string) => provider === 'claude' ? { sessionId: id, cwd: folder } : { type: 'session_meta', payload: { id, cwd: folder } }
  try {
    for (let i = 0; i < 3; i++) {
      const file = join(root, `${i}.jsonl`)
      await writeFile(file, JSON.stringify(value(ids[i], i === 2 ? join(cwd, 'other') : cwd)) + '\n')
      const time = new Date(since + 100 + i * 100); await utimes(file, time, time)
    }
    expect(await discoverSessionFile(provider, cwd, since, { root })).toBeNull()
    await utimes(join(root, '0.jsonl'), new Date(since + 200), new Date(since + 200))
    expect(await discoverSessionFile(provider, cwd, since, { root })).toBeNull()
    expect(await discoverSessionFile(provider, cwd, Date.now() + 1000, { root })).toBeNull()
    await rm(join(root, '1.jsonl'))
    expect(await discoverSessionFile(provider, cwd, since, { root })).toMatchObject({ providerId: ids[0], cwd })
    // mtime is not creation evidence: these newly created files are too late
    // for an invocation launched more than the 30-second window ago.
    expect(await discoverSessionFile(provider, cwd, since - 31000, { root })).toBeNull()
    const controller = new AbortController(); controller.abort()
    await expect(discoverSessionFile(provider, cwd, since, { root, signal: controller.signal })).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('discovers for a running invocation by default; hook overrides file evidence without claiming it was a hook', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stcore-discovery-live-')), registry = new SessionRegistry('pipe')
  vi.stubEnv('CODEX_HOME', root)
  try {
    const shell = registry.create(randomUUID(), 'pwsh'), agent = registry.reserveInvocation(shell.id, 'codex', process.cwd())
    agent.invocationState = 'running'; registry.invocationStarted(agent.id)
    const directory = join(root, 'sessions', '2026', '10'); await mkdir(directory, { recursive: true })
    const fileId = randomUUID()
    await writeFile(join(directory, 'new.jsonl'), JSON.stringify({ type: 'session_meta', payload: { id: fileId, cwd: process.cwd() } }) + '\n')
    await vi.waitFor(() => expect(agent.providerId).toBe(fileId), { timeout: 3500 })
    expect(agent.providerConfirmed).not.toBe(true)
    expect(registry.associationForCard(shell.id)).toMatchObject({ state: 'confirmed', agent: { providerId: fileId } })
    const hookId = randomUUID(); registry.bind(agent.id, hookId)
    expect(agent).toMatchObject({ providerId: hookId, providerConfirmed: true })
    expect(registry.associationForCard(shell.id)).toMatchObject({ state: 'confirmed', agent: { providerId: hookId } })
  } finally { registry.close(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) }
})
