import { z } from 'zod'
import { InvocationReserveSchema, InvocationReserveResultSchema, InvocationStartedSchema, InvocationEndedSchema, type InvocationInput, type InvocationLaunch } from '../../packages/protocol/invocations'
import type { ManagedSession, SessionRegistry } from './session-registry'

export type PreparedInvocation = {
  launch: InvocationLaunch; providerId?: string; role?: ManagedSession['role']; workRoot?: string; release: () => void
}
export type PrepareInvocation = (context: { shell: ManagedSession; invocation: ManagedSession; input: InvocationInput }) => PreparedInvocation | Promise<PreparedInvocation>
type Entry = { shell: ManagedSession; generation: number; invocation: ManagedSession; release?: () => void; ended: boolean; pid?: number }
export type InvocationConnection = { rpc: (shell: ManagedSession, method: string, input: unknown) => Promise<unknown>; close: () => void }

export class Invocations {
  private closing = false
  private entries = new Set<Entry>()
  private unsubscribe: () => void
  constructor(readonly registry: SessionRegistry, private requests: { targetExited(id: string): unknown }, private prepare: PrepareInvocation) {
    this.unsubscribe = registry.onRevoke(id => {
      for (const entry of this.entries) if (entry.shell.id === id || entry.invocation.id === id) this.finish(entry)
    })
  }
  private finish(entry: Entry) {
    if (entry.ended) return
    entry.ended = true
    this.entries.delete(entry)
    // Invalidate eligibility and credentials before releasing the shell's slot/resources.
    this.registry.revoke(entry.invocation.id)
    // Cleanup failures must never escape socket callbacks or prevent other entries closing.
    try { this.requests.targetExited(entry.invocation.id) } catch { /* Database may already be unavailable. */ }
    const release = entry.release; entry.release = undefined
    try { release?.() } catch { /* A child may still hold a prepared file open. */ }
  }
  connection(): InvocationConnection {
    let alive = true, entry: Entry | undefined
    return {
      close: () => { alive = false; if (entry) this.finish(entry) },
      rpc: async (shell, method, input) => {
        if (!alive) throw new Error('invocation_owner: connection closed')
        if (method === 'invocation.reserve') {
          if (this.closing) throw new Error('shutting_down: no new agents')
          if (entry) throw new Error('invocation_state: connection already reserved')
          const parsed = InvocationReserveSchema.safeParse(input)
          if (!parsed.success) throw new Error('invocation_invalid: invalid reservation')
          if (!shell.active || shell.provider !== 'pwsh') throw new Error('shell_ending: shell unavailable')
          const invocation = this.registry.reserveInvocation(shell.id, parsed.data.provider, parsed.data.cwd)
          entry = { shell, generation: shell.generation, invocation, ended: false }
          this.entries.add(entry)
          const current = entry
          let prepared: PreparedInvocation | undefined
          try {
            prepared = await this.prepare({ shell, invocation, input: parsed.data })
            if (!alive || current.ended || !shell.active || shell.generation !== current.generation || this.closing) throw new Error(this.closing ? 'shutting_down: preparation cancelled' : 'shell_ending: preparation cancelled')
            if (prepared.providerId !== undefined) invocation.providerId = z.string().uuid().parse(prepared.providerId)
            invocation.role = prepared.role
            invocation.workRoot = prepared.workRoot
            invocation.version = prepared.launch.version
            const files = prepared.launch.preparedFiles.filter(file => /(?:^|[\\/])settings\.json$/.test(file))
            const inline = prepared.launch.args.some(arg => /^hooks\.SessionStart=/.test(arg))
            this.registry.hookConfiguration(invocation.id, { source: files.length ? 'file' : inline ? 'argv' : 'none', files })
            const result = InvocationReserveResultSchema.parse({ invocationId: invocation.id, generation: invocation.generation, token: invocation.token, launch: prepared.launch })
            current.release = prepared.release
            this.registry.invocationPrepared(invocation.id)
            return result
          } catch (error) {
            this.finish(current)
            try { prepared?.release() } catch { /* Preserve the classified error, never expose file paths. */ }
            if (error instanceof Error && /^(invocation_conflict|shutting_down|shell_ending):/.test(error.message)) throw error
            throw new Error('invocation_prepare: could not prepare agent')
          }
        }
        const schema = method === 'invocation.started' ? InvocationStartedSchema : method === 'invocation.ended' ? InvocationEndedSchema : undefined
        if (!schema) throw new Error('invocation_state: lifecycle method required')
        const parsed = schema.safeParse(input)
        if (!parsed.success) throw new Error('invocation_invalid: invalid lifecycle payload')
        if (!entry || entry.shell !== shell || entry.generation !== shell.generation || parsed.data.invocationId !== entry.invocation.id) throw new Error('invocation_owner: reservation belongs to another connection')
        if (method === 'invocation.ended') { this.finish(entry); return { accepted: true } }
        const { pid } = InvocationStartedSchema.parse(parsed.data)
        if (entry.ended || (entry.pid !== undefined && entry.pid !== pid)) throw new Error('invocation_state: agent already ended or different PID')
        entry.pid = pid
        this.registry.invocationStarted(entry.invocation.id)
        entry.invocation.invocationState = 'running'
        return { accepted: true }
      },
    }
  }
  endShell(shellId: string) { for (const entry of this.entries) if (entry.shell.id === shellId) this.finish(entry) }
  close() { this.closing = true; for (const entry of [...this.entries]) this.finish(entry); this.unsubscribe() }
}
