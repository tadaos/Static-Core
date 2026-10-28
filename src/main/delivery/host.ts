import { createHash, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { DeliveryBinding } from '../../../packages/protocol/delivery'
import type { Inspection } from '../terminals'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen, PasteEvidence } from './adapter'
import { AutoResumeReadinessReason, type AutoResumeReadyResult } from '../../../packages/protocol/auto-resume'
import { abortableResumeStep } from '../resume/abortable'
import { ScreenReplyObserver } from './screen-reply'

export type LaunchBaseline = { promptRevision: number; promptSeq: number }
export type HostAttempt = {
  binding: DeliveryBinding
  requestId: string
  envelope: string
  signal: AbortSignal
  launch: LaunchBaseline
  hooks: boolean
  shellPromptGuard?: boolean
  unverifiedEnter?(): void
  // Synchronous checks of identity, lifecycle, permissions, pause and persistent blockers.
  eligible(): string | null
  isConfirmed?(): boolean
  // These are durable operations. A failure must prevent the corresponding PTY write.
  prepare(): void
  written(): void
  confirmed(input: ConfirmationInput): void
  unknown(reason: string): void
}
export type HostResult = { state: 'not_ready' | 'confirmed' | 'unknown' | 'failed'; reason?: string }
export type HostDependencies = {
  resolveResume?(binding: DeliveryBinding): { binding: DeliveryBinding; adapter: DeliveryAdapter | null; launch: LaunchBaseline; shellPromptGuard?: boolean; state?: 'not_started' } | undefined
  inspect(id: string, options: { styled: number[] }): Promise<Inspection>
  write(id: string, data: string): void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  pollMs?: number
  quietMs?: number
  // Called once when an attempt that may have written ends uncertain, with the last screen it saw.
  capture?(entry: { requestId: string; preset: string; reason: string; envelope: string; screen: DeliveryScreen }): void
  // How long the target must have written nothing before a paste (D41).
  outputQuietMs?: number
  pasteTimeoutMs?: number
  confirmationTimeoutMs?: number
}
type Running = { input: HostAttempt; adapter: DeliveryAdapter; context: AttemptContext; confirmed: boolean; wrote: boolean }

export function deliveryScreen(screen: Inspection, parsedAt: number, lastTypedAt: number | null): DeliveryScreen {
  return {
    ...screen,
    parsedAt,
    lastTypedAt,
    styled: (screen.styled ?? []).map(row => ({ row: row.row, cells: row.runs }))
  }
}

// One shared host owns serialization, guards and writes for every provider. Adapters never own PTYs.
export class DeliveryHost {
  private cards = new Set<string>()
  private running = new Map<string, Running>()
  private typing = new Map<string, { revision: number; at: number | null }>()
  private replies = new Map<string, { agentId: string; observer: ScreenReplyObserver }>()
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  private pollMs: number
  constructor(private deps: HostDependencies) {
    this.now = deps.now ?? (() => performance.now())
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    this.pollMs = Math.max(1, deps.pollMs ?? 150)
  }

  // Call only after authenticating the root hook and confirming SessionStart/provider identity.
  // Dispatcher also persists late exact hooks after the attempt has timed out.
  confirm(evidence: ConfirmationInput): boolean {
    if (evidence.kind !== 'hook') return false
    const active = this.running.get(evidence.agentId)
    // Permission/pause/lifecycle changes stop future writes, not proof of a past delivery.
    if (!active?.wrote) return false
    if (!active.adapter.confirm(evidence, active.context).ok) return false
    try {
      active.input.confirmed(evidence)
    } catch {
      return false
    }
    active.confirmed = true
    const observer = new ScreenReplyObserver()
    observer.observe(active.adapter.preset, active.context.baseline)
    this.replies.set(active.input.requestId, { agentId: active.input.binding.agentId, observer })
    return true
  }

  forget(agentId: string): void {
    for (const [id, entry] of this.replies) if (entry.agentId === agentId) this.replies.delete(id)
    for (const key of this.typing.keys()) {
      if (key.startsWith(agentId + ':')) this.typing.delete(key)
    }
  }

  async observeReply(input: { requestId: string; binding: DeliveryBinding; launch: LaunchBaseline; shellPromptGuard?: boolean; preset: string; signal: AbortSignal; eligible(): boolean; stopped(reason: 'human_input' | 'target_exited' | 'shell_prompt_changed'): void }): Promise<string | null> {
    if (input.signal.aborted || !input.eligible()) return null
    let entry = this.replies.get(input.requestId)
    if (!entry) {
      for (const [id, old] of this.replies) if (old.agentId === input.binding.agentId) this.replies.delete(id)
      entry = { agentId: input.binding.agentId, observer: new ScreenReplyObserver() }
      this.replies.set(input.requestId, entry)
    }
    const screen = await this.inspect(input, AbortSignal.any([input.signal, AbortSignal.timeout(2000)]))
    const shellChanged = input.shellPromptGuard && (screen.promptRevision !== input.launch.promptRevision || screen.promptSeq !== input.launch.promptSeq)
    if (input.signal.aborted || !input.eligible() || screen.exited || shellChanged) {
      this.replies.delete(input.requestId)
      if (screen.exited || shellChanged) input.stopped(screen.exited ? 'target_exited' : 'shell_prompt_changed')
      return null
    }
    const result = entry.observer.observe(input.preset, screen)
    if (entry.observer.interrupted) {
      this.replies.delete(input.requestId)
      input.stopped('human_input')
    }
    if (result !== null) this.replies.delete(input.requestId)
    return result
  }

  private async inspect(input: Pick<HostAttempt, 'binding'>, signal?: AbortSignal): Promise<DeliveryScreen> {
    // Request every viewport row: a popup need not overlap the composer itself.
    const read = (styled: number[]) => signal ? abortableResumeStep(signal, () => this.deps.inspect(input.binding.agentId, { styled })) : this.deps.inspect(input.binding.agentId, { styled })
    const size = await read([])
    const raw = await read(Array.from({ length: size.rows }, (_, i) => i))
    signal?.throwIfAborted()
    if (raw.generation !== input.binding.generation) throw new Error('generation_changed')
    if (raw.rows !== size.rows || raw.cols !== size.cols) throw new Error('geometry_changed')
    const key = `${input.binding.agentId}:${input.binding.generation}`
    const before = this.typing.get(key)
    // Inspection has no typing timestamp: first observing prior typing conservatively
    // starts a full quiet window. Focus reports do not advance this revision.
    const at = !before ? (raw.humanInputRevision ? this.now() : null) :
      before.revision === raw.humanInputRevision ? before.at : this.now()
    this.typing.set(key, { revision: raw.humanInputRevision, at })
    return deliveryScreen(raw, this.now(), at)
  }

  async observeResumeReady(binding: DeliveryBinding, signal: AbortSignal, onReadiness?: (reason: AutoResumeReadinessReason | null) => void): Promise<AutoResumeReadyResult> {
    const same = (other: DeliveryBinding) => other.workspaceId === binding.workspaceId && other.nodeId === binding.nodeId && other.cardId === binding.cardId && other.agentId === binding.agentId && other.generation === binding.generation
    let previous: DeliveryScreen | undefined
    let initial: LaunchBaseline | undefined
    let readinessReason: AutoResumeReadinessReason | null = null
    const observe = (reason: AutoResumeReadinessReason | null) => {
      if (reason === readinessReason) return
      readinessReason = reason
      onReadiness?.(reason)
    }
    const sleep = () => abortableResumeStep(signal, () => this.sleep(Math.max(150, this.pollMs)))
    try {
      while (!signal.aborted) {
        const resolved = this.deps.resolveResume?.(binding)
        if (!resolved || !same(resolved.binding)) return { ready: false, reason: 'generation_changed', detailCode: null }
        if (resolved.state === 'not_started') {
          previous = undefined
          observe('not_started')
          await sleep()
          continue
        }
        if (!resolved.adapter) return { ready: false, reason: 'detector_unavailable', detailCode: 'adapter_absent' }
        initial ??= { ...resolved.launch }
        if (initial.promptRevision !== resolved.launch.promptRevision || initial.promptSeq !== resolved.launch.promptSeq) return { ready: false, reason: 'generation_changed', detailCode: null }
        let screen: DeliveryScreen
        try {
          // Preserve the last detector reason during a later pending read; the initial read has its own code.
          if (!readinessReason) observe('inspect_pending')
          screen = await this.inspect({ binding }, signal)
        } catch {
          if (signal.aborted) break
          return { ready: false, reason: 'generation_changed', detailCode: null }
        }
        if (signal.aborted) break
        // Re-resolve after the asynchronous inspection; a replacement must never inherit readiness.
        const current = this.deps.resolveResume?.(binding)
        if (current && same(current.binding) && current.state === 'not_started') {
          previous = undefined
          observe('not_started')
          await sleep()
          continue
        }
        if (!current || !same(current.binding) || current.adapter !== resolved.adapter || current.launch.promptRevision !== initial.promptRevision || current.launch.promptSeq !== initial.promptSeq) return { ready: false, reason: 'generation_changed', detailCode: null }
        if (screen.seq < initial.promptSeq) return { ready: false, reason: 'generation_changed', detailCode: null }
        if (screen.exited) return { ready: false, reason: 'target_exited', detailCode: null }
        if (resolved.shellPromptGuard && (screen.promptRevision !== initial.promptRevision || screen.promptSeq !== initial.promptSeq)) return { ready: false, reason: 'generation_changed', detailCode: null }
        const verdict = resolved.adapter.ready(screen)
        const styles = screen.styled.length === screen.rows && new Set(screen.styled.map(row => row.row)).size === screen.rows
        if (verdict.reason === 'hooks_review') {
          observe('hooks_review')
          return { ready: false, reason: null, detailCode: null, readinessReason }
        }
        const ready = styles && verdict.ready
        if (ready && previous && screen.humanInputRevision === previous.humanInputRevision && screen.seq >= previous.seq && screen.cols === previous.cols && screen.rows === previous.rows && screen.altScreen === previous.altScreen && screen.cursor.x === previous.cursor.x && screen.cursor.y === previous.cursor.y && JSON.stringify(screen.styled) === JSON.stringify(previous.styled)) {
          observe(null)
          return { ready: true, reason: null, detailCode: null }
        }
        const closed = AutoResumeReadinessReason.safeParse(verdict.reason)
        observe(!styles ? 'styles_unavailable' : ready ? 'screen_unstable' : closed.success ? closed.data : resolved.adapter.preset === 'claude' ? 'claude_layout_unrecognized' : 'readiness_unrecognized')
        previous = ready ? screen : undefined
        await sleep()
      }
    } catch (error) {
      if (!signal.aborted) throw error
    }
    const reason = signal.reason === 'shutdown' ? 'shutdown' : signal.reason === 'timeout' || signal.reason?.name === 'TimeoutError' ? 'timeout' : 'superseded'
    return { ready: false, reason, detailCode: null, ...(readinessReason ? { readinessReason } : {}) }
  }

  private guard(input: HostAttempt, screen: DeliveryScreen, baseline?: DeliveryScreen): string | null {
    if (input.signal.aborted) return 'cancelled'
    const ineligible = input.eligible()
    if (ineligible) return ineligible
    if (screen.exited) return 'target_exited'
    if (input.shellPromptGuard && (screen.promptRevision !== input.launch.promptRevision || screen.promptSeq !== input.launch.promptSeq)) return 'shell_prompt_changed'
    if (!screen.bracketedPaste) return 'no_bracketed_paste'
    if (screen.styled.length !== screen.rows || new Set(screen.styled.map(row => row.row)).size !== screen.rows) return 'styles_unavailable'
    if (screen.lastTypedAt !== null && this.now() - screen.lastTypedAt < (this.deps.quietMs ?? 15000)) return 'human_control'
    if (baseline) {
      if (screen.humanInputRevision !== baseline.humanInputRevision) return 'human_input'
      if (screen.cols !== baseline.cols || screen.rows !== baseline.rows || screen.altScreen !== baseline.altScreen) return 'geometry_changed'
      if (screen.seq < baseline.seq) return 'screen_rewound'
    }
    return null
  }

  async attempt(adapter: DeliveryAdapter, input: HostAttempt): Promise<HostResult> {
    const card = input.binding.cardId
    if (this.cards.has(card)) return { state: 'not_ready', reason: 'card_busy' }
    if (!input.envelope || Buffer.byteLength(input.envelope) > 65536 || /[\x00-\x09\x0b-\x1f\x7f]/.test(input.envelope)) {
      return { state: 'failed', reason: 'unsafe_envelope' }
    }
    this.cards.add(card)
    let wrote = false
    let prepared = false
    let entered = false
    let unverified = false
    let active: Running | undefined
    // The last screen this attempt saw, handed to capture when the attempt ends uncertain: each such end becomes a
    // real screen to diagnose and to keep as a fixture, instead of a guess from the renderer's view (D41).
    let seen: DeliveryScreen | undefined
    const look = async () => (seen = await this.inspect(input))
    const uncertain = (reason: string): HostResult => {
      if (active?.confirmed || input.isConfirmed?.()) return { state: 'confirmed' }
      if (seen) try { this.deps.capture?.({ requestId: input.requestId, preset: adapter.preset, reason, envelope: input.envelope, screen: seen }) } catch { /* diagnostics never change the outcome */ }
      try {
        input.unknown(reason)
      } catch {
        // A durable attempting/attempted intent remains recoverable as unknown at boot.
        return { state: 'unknown', reason: 'unknown_not_recorded' }
      }
      return { state: 'unknown', reason }
    }
    try {
      const first = await look()
      let reason = this.guard(input, first)
      const initial = adapter.ready(first)
      if (reason || (!initial.ready && initial.reason !== 'idle-not-positively-recognized')) return { state: 'not_ready', reason: reason ?? initial.reason ?? 'not_ready' }
      await this.sleep(Math.max(150, this.pollMs))
      const second = await look()
      reason = this.guard(input, second, first)
      if (reason) return { state: 'not_ready', reason }
      if (!adapter.ready(second).ready) return { state: 'not_ready', reason: adapter.ready(second).reason ?? 'not_ready' }
      if (second.cursor.x !== first.cursor.x || second.cursor.y !== first.cursor.y || JSON.stringify(second.styled) !== JSON.stringify(first.styled)) {
        return { state: 'not_ready', reason: 'screen_unstable' }
      }
      // A working agent redraws all the time (its timer, its spinner); an idle one writes nothing. Two equal samples
      // can still fall between a turn's redraws (D41, live test 2026-10-28: a paste landed in Codex mid-turn).
      if (second.lastOutputAt != null && this.now() - second.lastOutputAt < (this.deps.outputQuietMs ?? 1000)) {
        return { state: 'not_ready', reason: 'output_active' }
      }
      let latest = second
      let pasteEvidence: PasteEvidence | undefined
      let writeWindow: 'paste' | 'enter' | null = null
      const context: AttemptContext = {
        binding: input.binding,
        requestId: input.requestId,
        attemptId: randomUUID(),
        envelope: input.envelope,
        envelopeHash: createHash('sha256').update(input.envelope).digest('hex'),
        signal: input.signal,
        baseline: second,
        humanInputRevision: second.humanInputRevision,
        hooks: input.hooks,
        writePaste: text => {
          if (writeWindow !== 'paste' || wrote || text !== input.envelope) throw new Error('invalid_paste')
          const stop = this.guard(input, latest, second)
          if (stop) throw new Error(stop)
          if (!adapter.ready(latest).ready) throw new Error('not_ready')
          input.prepare()
          prepared = true
          // A cancelled synchronous persistence callback cannot authorize a write.
          const changed = this.guard(input, latest, second)
          if (changed) throw new Error(changed)
          wrote = true
          active!.wrote = true
          try {
            input.written()
          } catch {
            // The durable write intent may have committed before persistence threw.
            // No PTY write occurred, but preserve uncertainty without exposing DB errors.
            throw new Error('persist_failed_before_write')
          }
          this.deps.write(input.binding.agentId, '\x1b[200~' + text + '\x1b[201~')
        },
        writeEnter: () => {
          const stop = this.guard(input, latest, second)
          if (stop) throw new Error(stop)
          if (writeWindow !== 'enter' || active?.confirmed || !wrote || entered || !pasteEvidence?.ok) throw new Error('enter_without_proof')
          const proof = unverified ? adapter.verifyPrefix?.(latest, context) : adapter.verify(latest, context)
          if (!proof?.ok || proof.proof !== pasteEvidence.proof) throw new Error('paste_changed')
          if (unverified) {
            input.unverifiedEnter?.()
            const changed = this.guard(input, latest, second)
            if (changed) throw new Error(changed)
          }
          entered = true
          this.deps.write(input.binding.agentId, '\r')
        }
      }
      active = { input, adapter, context, confirmed: false, wrote: false }
      this.running.set(input.binding.agentId, active)
      // No asynchronous adapter continuation may write using an old inspection.
      writeWindow = 'paste'
      const paste = adapter.paste(context)
      writeWindow = null
      await paste
      if (!wrote) throw new Error('adapter_did_not_paste')
      const pasteDeadline = this.now() + (this.deps.pasteTimeoutMs ?? 3000)
      while (this.now() < pasteDeadline) {
        if (active.confirmed) return { state: 'confirmed' }
        await this.sleep(this.pollMs)
        if (active.confirmed) return { state: 'confirmed' }
        latest = await look()
        reason = this.guard(input, latest, second)
        if (reason) return uncertain(reason)
        pasteEvidence = adapter.verify(latest, context)
        if (pasteEvidence.ok) break
      }
      if (!pasteEvidence?.ok) {
        pasteEvidence = adapter.verifyPrefix?.(latest, context)
        if (!pasteEvidence?.ok) return uncertain('paste_not_verified')
        unverified = true
      }
      latest = await look()
      if (active.confirmed) return { state: 'confirmed' }
      reason = this.guard(input, latest, second)
      if (reason) return uncertain(reason)
      pasteEvidence = unverified ? adapter.verifyPrefix?.(latest, context) : adapter.verify(latest, context)
      if (!pasteEvidence?.ok) return uncertain('paste_changed_before_enter')
      const beforeEnter = latest
      writeWindow = 'enter'
      const submit = adapter.submit(context)
      writeWindow = null
      await submit
      if (!entered) return uncertain('adapter_did_not_submit')
      const deadline = this.now() + (this.deps.confirmationTimeoutMs ?? 10000)
      while (this.now() < deadline) {
        if (active.confirmed) return { state: 'confirmed' }
        await this.sleep(this.pollMs)
        if (active.confirmed) return { state: 'confirmed' }
        latest = await look()
        reason = this.guard(input, latest, second)
        if (reason) return uncertain(reason)
        if (pasteEvidence.ok) {
          const evidence: ConfirmationInput = { kind: 'screen', beforeEnter, afterEnter: latest }
          if (adapter.confirm(evidence, context).ok) {
            input.confirmed(evidence)
            active.confirmed = true
            const observer = new ScreenReplyObserver()
            observer.observe(adapter.preset, latest)
            this.replies.set(input.requestId, { agentId: input.binding.agentId, observer })
            return { state: 'confirmed', ...(unverified ? {reason:'paste_unverified_enter'} : {}) }
          }
        }
      }
      return uncertain(unverified ? 'paste_unverified_enter' : 'confirmation_timeout')
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'delivery_error'
      if (active?.confirmed) return { state: 'confirmed' }
      if (wrote) return uncertain(reason)
      // Prepared but not written is safe to defer; the dispatcher restores queued durably.
      return { state: 'not_ready', reason: prepared ? 'prepared_without_write:' + reason : reason }
    } finally {
      this.cards.delete(card)
      if (this.running.get(input.binding.agentId) === active) this.running.delete(input.binding.agentId)
    }
  }
}
