import { describe, expect, it } from 'vitest'
import { Invocations } from '../invocations'
import { SessionRegistry } from '../session-registry'

const CONVERSATION = '01a17f3b-1912-7ac3-8b34-f5eff892ce8f'
const launch = { file: 'C:\\tools\\agent.exe', args: [], env: {}, preparedFiles: [], version: null, sha256: null }
async function running(provider: 'claude' | 'codex') {
  const registry = new SessionRegistry('\\\\.\\pipe\\test'), shell = registry.create('00000000-0000-4000-8000-000000000001', 'pwsh')
  const service = new Invocations(registry, { targetExited: () => {} }, () => ({ launch, release: () => {} }))
  const connection = service.connection()
  const { invocationId } = await connection.rpc(shell, 'invocation.reserve', { provider, argv: [], cwd: 'C:\\repo' }) as { invocationId: string }
  await connection.rpc(shell, 'invocation.started', { invocationId, pid: 123 })
  return { registry, shell, service, connection, invocationId }
}

describe('a Codex resume id harvested from its exit (D32)', () => {
  it('becomes the card\'s conversation and survives the end', async () => {
    const { registry, shell, service, connection, invocationId } = await running('codex')
    expect(registry.runningAgents('codex').map(agent => agent.id)).toEqual([invocationId])
    expect(registry.harvested(invocationId, CONVERSATION)).toBe(true)
    await connection.rpc(shell, 'invocation.ended', { invocationId, exitCode: 0, signal: null })
    expect(registry.lastAgent(shell.id)?.providerId).toBe(CONVERSATION)
    expect(registry.associationForCard(shell.id)).toMatchObject({ state: 'confirmed', agent: { providerId: CONVERSATION } })
    connection.close(); service.close()
  })
  it('never replaces a hook-confirmed conversation nor takes another provider\'s', async () => {
    const codex = await running('codex')
    codex.registry.bind(codex.invocationId, '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b')
    expect(codex.registry.harvested(codex.invocationId, CONVERSATION)).toBe(false)
    const claude = await running('claude')
    expect(claude.registry.harvested(claude.invocationId, CONVERSATION)).toBe(false)
    for (const { connection, service } of [codex, claude]) { connection.close(); service.close() }
  })
})
