import {
  FILE_CLI_BYTES, FileCliCommentAdd, FileCliCommentList, FileCliInfo, FileCliPropose, FileCliRead, fileCliError, fileCliJson,
  type FileCliMethod, type FileCliResult
} from '../../packages/protocol/file'
import type { Credentials, rpcCall } from './client'
import { RpcApplicationError } from './errors'

export type FileCliCall = (...args: Parameters<typeof rpcCall>) => Promise<FileCliResult>

function flags(args: string[], allowed: string[]): Record<string, string> | undefined {
  const options: Record<string, string> = {}
  for (let index = 0; index < args.length; index += 2) {
    const [key, value] = [args[index], args[index + 1]]
    if (!allowed.includes(key) || value === undefined || Object.hasOwn(options, key)) return
    options[key] = value
  }
  return options
}

function parseAnchor(value: string | undefined): unknown {
  if (!value || value.length > 8192) return
  try {
    if (/^[A-Za-z0-9_-]+$/.test(value)) return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    return JSON.parse(value)
  } catch { return }
}

function commentRequest(args: string[]): { method: FileCliMethod; input: unknown } | undefined {
  const [verb, target, ...tail] = args
  if (verb === 'list') {
    const options = flags(tail, ['--from'])
    if (!options || (options['--from'] !== undefined && !/^\d+$/.test(options['--from']))) return
    const input = FileCliCommentList.safeParse({ target, from: options['--from'] === undefined ? undefined : Number(options['--from']) })
    if (input.success) return { method: 'file.comment.list', input: input.data }
  } else if (verb === 'add') {
    const [text, ...rest] = tail
    const options = flags(rest, ['--revision', '--anchor', '--id', '--request-id'])
    if (!options) return
    const input = FileCliCommentAdd.safeParse({ target, text, revision: options['--revision'], anchor: parseAnchor(options['--anchor']),
      id: options['--id'], requestId: options['--request-id'] })
    if (input.success) return { method: 'file.comment.add', input: input.data }
  }
}

function request(args: string[]): { method: FileCliMethod; input: unknown } | undefined {
  const [verb, target, ...tail] = args
  if (verb === 'comment') return commentRequest(args.slice(1))
  if (verb === 'list' && args.length === 1) return { method: 'file.list', input: {} }
  if ((verb === 'info' || verb === 'copy') && args.length === 2) {
    const input = FileCliInfo.safeParse({ target })
    if (input.success) return { method: verb === 'copy' ? 'file.copy' : 'file.info', input: input.data }
  }
  if (verb === 'propose') {
    const [path, ...rest] = tail
    const options = flags(rest, ['--summary', '--request-id'])
    if (!options) return
    const input = FileCliPropose.safeParse({ target, path, ...(options['--summary'] === undefined ? {} : { summary: options['--summary'] }),
      ...(options['--request-id'] === undefined ? {} : { requestId: options['--request-id'] }) })
    if (input.success) return { method: 'file.propose', input: input.data }
  }
  if (verb !== 'read') return
  const input: Record<string, unknown> = { target }
  for (let i = 0; i < tail.length; i += 2) {
    const flag = tail[i], value = tail[i + 1]
    if (!['--cursor', '--from', '--limit', '--sheet', '--range'].includes(flag)) return
    const key = flag.slice(2)
    if (value === undefined || Object.hasOwn(input, key)) return
    if (flag === '--cursor' || flag === '--sheet' || flag === '--range') input[key] = value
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
