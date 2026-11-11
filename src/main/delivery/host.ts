import { createHash, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { DeliveryBinding } from '../../../packages/protocol/delivery'
import type { Inspection } from '../terminals'
import type { AttemptContext, ConfirmationInput, DeliveryAdapter, DeliveryScreen } from './adapter'
import { planDelivery, tailBeforeCursor } from './plan'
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
  // Synchronous checks of identity, lifecycle, permissions, pause and persistent blockers.
  eligible(): string | null
  isConfirmed?(): boolean
  // The agent's launch binary, for its delivery plan (plan.ts).
  agentBinary?: string | null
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
  // D62: how long the written text may take to show before the cursor before the attempt ends uncertain.
  pasteTimeoutMs?: number
  // D62: the waits after each Enter before reading whether the text left the composer (at most one Enter each).
  enterDelaysMs?: number[]
}
type Running = { input: HostAttempt; adapter: DeliveryAdapter; context: AttemptContext; confirmed: boolean; wrote: boolean }
export const ENTER_DELAYS_MS = [500, 1500, 3000]
export const CONFIRM_POLL_MS = 300
// What the adapters' readiness says of a composer that holds text (ours, once written): no blocker for the Enter. A
// multi-row text leaves Claude's cursor on its last row, not the box's first.
const OWN_TEXT = new Set(['human_draft', 'cursor_not_at_start', 'cursor-not-in-input'])
const ownText = (reason: string | null) => !!reason && reason.split(',').every(each => OWN_TEXT.has(each))
// The cursor's line up to the cursor; for an inspection that reports none (test doubles), the cursor's row cut there.
const beforeCursor = (screen: DeliveryScreen) => screen.textBeforeCursor ?? (screen.lines[screen.cursor.y] ?? '').slice(0, screen.cursor.x)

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

  // An attempt to this card is in course, from its first inspection until it is confirmed or ends (attempt's finally):
  // `stcore ask --raw` writes nothing meanwhile (plano-migracao R.4).
  attempting(cardId: string): boolean { return this.cards.has(cardId) }

  // D61: hooks are only an accelerator. A Stop event settles the agent at once, while its screen stays as it was.
  stop(agentId: string): void { this.stops.set(agentId, this.now()) }
  private isSettled(agentId: string, screen: DeliveryScreen): boolean {
    const times = { quietMs: this.deps.outputQuietMs ?? AGENT_SETTLE.quietMs, stableMs: this.deps.stableMs ?? AGENT_SETTLE.stableMs }
    return settled({ lastOutputAt: screen.lastOutputAt ?? null, hashChangedAt: screen.hashChangedAt }, this.now(), times, this.stops.get(agentId))
  }

  forget(agentId: string): void {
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
    // D68: typing in the card no longer stops the reply (the observer keeps waiting for the settled screen, as the Maestri does).
    const result = entry.observer.observe(input.preset, screen, this.stops.get(input.binding.agentId))
    try { input.waiting?.(entry.observer.waiting) } catch { /* a display hint never changes the observation */ }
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
    // Without bracketed paste a line feed would submit the text a line at a time: only single-line text goes then.
    if (!screen.bracketedPaste && input.envelope.includes('\n')) return 'no_bracketed_paste'
    if (screen.lastTypedAt !== null && this.now() - screen.lastTypedAt < (this.deps.quietMs ?? 3000)) return 'human_control'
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
    // What is written is the envelope as it is; its end before the cursor is judged without trailing whitespace (D62).
    const text = input.envelope
    if (!text.trim() || Buffer.byteLength(input.envelope) > 65536 || /[\x00-\x09\x0b-\x1f\x7f]/.test(input.envelope)) {
      return { state: 'failed', reason: 'unsafe_envelope' }
    }
    this.cards.add(card)
    let wrote = false
    let prepared = false
    let active: Running | undefined
    // The last screen this attempt saw, handed to capture when the attempt ends uncertain: each such end becomes a
    // real screen to diagnose and to keep as a fixture, instead of a guess from the renderer's view (D41).
    let seen: DeliveryScreen | undefined
    const look = async () => (seen = await this.inspect(input))
    // Once anything was written the text may sit in the composer: never retried by itself, the sender is told.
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
      const context: AttemptContext = {
        binding: input.binding,
        requestId: input.requestId,
        attemptId: randomUUID(),
        envelope: text,
        envelopeHash: createHash('sha256').update(text).digest('hex'),
        signal: input.signal,
        baseline: second,
        humanInputRevision: second.humanInputRevision,
        hooks: input.hooks
      }
      active = { input, adapter, context, confirmed: false, wrote: false }
      this.running.set(input.binding.agentId, active)
      const agentId = input.binding.agentId
      // D62 (as the Maestri does): the plan's writes (plan.ts), each under the guards; then the Enter, confirmed by
      // the text leaving the cursor's line. A human typing or a new generation stops it: before any write the request
      // stays queued; after one the text may sit in the composer, so it ends uncertain, never pasted twice.
      const stopped = (reason: string) => reason === 'human_input' ? 'human_control' : reason === 'generation_changed' ? 'agent_changed' : reason
      let latest = second
      for (const [index, step] of planDelivery({ text, bracketed: second.bracketedPaste, agentBinary: input.agentBinary }).writes.entries()) {
        if (step.delayMs) { await this.sleep(step.delayMs); latest = await look() }
        const stop = this.guard(input, latest, second)
        if (stop) return wrote ? uncertain(stopped(stop)) : { state: 'not_ready', reason: stopped(stop) }
        if (index === 0) {
          if (!adapter.ready(latest).ready) return { state: 'not_ready', reason: adapter.ready(latest).reason ?? 'not_ready' }
          input.prepare()
          prepared = true
          // A cancelled synchronous persistence callback cannot authorize a write.
          const changed = this.guard(input, latest, second)
          if (changed) throw new Error(changed)
          wrote = true
          active.wrote = true
          try {
            input.written()
          } catch {
            // The durable write intent may have committed before persistence threw.
            // No PTY write occurred, but preserve uncertainty without exposing DB errors.
            throw new Error('persist_failed_before_write')
          }
        }
        this.deps.write(agentId, step.data)
      }
      // Waits, then reads the screen again: an end (a hook confirmed it, or a guard stopped it) or null to go on.
      const reread = async (wait: number): Promise<HostResult | null> => {
        await this.sleep(wait)
        if (active!.confirmed) return { state: 'confirmed' }
        latest = await look()
        const stop = this.guard(input, latest, second)
        return stop ? uncertain(stopped(stop)) : null
      }
      // The text shows before the cursor once the TUI drew it (every CONFIRM_POLL_MS, up to pasteTimeoutMs).
      for (const deadline = this.now() + (this.deps.pasteTimeoutMs ?? 3000); !tailBeforeCursor(beforeCursor(latest), text);) {
        if (this.now() >= deadline) return uncertain('paste_not_shown')
        const ended = await reread(CONFIRM_POLL_MS)
        if (ended) return ended
      }
      // At most one Enter per delay, while the text is still there; gone = sent.
      for (const delay of this.deps.enterDelaysMs ?? ENTER_DELAYS_MS) {
        // An Enter on a dialog drawn meanwhile (a permission, a picker) would answer it: only our text may be there.
        const verdict = adapter.ready(latest)
        if (!verdict.ready && !ownText(verdict.reason)) return uncertain('blocked_before_enter')
        const beforeEnter = latest
        this.deps.write(agentId, '\r')
        const ended = await reread(delay)
        if (ended) return ended
        if (!tailBeforeCursor(beforeCursor(latest), text)) {
          const evidence: ConfirmationInput = { kind: 'screen', beforeEnter, afterEnter: latest }
          input.confirmed(evidence)
          active.confirmed = true
          const observer = new ScreenReplyObserver()
          observer.observe(adapter.preset, latest)
          this.replies.set(input.requestId, { agentId, observer, envelope: input.envelope })
          return { state: 'confirmed' }
        }
      }
      return uncertain('enter_not_confirmed')
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'delivery_error'
      if (active?.confirmed) return { state: 'confirmed' }
      if (wrote) return uncertain(reason === 'generation_changed' ? 'agent_changed' : reason)
      // Prepared but not written is safe to defer; the dispatcher restores queued durably.
      return { state: 'not_ready', reason: prepared ? 'prepared_without_write:' + reason : reason }
    } finally {
      this.cards.delete(card)
      if (this.running.get(input.binding.agentId) === active) this.running.delete(input.binding.agentId)
    }
  }
}
