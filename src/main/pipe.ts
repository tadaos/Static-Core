import { createServer, type Socket } from 'node:net'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { MAX_FRAME } from '../cli/client'
import { PORTAL_RESPONSE_LIMIT } from '../../packages/protocol/portal'
import { COMPONENT_READ_FRAME_LIMIT } from '../../packages/protocol/components'
import type { ManagedSession, SessionRegistry } from './session-registry'
import { ENGINE_METHODS } from './engine-access'
export function instancePipe(instance: string) {
  if (!/^[\w-]{1,32}$/.test(instance)) throw new Error('Invalid instance')
  return `\\\\.\\pipe\\stcore-${instance}`
}
export function applySandboxAcl(pipe: string, helper: string): Promise<string> {
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PipePath', pipe], { windowsHide: true, timeout: 15000, maxBuffer: 16384 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())))
}
export async function startPipe(options: { pipe: string; registry: SessionRegistry; handler: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>; applyAcl: () => Promise<unknown>; signal?: AbortSignal; onBindError?(error: string | null): void; describe?: { instance: string; version: string } }) {
  let ready = false
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    if (sockets.size >= 64) { socket.destroy(); return }
    sockets.add(socket); socket.once('close', () => { sockets.delete(socket) }); socket.on('error', () => {}); socket.setTimeout(4000, () => socket.destroy())
    // The ACL helper itself connects before the server accepts RPC traffic.
    if (!ready) { socket.on('data', () => socket.destroy()); return }
    socket.setEncoding('utf8')
    // One request per connection.
    const answer = async (raw: string) => {
      let id: unknown = null
      const send = (body: { result: unknown } | { error: { code: number; message: string } }) => JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n'
      try {
        const frame = JSON.parse(raw); id = frame.id
        if (frame.jsonrpc !== '2.0' || frame.v !== 1 || typeof id !== 'string' || id.length > 100 || typeof frame.method !== 'string' || frame.method.length > 80) throw new Error('Invalid RPC frame')
        if (frame.method === 'describe') {
          // Public diagnostics only: never list sessions or tokens, and never grant access to other RPCs.
          let sessionKnown = false
          try { options.registry.authenticate(frame.auth); sessionKnown = true } catch { /* Prior app generation. */ }
          socket.end(send({ result: {
            instance: options.describe?.instance ?? options.pipe.split('stcore-').at(-1), pid: process.pid,
            version: options.describe?.version ?? 'unknown', uptime: process.uptime(), sessionKnown
          } }))
          return
        }
        // Only a conversation of the engine authenticates (engine-access.ts), and its credential only reaches its allowlist.
        const session = options.registry.authenticate(frame.auth)
        if (!ENGINE_METHODS.has(frame.method)) throw new Error('Unknown RPC method')
        if (frame.method === 'portal.command' || frame.method === 'component.act') socket.setTimeout(20000, () => socket.destroy())
        const result = await options.handler(session, frame.method, frame.params)
        if (socket.destroyed) return
        const response = send({ result: result ?? null })
        const responseLimit = frame.method === 'portal.command' && frame.params?.operation?.command === 'screenshot' ? PORTAL_RESPONSE_LIMIT : frame.method === 'component.read' ? COMPONENT_READ_FRAME_LIMIT : MAX_FRAME
        if (Buffer.byteLength(response) > responseLimit) throw new Error('Response too large')
        socket.end(response)
      } catch (error) { socket.end(send({ error: { code: -32000, message: error instanceof Error ? error.message : 'RPC failed' } })) }
    }
    let buffer = '', handled = false
    socket.on('data', (chunk: string) => {
      if (handled) return
      buffer += chunk
      if (Buffer.byteLength(buffer) > MAX_FRAME) { socket.destroy(); return }
      const end = buffer.indexOf('\n')
      if (end >= 0) { handled = true; void answer(buffer.slice(0, end)) }
    })
  })
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted()
    try {
      await new Promise<void>((resolve, reject) => {
        const failed = (error: Error) => { server.off('listening', listening); reject(error) }
        const listening = () => { server.off('error', failed); resolve() }
        server.once('error', failed); server.once('listening', listening); server.listen(options.pipe)
      })
      options.onBindError?.(null)
      break
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EADDRINUSE') throw error
      const message = `bind attempt ${attempt}: ${options.pipe} occupied; retrying in 2 s (${code})`
      console.error(`[stcore pipe] ${message}`)
      options.onBindError?.(message)
      await delay(2000, undefined, { signal: options.signal })
    }
  }
  let aclError: string | null = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { await options.applyAcl(); aclError = null; break }
    catch (error) {
      aclError = String(error instanceof Error ? error.message : error)
      console.error(`[stcore pipe] sandbox ACL attempt ${attempt}/3 failed: ${aclError}`)
    }
  }
  // Keep the OS-default pipe permissions and RPC authentication. Only sandbox access is degraded.
  ready = true
  if (aclError) console.error('[stcore pipe] running degraded: sandbox ACL unavailable')
  return { degraded: aclError, close: async () => { ready = false; for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
