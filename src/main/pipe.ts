import { createServer, type Socket } from 'node:net'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { MAX_FRAME } from '../cli/client'
import { PORTAL_RESPONSE_LIMIT } from '../../packages/protocol/portal'
import { COMPONENT_READ_FRAME_LIMIT } from '../../packages/protocol/components'
import type { ManagedSession, SessionRegistry } from './session-registry'
import type { Invocations, InvocationConnection } from './invocations'
import { ENGINE_METHODS } from './engine-access'
export function instancePipe(instance: string) {
  if (!/^[\w-]{1,32}$/.test(instance)) throw new Error('Invalid instance')
  return `\\\\.\\pipe\\stcore-${instance}`
}
export function applySandboxAcl(pipe: string, helper: string): Promise<string> {
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PipePath', pipe], { windowsHide: true, timeout: 15000, maxBuffer: 16384 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())))
}
export async function startPipe(options: { pipe: string; registry: SessionRegistry; handler: (session: ManagedSession, method: string, params: unknown) => unknown|Promise<unknown>; applyAcl: () => Promise<unknown>; invocations?: Invocations; signal?: AbortSignal; onBindError?(error: string | null): void; describe?: { instance: string; version: string } }) {
  let ready = false
  const sockets = new Set<Socket>()
  const lifecycles = new Map<Socket, InvocationConnection>()
  const server = createServer(socket => {
    if (sockets.size >= 64) { socket.destroy(); return }
    let prepareDeadline: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => { clearTimeout(prepareDeadline); lifecycles.get(socket)?.close(); lifecycles.delete(socket) }
    sockets.add(socket); socket.once('close', () => { cleanup(); sockets.delete(socket) }); socket.on('end', cleanup); socket.on('error', cleanup); socket.setTimeout(4000, () => socket.destroy())
    // The ACL helper itself connects before the server accepts RPC traffic.
    if (!ready) { socket.on('data', () => socket.destroy()); return }
    socket.setEncoding('utf8'); let buffer = '', processing = false, handled = false
    const processFrames = async () => {
      if(processing || handled)return
      processing = true
      try { while(!socket.destroyed && !handled) {
        const end = buffer.indexOf('\n'); if(end < 0)break
        const raw = buffer.slice(0,end); buffer = buffer.slice(end+1)
        if(Buffer.byteLength(raw)>MAX_FRAME){cleanup();socket.destroy();break}
        let id: unknown = null
        try {
          const frame = JSON.parse(raw); id = frame.id
          if (frame.jsonrpc !== '2.0' || frame.v !== 1 || typeof id !== 'string' || id.length > 100 || typeof frame.method !== 'string' || frame.method.length > 80) throw new Error('Invalid RPC frame')
          if (frame.method === 'describe') {
            // Public diagnostics only: never list sessions or tokens, and never grant access to other RPCs.
            let sessionKnown = false
            try { options.registry.authenticate(frame.auth); sessionKnown = true } catch { /* Prior app generation. */ }
            handled = true
            socket.end(JSON.stringify({ jsonrpc: '2.0', id, result: {
              instance: options.describe?.instance ?? options.pipe.split('stcore-').at(-1), pid: process.pid,
              version: options.describe?.version ?? 'unknown', uptime: process.uptime(), sessionKnown
            } }) + '\n')
            break
          }
          let session: ManagedSession
          try { session = options.registry.authenticate(frame.auth) }
          catch (error) {
            if (frame.method === 'hook.event') options.registry.hookAuthFailed(frame.auth)
            throw error
          }
          // A conversation's credential (engine-access.ts) only reaches its allowlist: never the invocation lifecycle below.
          if (session.engineConversation && !ENGINE_METHODS.has(frame.method)) throw new Error('Unknown RPC method')
          options.registry.pipeConnected(session.id)
          if (frame.method === 'portal.command' || frame.method === 'component.act') socket.setTimeout(20000, () => socket.destroy())
          let lifecycle = lifecycles.get(socket)
          if (!lifecycle && frame.method.startsWith('invocation.') && options.invocations) {
            lifecycle = options.invocations.connection(); lifecycles.set(socket,lifecycle)
            // Preparation is bounded separately; a successful reservation has no idle timeout.
            socket.setTimeout(0)
            prepareDeadline = setTimeout(() => { cleanup(); socket.destroy() },30000)
          }
          const result = lifecycle ? await lifecycle.rpc(session,frame.method,frame.params) : await options.handler(session,frame.method,frame.params)
          clearTimeout(prepareDeadline); prepareDeadline = undefined
          if(socket.destroyed)break
          const response = JSON.stringify({ jsonrpc: '2.0', id, result: result ?? null }) + '\n'
          const responseLimit = frame.method === 'portal.command' && frame.params?.operation?.command === 'screenshot' ? PORTAL_RESPONSE_LIMIT : frame.method === 'component.read' ? COMPONENT_READ_FRAME_LIMIT : MAX_FRAME
          if (Buffer.byteLength(response) > responseLimit) throw new Error('Response too large')
          if(lifecycle) { socket.setTimeout(0); socket.write(response) }
          else { handled = true; socket.end(response) }
        } catch (error) {
          handled = true; cleanup()
          socket.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : 'RPC failed' } }) + '\n')
        }
      } } finally { processing = false }
    }
    socket.on('data', (chunk: string) => {
      if (handled) return
      buffer += chunk
      // Also bound pipelined frames waiting behind a pending preparation.
      if(Buffer.byteLength(buffer)>MAX_FRAME){cleanup();socket.destroy();return}
      void processFrames()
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
  return { degraded: aclError, close: async () => { ready = false; for (const [socket,lifecycle] of lifecycles){lifecycle.close();socket.destroy()}; for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
