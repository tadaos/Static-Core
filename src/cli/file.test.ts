import { expect, it, vi } from 'vitest'
import { RpcApplicationError, RpcTransportError } from './errors'
import { runFileCli, type FileCliCall } from './file'
import { commandHelp } from './help'

const credentials = { pipe: 'pipe', sessionId: 'agent', generation: 1, token: 'secret' }
const decode = (result: { exitCode: number; output: string }) => ({ exit: result.exitCode, ...JSON.parse(result.output) })

it('sends a bounded RPC and emits one JSON line when extraction is pending', async () => {
  const result = { ok: true, untrusted: true, status: 'processing', revision: 'a'.repeat(64), retry_after_ms: 500 } as const
  const call = vi.fn<FileCliCall>().mockResolvedValue(result)
  const response = await runFileCli(['read', 'Notas e termos', '--from', '2', '--limit', '1'], credentials, call)
  expect(call).toHaveBeenCalledWith(credentials, 'file.read', { target: 'Notas e termos', from: 2, limit: 1 }, { timeoutMs: 3000 })
  expect(decode(response)).toEqual({ ...result, exit: 0 })
  expect(response.output.split('\n')).toHaveLength(2)
  expect(commandHelp(['file', '--help'])).toContain('--cursor')
})

it('returns fixed error JSON and exit codes for syntax, credentials, transport and app errors', async () => {
  const call = vi.fn<FileCliCall>()
  const run = (args: string[]) => runFileCli(args, credentials, call).then(decode)
  await expect(run(['read', 'X', '--cursor', 'c', '--from', '4'])).resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  await expect(run(['read', 'X', '--limit', '1', '--limit', '2'])).resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  await expect(runFileCli(['list'], null, call).then(decode)).resolves.toMatchObject({ exit: 1, error: 'file_unauthorized' })
  expect(call).not.toHaveBeenCalled()
  call.mockRejectedValueOnce(new RpcTransportError('a machine path', false))
  await expect(run(['list'])).resolves.toEqual({ exit: 1, ok: false, untrusted: true, error: 'file_transport' })
  call.mockRejectedValueOnce(new RpcApplicationError('Unauthorized'))
  await expect(run(['list'])).resolves.toMatchObject({ exit: 3, error: 'file_unauthorized' })
  call.mockResolvedValueOnce({ ok: false, untrusted: true, error: 'file_not_connected' })
  await expect(run(['info', 'X'])).resolves.toMatchObject({ exit: 3, error: 'file_not_connected' })
})
