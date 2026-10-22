import { describe, expect, it } from 'vitest'
import { Invocations } from './invocations'
import { SessionRegistry } from './session-registry'
import { onConfirmedStart } from './invocation-started'

const CONVERSATION = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b'
const launch = { file: 'C:\\tools\\agent.exe', args: [], env: {}, preparedFiles: [], version: null, sha256: null }
function setup() {
  const registry = new SessionRegistry('\\\\.\\pipe\\test'), shell = registry.create('00000000-0000-4000-8000-000000000001', 'pwsh')
  const service = new Invocations(registry, { targetExited: () => {} }, () => ({ launch, release: () => {} }))
  const calls: string[] = []
  // What main persists then: the card's last agent, with its confirmed conversation.
  onConfirmedStart(service, registry, (from, agent) => { calls.push(`${from.id}:${agent.id}:${registry.lastAgent(from.id)?.providerId}`) })
  return { registry, shell, service, calls }
}

describe('a SessionStart before invocation.started (L4.4 F3)', () => {
  it('calls back once started completes for the confirmed, current invocation', async () => {
    const { registry, shell, service, calls } = setup()
    const connection = service.connection()
    const { invocationId } = await connection.rpc(shell, 'invocation.reserve', { provider: 'claude', argv: [], cwd: 'C:\\repo' }) as { invocationId: string }
    registry.bind(invocationId, CONVERSATION)
    expect(calls).toEqual([])
    await connection.rpc(shell, 'invocation.started', { invocationId, pid: 123 })
    expect(calls).toEqual([`${shell.id}:${invocationId}:${CONVERSATION}`])
    connection.close(); service.close()
  })
  it('not before SessionStart (the hook path persists then), nor for a refused started', async () => {
    const { shell, service, calls } = setup()
    const connection = service.connection()
    const { invocationId } = await connection.rpc(shell, 'invocation.reserve', { provider: 'codex', argv: [], cwd: 'C:\\repo' }) as { invocationId: string }
    await expect(connection.rpc(shell, 'invocation.started', { invocationId: CONVERSATION, pid: 1 })).rejects.toThrow(/^invocation_owner/)
    await connection.rpc(shell, 'invocation.started', { invocationId, pid: 123 })
    expect(calls).toEqual([])
    connection.close(); service.close()
  })
})
