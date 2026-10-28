import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { commandExitCode, commandFailureMessage, runCommand } from './commands'
import type { RpcCall } from '../hooks/dispatch'

it('lists without granting and sends strict portal commands with a bounded transport deadline', async () => {
  const credentials = { pipe: 'pipe', sessionId: randomUUID(), generation: 1, token: 'token' }
  const call = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
  const io = { readStdin: async () => '' }
  await runCommand(['portal', 'list'], credentials, call as RpcCall, io)
  expect(call).toHaveBeenLastCalledWith(credentials, 'portal.list', {})
  const portalId = randomUUID()
  const instance = randomUUID()
  await runCommand(['portal', 'type', '--portal', portalId, '--instance', instance, '--generation', '2', '--text', "literal '; process.exit()"], credentials, call as RpcCall, io)
  expect(call).toHaveBeenLastCalledWith(credentials, 'portal.command', { portalId, instance, generation: 2, operation: { command: 'type', text: "literal '; process.exit()" } }, { timeoutMs: 18000 })
  await expect(runCommand(['portal', 'type', '--portal', portalId, '--instance', instance, '--generation', '2', '--text', 'bad\n'], credentials, call as RpcCall, io)).rejects.toThrow()
  await expect(runCommand(['portal', 'read', '--portal', portalId, '--instance', instance, '--generation', '2', '--x', '1'], credentials, call as RpcCall, io)).rejects.toThrow()
  await runCommand(['portal', 'type', '--portal', portalId, '--instance', instance, '--generation', '2', '--text', '--literal'], credentials, call as RpcCall, io)
  expect(call.mock.calls.at(-1)![2]).toMatchObject({ operation: { text: '--literal' } })
  expect(commandExitCode('portal', { ok: false })).toBe(3)
})
it('reports failures by command, keeping the ask warning out of Portal failures', () => {
  expect(commandFailureMessage('portal', { code: 'portal_timeout', mayHaveActed: true })).toBe('stcore portal: portal_timeout; may have acted; inspect the Portal before retrying\n')
  expect(commandFailureMessage('portal', { code: 'portal_forbidden', mayHaveActed: false })).not.toMatch(/stcore ask|no confirmed reply/)
  // D51a: the agent learns the format the date field takes.
  expect(commandFailureMessage('portal', { code: 'portal_value_invalid', mayHaveActed: false })).toContain('date 2026-11-30')
  expect(commandFailureMessage('ask', {})).toContain('stcore check <alvo> e stcore status <id>')
  expect(commandFailureMessage('ask', {})).toContain('não reenvie automaticamente')
})
