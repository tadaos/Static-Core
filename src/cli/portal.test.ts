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
  // D51b: --accept/--dismiss take no value; --text answers a prompt only when accepting.
  const binding = ['--portal', portalId, '--instance', instance, '--generation', '2']
  await runCommand(['portal', 'dialog', ...binding, '--accept', '--text', 'Reserva'], credentials, call as RpcCall, io)
  expect(call.mock.calls.at(-1)![2]).toMatchObject({ operation: { command: 'dialog', action: 'accept', text: 'Reserva' } })
  await runCommand(['portal', 'dialog', '--dismiss', ...binding], credentials, call as RpcCall, io)
  expect(call.mock.calls.at(-1)![2]).toMatchObject({ operation: { command: 'dialog', action: 'dismiss' } })
  for (const flags of [['--accept', '--dismiss'], [], ['--dismiss', '--text', 'x']]) {
    await expect(runCommand(['portal', 'dialog', ...binding, ...flags], credentials, call as RpcCall, io)).rejects.toThrow()
  }
  // D51c
  await runCommand(['portal', 'downloads', ...binding], credentials, call as RpcCall, io)
  expect(call.mock.calls.at(-1)![2]).toMatchObject({ operation: { command: 'downloads' } })
  await expect(runCommand(['portal', 'downloads', ...binding, '--text', 'x'], credentials, call as RpcCall, io)).rejects.toThrow()
  expect(commandExitCode('portal', { ok: false })).toBe(3)
})
it('reports failures by command, keeping the ask warning out of Portal failures', () => {
  expect(commandFailureMessage('portal', { code: 'portal_timeout', mayHaveActed: true })).toBe('stcore portal: portal_timeout; may have acted; inspect the Portal before retrying\n')
  expect(commandFailureMessage('portal', { code: 'portal_forbidden', mayHaveActed: false })).not.toMatch(/stcore ask|no confirmed reply/)
  // D51b: the open dialog and how to answer it.
  expect(commandFailureMessage('portal', { code: 'portal_dialog_open', mayHaveActed: false, dialog: { type: 'confirm', message: 'Excluir?' } })).toBe('stcore portal: portal_dialog_open; no action confirmed; the page has a confirm dialog open ("Excluir?"): answer it with stcore portal dialog --accept or --dismiss\n')
  // D51a: the agent learns the format the date field takes.
  expect(commandFailureMessage('portal', { code: 'portal_value_invalid', mayHaveActed: false })).toContain('date 2026-11-30')
  expect(commandFailureMessage('ask', {})).toContain('stcore check <alvo> e stcore status <id>')
  expect(commandFailureMessage('ask', {})).toContain('não reenvie automaticamente')
})
