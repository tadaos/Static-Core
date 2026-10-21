import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
export type Credentials = { pipe: string; sessionId: string; generation: number; token: string }
export const MAX_FRAME = 262144
export function rpcCall<T>(credentials: Credentials, method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = randomUUID(), socket = createConnection(credentials.pipe)
    let bytes = 0, buffer = '', done = false
    const finish = (error?: Error, result?: T) => {
      if (done) return; done = true
      clearTimeout(timer); options.signal?.removeEventListener('abort', abort); socket.destroy()
      if (error) reject(error); else resolve(result as T)
    }
    const abort = () => finish(Object.assign(new Error('RPC aborted'), { name: 'AbortError' }))
    const timer = setTimeout(() => finish(Object.assign(new Error('RPC deadline; effects may be unknown'), { name: 'TimeoutError' })), options.timeoutMs ?? 3000)
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) { abort(); return }
    socket.setEncoding('utf8')
    socket.on('error', error => finish(error))
    socket.on('end', () => finish(new Error('RPC connection closed before response')))
    socket.on('connect', () => {
      const frame = JSON.stringify({ jsonrpc: '2.0', v: 1, id, auth: credentials, method, params }) + '\n'
      if (Buffer.byteLength(frame) > MAX_FRAME) finish(new Error('RPC frame too large'))
      else socket.write(frame)
    })
    socket.on('data', (data: string) => {
      bytes += Buffer.byteLength(data); if (bytes > MAX_FRAME) { finish(new Error('RPC response too large')); return }
      buffer += data; const end = buffer.indexOf('\n'); if (end < 0) return
      try {
        const response = JSON.parse(buffer.slice(0, end))
        if (response.jsonrpc !== '2.0' || response.id !== id) throw new Error('Invalid RPC response')
        if (response.error) finish(new Error(String(response.error.message)))
        else finish(undefined, response.result)
      } catch (error) { finish(error instanceof Error ? error : new Error('Invalid RPC JSON')) }
    })
  })
}
