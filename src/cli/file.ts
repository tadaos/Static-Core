import {
  FILE_CLI_BYTES, FileCliInfo, FileCliPropose, FileCliRead, fileCliError, fileCliJson,
  type FileCliMethod, type FileCliResult
} from '../../packages/protocol/file'
import type { Credentials, rpcCall } from './client'
import { RpcApplicationError } from './errors'

export type FileCliCall = (...args: Parameters<typeof rpcCall>) => Promise<FileCliResult>

function request(args: string[]): { method: FileCliMethod; input: unknown } | undefined {
  const [verb, target, ...tail] = args
  if (verb === 'list' && args.length === 1) return { method: 'file.list', input: {} }
  if ((verb === 'info' || verb === 'copy') && args.length === 2) {
    const input = FileCliInfo.safeParse({ target })
    if (input.success) return { method: verb === 'copy' ? 'file.copy' : 'file.info', input: input.data }
  }
  if (verb === 'propose') {
    const [path, flag, summary] = tail
    if (tail.length !== 1 && !(tail.length === 3 && flag === '--summary')) return
    const input = FileCliPropose.safeParse({ target, path, ...(summary === undefined ? {} : { summary }) })
    if (input.success) return { method: 'file.propose', input: input.data }
  }
  if (verb !== 'read') return
  const input: Record<string, unknown> = { target }
  for (let i = 0; i < tail.length; i += 2) {
    const flag = tail[i], value = tail[i + 1]
    if (flag !== '--cursor' && flag !== '--from' && flag !== '--limit') return
    const key = flag.slice(2)
    if (value === undefined || Object.hasOwn(input, key)) return
    if (flag === '--cursor') input[key] = value
    else {
      if (!/^[0-9]+$/.test(value)) return
      input[key] = Number(value)
    }
  }
  const parsed = FileCliRead.safeParse(input)
  if (parsed.success) return { method: 'file.read', input: parsed.data }
}

export async function runFileCli(args: string[], credentials: Credentials | null, call: FileCliCall) {
  const parsed = request(args)
  let result: FileCliResult, exitCode: number
  if (!parsed || !credentials) {
    result = fileCliError(parsed ? 'file_unauthorized' : 'file_invalid_arguments')
    exitCode = 1
  } else {
    try {
      result = await call(credentials, parsed.method, parsed.input, { timeoutMs: 3000 })
      exitCode = result.ok ? 0 : 3
    } catch (error) {
      if (error instanceof RpcApplicationError) {
        result = fileCliError(error.message === 'Unauthorized' ? 'file_unauthorized' : 'file_failed')
        exitCode = 3
      } else {
        result = fileCliError('file_transport')
        exitCode = 1
      }
    }
  }
  const output = fileCliJson(result)
  if (Buffer.byteLength(output, 'utf8') > FILE_CLI_BYTES)
    return { output: fileCliJson(fileCliError('file_limit_exceeded')), exitCode: 3 }
  return { output, exitCode }
}
