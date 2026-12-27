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

it('passes literal sheet names with a required A1 range and disallows mixed pagination flags', async () => {
  const call = vi.fn<FileCliCall>().mockResolvedValue({ ok: true, untrusted: true, status: 'processing', revision: null, retry_after_ms: 500 })
  const run = (args: string[]) => runFileCli(['read', 'Planilha', ...args], credentials, call).then(decode)
  await expect(run(['--sheet', 'Ano corrente!', '--range', '$A$1:D20', '--limit', '2'])).resolves.toMatchObject({ exit: 0 })
  expect(call).toHaveBeenCalledWith(credentials, 'file.read', { target: 'Planilha', sheet: 'Ano corrente!', range: '$A$1:D20', limit: 2 }, { timeoutMs: 3000 })
  for (const args of [['--sheet', 'Ano'], ['--range', 'A1'], ['--sheet', 'Ano', '--range', 'A1', '--from', '1'],
    ['--sheet', 'Ano', '--range', 'A1', '--cursor', 'c']]) {
    await expect(run(args)).resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  }
  expect(call).toHaveBeenCalledTimes(1)
  expect(commandHelp(['file', '--help'])).toContain('--sheet')
})

it('opens one file by its path, passed as given', async () => {
  const call = vi.fn<FileCliCall>().mockResolvedValue({ ok: false, untrusted: true, error: 'file_outside_project', hint: 'x' })
  const run = (args: string[]) => runFileCli(args, credentials, call).then(decode)
  await expect(run(['open', 'docs/Relatório final.docx'])).resolves.toMatchObject({ exit: 3, error: 'file_outside_project', hint: 'x' })
  expect(call).toHaveBeenCalledWith(credentials, 'file.open', { path: 'docs/Relatório final.docx' }, { timeoutMs: 3000 })
  for (const args of [['open'], ['open', ''], ['open', 'a.pdf', 'b.pdf']]) await expect(run(args)).resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  expect(call).toHaveBeenCalledTimes(1)
  expect(commandHelp(['file', '--help'])).toContain('stcore file open')
})

it('offers no verb to copy a file or propose an edit of it', async () => {
  const call = vi.fn<FileCliCall>()
  for (const args of [['copy', 'Carta'], ['propose', 'Carta', 'C:\\cópia.docx']])
    await expect(runFileCli(args, credentials, call).then(decode)).resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  expect(call).not.toHaveBeenCalled()
  expect(commandHelp(['file', '--help'])).not.toMatch(/propose|file copy/)
})

it('accepts a file read anchor as JSON or base64url and exposes no agent edit or delete verb', async () => {
  const call = vi.fn<FileCliCall>().mockResolvedValue({ ok: true, untrusted: true, comments: [], next: null })
  const revision = 'a'.repeat(64)
  const anchor = { unit: 'line', number: 2, offset: 3, quote: 'ação' }
  const json = JSON.stringify(anchor), token = Buffer.from(json).toString('base64url')
  for (const value of [json, token]) {
    const args = ['comment', 'add', 'Notas', 'Ajustar a data', '--revision', revision, '--anchor', value]
    await expect(runFileCli(args, credentials, call).then(decode)).resolves.toMatchObject({ exit: 0 })
    expect(call).toHaveBeenLastCalledWith(credentials, 'file.comment.add',
      expect.objectContaining({ target: 'Notas', text: 'Ajustar a data', revision, anchor }), { timeoutMs: 3000 })
  }
  await runFileCli(['comment', 'list', 'Notas', '--from', '4'], credentials, call)
  expect(call).toHaveBeenLastCalledWith(credentials, 'file.comment.list', { target: 'Notas', from: 4 }, { timeoutMs: 3000 })
  await expect(runFileCli(['comment', 'delete', 'Notas', 'x'], credentials, call).then(decode))
    .resolves.toMatchObject({ exit: 1, error: 'file_invalid_arguments' })
  expect(commandHelp(['file', '--help'])).toContain('stcore file comment add')
  expect(commandHelp(['file', '--help'])).toContain('--anchor <anchor64>')
  expect(commandHelp(['file', '--help'])).not.toContain('JSON-ou-base64url')
})
