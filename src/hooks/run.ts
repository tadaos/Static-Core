// Process wrapper for `stcore hook <event>`; src/cli calls it with its pipe client. Always exits 0 with `{}` on stdout,
// within the overall deadline, even if stdin never closes or the app is not running.
import { dispatchHook, MAX_PAYLOAD_BYTES, NEUTRAL, type RpcCall } from './dispatch'

type Streams = { stdin: NodeJS.ReadableStream; stdout: { write(text: string): unknown }; stderr: { write(text: string): unknown } }
export async function runHook(event: string, rpcCall: RpcCall, options: Partial<Streams> & { env?: NodeJS.ProcessEnv; deadlineMs?: number } = {}): Promise<void> {
  const { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, deadlineMs = 2000 } = options
  const readStdin = () => new Promise<string>((resolve, reject) => {
    let text = '', bytes = 0
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => { bytes += Buffer.byteLength(chunk); if (bytes > MAX_PAYLOAD_BYTES) { stdin.pause(); reject(new Error('too large')) } else text += chunk })
    stdin.on('end', () => resolve(text))
    stdin.on('error', reject)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<{ error: string }>(resolve => { timer = setTimeout(() => resolve({ error: 'deadline' }), deadlineMs) })
  const outcome = await Promise.race([dispatchHook({ event, env, readStdin, rpcCall, timeoutMs: Math.max(100, deadlineMs - 500) }), deadline])
  clearTimeout(timer)
  stdout.write(NEUTRAL)
  if (outcome.error) stderr.write(`stcore hook: ${outcome.error}\n`)
  stdin.pause()
}
