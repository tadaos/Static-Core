import { createHash, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { DeliveryBinding } from '../../../packages/protocol/delivery'
import type { Inspection } from '../terminals'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen, PasteEvidence } from './adapter'
import { AutoResumeReadinessReason, type AutoResumeReadyResult } from '../../../packages/protocol/auto-resume'
import { abortableResumeStep } from '../resume/abortable'
import { REPLY_ROWS, ScreenReplyObserver, replyFrom, replyStart, type ReplyWaiting } from './screen-reply'
import { AGENT_SETTLE, settled } from './settle'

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
  // D53: whether an earlier request whose paste ended uncertain is still open (unknown, unresolved), so that its text,
  // once shown exactly, may still get its Enter.
  stillUncertain?(requestId: string): boolean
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
  inspect(id: string, options: { styled: number[]; history?: number }): Promise<Inspection>
  write(id: string, data: string): void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  pollMs?: number
  quietMs?: number
  // Called once when an attempt that may have written ends uncertain, with the last screen it saw.
  capture?(entry: { requestId: string; preset: string; reason: string; envelope: string; screen: DeliveryScreen }): void
  // D61 (settle.ts): how long the target must have written nothing, and its screen hash stayed the same, before a paste.
  outputQuietMs?: number
  stableMs?: number
  pasteTimeoutMs?: number
  confirmationTimeoutMs?: number
  // D53: how long a held agent's composer must stay ready, with no output, before an unseen paste counts as gone.
  settleMs?: number
}
type Running = { input: HostAttempt; adapter: DeliveryAdapter; context: AttemptContext; confirmed: boolean; wrote: boolean }
// D53 (live test 7: Claude 2.1.312 drew a paste after the verdict, Codex 0.164 drew it a row at a time): a paste written
// without Enter whose attempt ended uncertain may still land. Its agent takes no other paste until it is settled.
// entered: the late text was proven exactly and got its Enter. input: A's own attempt, whose guards (its authorization
// and binding, its signal) decide that Enter, never the attempt of the request that finds it.
type Held = { requestId: string; input: HostAttempt; adapter: DeliveryAdapter; context: AttemptContext; since: number; entered: boolean; beforeEnter?: DeliveryScreen }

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
  // envelope: the request's text, whose echo starts its reply (D59).
  private replies = new Map<string, { agentId: string; observer: ScreenReplyObserver; envelope?: string }>()
  private held = new Map<string, Held>()
  private stops = new Map<string, number>()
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
    // D61: its first observation is the next screen read, not the one before the paste (the paste itself is a change).
    const observer = new ScreenReplyObserver()
    this.replies.set(active.input.requestId, { agentId: active.input.binding.agentId, observer, envelope: active.input.envelope })
    return true
  }

  // D61: hooks are only an accelerator. A Stop event settles the agent at once, while its screen stays as it was.
  stop(agentId: string): void { this.stops.set(agentId, this.now()) }
  private isSettled(agentId: string, screen: DeliveryScreen): boolean {
    const times = { quietMs: this.deps.outputQuietMs ?? AGENT_SETTLE.quietMs, stableMs: this.deps.stableMs ?? AGENT_SETTLE.stableMs }
    return settled({ lastOutputAt: screen.lastOutputAt ?? null, hashChangedAt: screen.hashChangedAt }, this.now(), times, this.stops.get(agentId))
  }

  forget(agentId: string): void {
    this.held.delete(agentId)
    this.stops.delete(agentId)
    for (const [id, entry] of this.replies) if (entry.agentId === agentId) this.replies.delete(id)
    for (const key of this.typing.keys()) {
      if (key.startsWith(agentId + ':')) this.typing.delete(key)
    }
  }

  // waiting (D57): called on each observation with whether the turn stopped at a prompt only the user answers.
  // envelope: the request's text, when the caller has it, for an observer recreated after its first one was lost.
  async observeReply(input: { requestId: string; binding: DeliveryBinding; launch: LaunchBaseline; shellPromptGuard?: boolean; preset: string; signal: AbortSignal; eligible(): boolean; stopped(reason: 'human_input' | 'target_exited' | 'shell_prompt_changed'): void; waiting?(reason: ReplyWaiting | null): void; envelope?: string }): Promise<string | null> {
    if (input.signal.aborted || !input.eligible()) return null
    let entry = this.replies.get(input.requestId)
    if (!entry) {
      for (const [id, old] of this.replies) if (old.agentId === input.binding.agentId) this.replies.delete(id)
      // Its first observer was lost (another run of the app): the turn it waits for began long ago.
      entry = { agentId: input.binding.agentId, observer: new ScreenReplyObserver({ started: true }), envelope: input.envelope }
      this.replies.set(input.requestId, entry)
    }
    const screen = await this.inspect(input, AbortSignal.any([input.signal, AbortSignal.timeout(2000)]))
    const shellChanged = input.shellPromptGuard && (screen.promptRevision !== input.launch.promptRevision || screen.promptSeq !== input.launch.promptSeq)
    if (input.signal.aborted || !input.eligible() || screen.exited || shellChanged) {
      this.replies.delete(input.requestId)
      if (screen.exited || shellChanged) input.stopped(screen.exited ? 'target_exited' : 'shell_prompt_changed')
      return null
    }
    const result = entry.observer.observe(input.preset, screen, this.stops.get(input.binding.agentId))
    try { input.waiting?.(entry.observer.waiting) } catch { /* a display hint never changes the observation */ }
    if (entry.observer.interrupted) {
      this.replies.delete(input.requestId)
      input.stopped('human_input')
    }
    if (result === null) return null
    this.replies.delete(input.requestId)
    return entry.envelope ? this.replyText(input, entry.envelope, result) : result
  }

  // D59: the reply from the last echo of the request's text to the screen's end, scrollback included (REPLY_ROWS rows,
  // REPLY_BYTES); the viewport the observer closed on when that echo is not found or the read fails.
  private async replyText(input: { binding: DeliveryBinding; signal: AbortSignal }, envelope: string, viewport: string): Promise<string> {
    try {
      const raw = await abortableResumeStep(AbortSignal.any([input.signal, AbortSignal.timeout(2000)]), () => this.deps.inspect(input.binding.agentId, { styled: [], history: REPLY_ROWS }))
      if (raw.generation !== input.binding.generation || !raw.history) return viewport
      const start = replyStart(raw.history, envelope)
      return start < 0 ? viewport : replyFrom(raw.history, start)
    } catch {
      return viewport
    }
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
        if (verdict.reason === 'hooks_review') {
          observe('hooks_review')
          return { ready: false, reason: null, detailCode: null, readinessReason }
        }
        // D61: ready once nothing blocks the composer and the screen settled (settle.ts), two samples in a row.
        const ready = verdict.ready && this.isSettled(binding.agentId, screen)
        if (ready && previous && screen.humanInputRevision === previous.humanInputRevision && screen.seq >= previous.seq && screen.cols === previous.cols && screen.rows === previous.rows && screen.altScreen === previous.altScreen && screen.cursor.x === previous.cursor.x && screen.cursor.y === previous.cursor.y) {
          observe(null)
          return { ready: true, reason: null, detailCode: null }
        }
        const closed = AutoResumeReadinessReason.safeParse(verdict.reason)
        observe(verdict.ready ? 'screen_unstable' : closed.success ? closed.data : 'modal_or_busy')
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
    if (screen.lastTypedAt !== null && this.now() - screen.lastTypedAt < (this.deps.quietMs ?? 3000)) return 'human_control'
    if (baseline) {
      if (screen.humanInputRevision !== baseline.humanInputRevision) return 'human_input'
      if (screen.cols !== baseline.cols || screen.rows !== baseline.rows || screen.altScreen !== baseline.altScreen) return 'geometry_changed'
      if (screen.seq < baseline.seq) return 'screen_rewound'
    }
    return null
  }

  // D53: a held agent is released only by proof. Its earlier text shown exactly (never an altered one) gets the Enter
  // it missed while that request is still uncertain and A's own guards pass against A's baseline: its authorization and
  // binding, its signal, no human input since A's paste (an edit undone included), same geometry. The hold ends once the
  // composer is ready again; or the composer stays ready with no output for settleMs, the paste never drawn.
  // D56: once the late Enter went in, the screen that shows it taken (the adapter's own confirmation) confirms A itself,
  // so A's reply is observed like any other confirmed request.
  private async settle(hold: Held, input: HostAttempt): Promise<boolean> {
    const screen = await this.inspect(input)
    if (this.guard(input, screen)) return false
    const ready = hold.adapter.ready(screen).ready
    if (!hold.entered && !ready && !this.guard(hold.input, screen, hold.context.baseline) && hold.adapter.verify(screen, hold.context).ok && input.stillUncertain?.(hold.requestId) === true) {
      hold.entered = true
      hold.since = this.now()
      hold.beforeEnter = screen
      this.deps.write(input.binding.agentId, '\r')
      return false
    }
    if (hold.entered && hold.beforeEnter) {
      const evidence: ConfirmationInput = { kind: 'screen', beforeEnter: hold.beforeEnter, afterEnter: screen }
      if (hold.adapter.confirm(evidence, hold.context).ok) {
        try {
          hold.input.confirmed(evidence)
          const observer = new ScreenReplyObserver()
          observer.observe(hold.adapter.preset, screen)
          this.replies.set(hold.requestId, { agentId: input.binding.agentId, observer, envelope: hold.input.envelope })
        } catch { /* A resolved meanwhile: the Enter stays unrecorded, as before */ }
        this.held.delete(input.binding.agentId)
        return true
      }
    }
    if (!ready) return false
    if (!hold.entered && this.now() - Math.max(hold.since, screen.lastOutputAt ?? 0) < (this.deps.settleMs ?? 5000)) return false
    this.held.delete(input.binding.agentId)
    return true
  }

  // D56: the target's pump calls this when it has nothing to paste, so a held paste drawn late gets its Enter (and its
  // request its confirmation) without waiting for another request. A's own attempt supplies every guard.
  async settleHeld(agentId: string): Promise<'none' | 'held' | 'released'> {
    const hold = this.held.get(agentId)
    if (!hold) return 'none'
    const card = hold.input.binding.cardId
    if (this.cards.has(card)) return 'held'
    this.cards.add(card)
    try {
      return await this.settle(hold, hold.input) ? 'released' : 'held'
    } catch {
      return 'held'
    } finally {
      this.cards.delete(card)
    }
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
      // A paste with no Enter may still be drawn (D53): the agent takes no other paste until it settles. So may one
      // whose Enter went in on a prefix only (Codex 0.164, live test 7: the whole text stayed in the composer, unsent).
      if (wrote && (!entered || unverified) && active) this.held.set(input.binding.agentId, { requestId: input.requestId, input, adapter, context: active.context, since: this.now(), entered: false })
      try {
        input.unknown(reason)
      } catch {
        // A durable attempting/attempted intent remains recoverable as unknown at boot.
        return { state: 'unknown', reason: 'unknown_not_recorded' }
      }
      return { state: 'unknown', reason }
    }
    try {
      const hold = this.held.get(input.binding.agentId)
      if (hold && !(await this.settle(hold, input))) return { state: 'not_ready', reason: 'previous_paste_unsettled' }
      const first = await look()
      let reason = this.guard(input, first)
      // D61: the only proof of idle is the screen's own: output quiet and its hash stable (settle.ts), for every agent.
      // A visible blocker (a permission, a picker, folder trust) waits for the user; nothing answers it.
      const initial = adapter.ready(first)
      if (reason || !initial.ready) return { state: 'not_ready', reason: reason ?? initial.reason ?? 'not_ready' }
      if (!this.isSettled(input.binding.agentId, first)) return { state: 'not_ready', reason: 'not_settled' }
      await this.sleep(Math.max(150, this.pollMs))
      const second = await look()
      reason = this.guard(input, second, first)
      if (reason) return { state: 'not_ready', reason }
      if (!adapter.ready(second).ready) return { state: 'not_ready', reason: adapter.ready(second).reason ?? 'not_ready' }
      if (second.cursor.x !== first.cursor.x || second.cursor.y !== first.cursor.y || !this.isSettled(input.binding.agentId, second)) {
        return { state: 'not_ready', reason: 'not_settled' }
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
            this.replies.set(input.requestId, { agentId: input.binding.agentId, observer, envelope: input.envelope })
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
