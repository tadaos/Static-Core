import { createConnection, type Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import { MAX_FRAME, decodeResponse, type Credentials } from './client'
import { RpcTransportError } from './errors'

// Lifecycle deliberately has no .NET one-shot fallback and never retries a reservation.
export class InvocationClient {
  private pending?: { id: string; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
  private buffer = ''
  private dead = false
  private intentional = false
  onDisconnect: (() => void) | undefined
  private constructor(private socket: Socket, private credentials: Credentials) {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      this.buffer += chunk
      if (Buffer.byteLength(this.buffer) > MAX_FRAME) { this.fail(new RpcTransportError('Lifecycle response too large', true)); return }
      const end = this.buffer.indexOf('\n'); if (end < 0) return
      const pending = this.pending
      if (!pending || end !== this.buffer.length - 1) { this.fail(new RpcTransportError('Unexpected lifecycle response', true)); return }
      const raw = this.buffer; this.buffer = ''; this.pending = undefined; clearTimeout(pending.timer)
      try { pending.resolve(decodeResponse(raw, pending.id)) } catch (error) { pending.reject(error as Error); this.close() }
    })
    socket.on('error', error => this.fail(new RpcTransportError(error.message, !!this.pending)))
    socket.on('end', () => this.fail(new RpcTransportError('Lifecycle connection closed', !!this.pending)))
    socket.on('close', () => this.fail(new RpcTransportError('Lifecycle connection closed', !!this.pending)))
  }
  static async connect(credentials: Credentials, timeoutMs = 3000) {
    const socket = createConnection(credentials.pipe), client = new InvocationClient(socket, credentials)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); socket.destroy(); reject(new RpcTransportError('Could not connect to staticCore; nothing was sent', false)) }, timeoutMs)
      const cleanup = () => { clearTimeout(timer); socket.off('connect', connected); socket.off('error', failed) }
      const connected = () => { cleanup(); resolve() }
      const failed = (error: Error) => { cleanup(); reject(new RpcTransportError(error.message, false)) }
      socket.once('connect', connected); socket.once('error', failed)
    })
    return client
  }
  private fail(error: Error) {
    if (this.dead) return
    this.dead = true
    const pending = this.pending; this.pending = undefined
    if (pending) { clearTimeout(pending.timer); pending.reject(error) }
    this.socket.destroy()
    if (!this.intentional) this.onDisconnect?.()
  }
  rpc<T>(method: string, params: unknown, timeoutMs = 3000): Promise<T> {
    if (this.dead || this.socket.destroyed) return Promise.reject(new RpcTransportError('Lifecycle connection closed', false))
    if (this.pending) return Promise.reject(new Error('Lifecycle request already pending'))
    const id = randomUUID(), frame = JSON.stringify({ jsonrpc: '2.0', v: 1, id, auth: this.credentials, method, params }) + '\n'
    if (Buffer.byteLength(frame) > MAX_FRAME) return Promise.reject(new RpcTransportError('Lifecycle frame too large', false))
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new RpcTransportError('Lifecycle deadline; agent will not be relaunched', true)), timeoutMs)
      this.pending = { id, resolve: value => resolve(value as T), reject, timer }
      this.socket.write(frame)
    })
  }
  close() { this.intentional = true; this.fail(new RpcTransportError('Lifecycle client closed', !!this.pending)) }
  get closed() { return this.dead || this.socket.destroyed }
}
