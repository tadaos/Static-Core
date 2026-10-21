import { createServer, type Socket } from 'node:net'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { MAX_FRAME } from '../cli/client'
import type { ManagedSession, SessionRegistry } from './session-registry'
export function instancePipe(instance: string) {
  if (!/^[\w-]{1,32}$/.test(instance)) throw new Error('Invalid instance')
  return `\\\\.\\pipe\\stcore-${instance}-${process.pid}-${randomUUID()}`
}
export function applySandboxAcl(pipe: string, helper: string): Promise<string> {
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PipePath', pipe], { windowsHide: true, timeout: 5000, maxBuffer: 16384 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())))
}
export async function startPipe(options: { pipe: string; registry: SessionRegistry; handler: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>; applyAcl: () => Promise<unknown> }) {
  let ready = false
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    if (sockets.size >= 64) { socket.destroy(); return }
    sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {}); socket.setTimeout(4000, () => socket.destroy())
    // The ACL helper itself connects before the server accepts RPC traffic.
    if (!ready) { socket.on('data', () => socket.destroy()); return }
    socket.setEncoding('utf8'); let buffer = '', bytes = 0, handled = false
    socket.on('data', (chunk: string) => {
      if (handled) return
      bytes += Buffer.byteLength(chunk); if (bytes > MAX_FRAME) { socket.destroy(); return }
      buffer += chunk; const end = buffer.indexOf('\n'); if (end < 0) return
      handled = true
      void (async () => {
        let id: unknown = null
        try {
          const frame = JSON.parse(buffer.slice(0, end)); id = frame.id
          if (frame.jsonrpc !== '2.0' || frame.v !== 1 || typeof id !== 'string' || id.length > 100 || typeof frame.method !== 'string' || frame.method.length > 80) throw new Error('Invalid RPC frame')
          const session = options.registry.authenticate(frame.auth)
          const result = await options.handler(session, frame.method, frame.params)
          const response = JSON.stringify({ jsonrpc: '2.0', id, result: result ?? null }) + '\n'
          if (Buffer.byteLength(response) > MAX_FRAME) throw new Error('Response too large')
          socket.end(response)
        } catch (error) { socket.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : 'RPC failed' } }) + '\n') }
      })()
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.pipe, resolve) })
  try { await options.applyAcl(); ready = true } catch (error) { server.close(); for (const socket of sockets) socket.destroy(); throw error }
  return { close: async () => { ready = false; for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
