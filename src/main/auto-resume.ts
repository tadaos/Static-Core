// The boot's auto-resume (contract §6.5 §3): one serial queue for every workspace, in the saved order of workspaces and
// of their nodes. Each Terminal card is reopened through reopen() only (the same path as Reabrir/Continuar): a Shell
// returns to its prompt, a card with autoResume off gets its startup typed without Enter, and one with autoResume on
// runs its startup with the conversation's resume, then waits until its agent is ready (observeReady) before the next
// card. Each card has one 60 s budget from the start of its turn, never renewed; when it runs out the card is left to
// the user ("aguardando você") and the queue goes on, its process alive. Nothing is retried. A manual action on a card
// cancels its item and waits for it first (cancel). Progress goes out as closed codes (AutoResumeProgress).
import { randomUUID } from 'node:crypto'
import type { AutoResumeDetailCode, AutoResumeProgress, AutoResumeReadinessReason, AutoResumeReadyResult, AutoResumeReason, AutoResumeState, DeliveryBinding, ReopenResult, StartupResult } from '../../packages/protocol'
import { abortableResumeStep } from './resume/abortable'

export const AUTO_RESUME_BUDGET = 60000
// What the queue reads of a card when its turn comes; undefined when it is gone or no longer a closed Terminal.
export type BootCard = { preset: string; startup: string; autoResume: boolean; agent: boolean }
export type AutoResumeDeps = {
  clock: { now(): number; wallNow(): number }
  // Aborts at atMonotonic (clock.now) or with parent.
  deadline(atMonotonic: number, parent: AbortSignal): AbortSignal
  // STCORE_NO_AUTORUN=1, read at boot: every startup is typed without Enter, and nothing waits for an agent.
  noAutorun: boolean
  card(workspaceId: string, nodeId: string): BootCard | undefined
  // signal: the item's budget (its cancel and its deadline), down to the launcher's last check before the Enter.
  reopen(workspaceId: string, nodeId: string, options: { resume: boolean; enter: boolean; operationId: string; signal: AbortSignal }): Promise<ReopenResult>
  // The card's agent once it runs (its execution's binding), after the Enter; null when the card's shell ended.
  waitBinding(workspaceId: string, nodeId: string, cardId: string, signal: AbortSignal): Promise<DeliveryBinding | null>
  // onReadiness: each change of the closed readiness diagnostic while it observes (never TUI text).
  observeReady(binding: DeliveryBinding, signal: AbortSignal, onReadiness: (reason: AutoResumeReadinessReason | null) => void): Promise<AutoResumeReadyResult>
  // Whether the preset's agent has a readiness detector; without one the card ends launched, with no alarm.
  providers(preset: string): { detector: boolean }
  // The card's conversation as the registry knows it now (§6.5 §1).
  association(cardId: string): 'confirmed' | 'invalidated' | 'unchanged'
  emit(progress: AutoResumeProgress): void
}
// settled: the item published its final state; nothing after it (an abandoned turn's late step) is emitted.
type Item = { workspaceId: string; nodeId: string; operationId: string; controller: AbortController; done: Promise<void>; finish(): void; last: AutoResumeProgress; started: boolean; ended: boolean; settled: boolean }
const FINAL: readonly AutoResumeState[] = ['ready', 'launched', 'prefilled', 'skipped', 'waiting_user', 'cancelled']
const PTY_LIMIT = /Limite de terminais/
const TAKEN = /ainda está ativo|já está sendo reaberto/

// Why a startup was not entered, as the queue tells it.
function notEntered(startup: Exclude<StartupResult, { submitted: true }>): { reason: AutoResumeReason; detailCode: AutoResumeDetailCode | null } {
  if (startup.submitted === 'unknown') return { reason: 'write_unknown', detailCode: null }
  if (startup.reason === 'human_typed') return { reason: 'human_input', detailCode: null }
  if (startup.reason === 'exited') return { reason: 'target_exited', detailCode: null }
  if (startup.reason === 'generation_changed') return { reason: 'generation_changed', detailCode: null }
  return { reason: 'launch_failed', detailCode: 'submit_failed' }
}

export class AutoResume {
  readonly bootId = randomUUID()
  private items = new Map<string, Item>()
  private order: Item[] = []
  private running: Promise<void> = Promise.resolve()
  constructor(private deps: AutoResumeDeps) {}

  // The cards to restore, taken once (after the migration, before any launch); duplicates count once.
  start(cards: { workspaceId: string; nodeId: string }[]): Promise<void> {
    for (const { workspaceId, nodeId } of cards) {
      const key = `${workspaceId}/${nodeId}`
      if (this.items.has(key)) continue
      let finish!: () => void
      const done = new Promise<void>(resolve => { finish = resolve })
      const item: Item = { workspaceId, nodeId, operationId: randomUUID(), controller: new AbortController(), done, finish, started: false, ended: false, settled: false, last: undefined! }
      item.last = this.progress(item, { state: 'queued' })
      this.items.set(key, item)
      this.order.push(item)
      this.deps.emit(item.last)
    }
    this.running = (async () => { for (const item of this.order) await this.run(item) })()
    return this.running
  }
  snapshot(workspaceId: string): { bootId: string; items: AutoResumeProgress[] } {
    return { bootId: this.bootId, items: this.order.filter(item => item.workspaceId === workspaceId).map(item => item.last) }
  }
  // Idempotent; resolves once the item ended (a launched process stays). Without an unfinished item: cancelled false.
  async cancel(workspaceId: string, nodeId: string): Promise<{ cancelled: boolean; operationId: string | null }> {
    const item = this.items.get(`${workspaceId}/${nodeId}`)
    if (!item || item.ended) return { cancelled: false, operationId: null }
    this.abort(item, 'superseded')
    await item.done
    return { cancelled: true, operationId: item.operationId }
  }
  // Shutdown: the queue and its observers stop before the terminals close.
  async close(): Promise<void> {
    for (const item of this.order) if (!item.ended) this.abort(item, 'shutdown')
    await this.running
  }
  // An item whose turn has not come ends at once; a running one stops at its next step.
  private abort(item: Item, reason: 'superseded' | 'shutdown') {
    item.controller.abort(reason)
    if (item.started) return
    item.ended = true
    this.publish(item, { state: 'cancelled', reason })
    item.finish()
  }

  private progress(item: Item, change: Partial<AutoResumeProgress> & { state: AutoResumeState }): AutoResumeProgress {
    const last = item.last
    return {
      bootId: this.bootId, workspaceId: item.workspaceId, nodeId: item.nodeId, operationId: item.operationId,
      cardId: last?.cardId ?? null, generation: last?.generation ?? null, seq: (last?.seq ?? -1) + 1,
      resume: last?.resume ?? 'none', association: last?.association ?? 'absent', reason: null, warnings: last?.warnings ?? [],
      detailCode: last?.detailCode ?? null, fallbackUsed: false, at: Math.max(0, Math.round(this.deps.clock.wallNow())), deadlineAt: last?.deadlineAt ?? null,
      ...(last?.readinessReason !== undefined ? { readinessReason: last.readinessReason } : {}),
      ...change
    }
  }
  private publish(item: Item, change: Partial<AutoResumeProgress> & { state: AutoResumeState }) {
    if (item.settled) return
    item.settled = FINAL.includes(change.state)
    item.last = this.progress(item, change)
    this.deps.emit(item.last)
  }
  // After every await of a turn: an item stopped by a manual action, the shutdown or its budget goes no further (run
  // publishes why), and a late step of an abandoned turn changes nothing.
  private check(item: Item, budget: AbortSignal) {
    if (item.ended || item.settled || budget.aborted) throw new Error('auto_resume_stopped')
  }

  // One budget per item, from the start of its turn and never renewed; the turn races it, so a dependency that ignores
  // the signal cannot hold the queue: the item ends at the deadline and the queue goes on without waiting for it.
  private async run(item: Item): Promise<void> {
    if (item.ended || item.started) return
    item.started = true
    const budget = this.deps.deadline(this.deps.clock.now() + AUTO_RESUME_BUDGET, item.controller.signal)
    try { await abortableResumeStep(budget, () => this.turn(item, budget)) } catch {
      // A manual action or the shutdown (cancelled), else the budget (timeout), else a failure of the launch.
      const reason = item.controller.signal.aborted ? item.controller.signal.reason as AutoResumeReason : budget.aborted ? 'timeout' : null
      this.publish(item, reason === 'timeout' ? { state: 'waiting_user', reason } : reason ? { state: 'cancelled', reason } : { state: 'waiting_user', reason: 'launch_failed' })
    } finally { item.ended = true; item.finish() }
  }
  private async turn(item: Item, budget: AbortSignal): Promise<void> {
    const card = this.deps.card(item.workspaceId, item.nodeId)
    if (!card) return void this.publish(item, { state: 'cancelled', reason: 'superseded' })
    const { workspaceId, nodeId, operationId } = item
    const shell = card.preset === 'shell' || card.startup === ''
    const enter = !shell && card.autoResume && !this.deps.noAutorun
    // Under STCORE_NO_AUTORUN the line is still composed with the resume: typed, so the user sees what would run.
    const resume = !shell && card.autoResume
    this.publish(item, { state: enter ? 'launching' : 'prefilling', association: card.agent ? 'saved' : 'absent', deadlineAt: Math.round(this.deps.clock.wallNow() + AUTO_RESUME_BUDGET) })
    let result: ReopenResult
    try { result = await this.deps.reopen(workspaceId, nodeId, { resume, enter, operationId, signal: budget }) } catch (error) {
      this.check(item, budget)
      const message = error instanceof Error ? error.message : String(error)
      if (TAKEN.test(message)) return void this.publish(item, { state: 'cancelled', reason: 'superseded' })
      return void this.publish(item, { state: 'waiting_user', reason: 'launch_failed', detailCode: PTY_LIMIT.test(message) ? 'pty_limit' : null })
    }
    this.check(item, budget)
    const composed = result.resume
    const warnings = composed?.resume === 'indeterminate' && composed.reason ? [composed.reason] : []
    this.publish(item, {
      state: enter ? 'launching' : 'prefilling', cardId: result.session.id, generation: result.session.generation, resume: composed?.resume ?? 'none', warnings, detailCode: composed?.detailCode ?? null,
      // A saved id the provider would not take was dropped when reopen saved the card.
      ...(composed?.reason === 'invalid_id' ? { association: 'invalidated' as const } : {})
    })
    const startup = result.startup
    if (shell) return void this.publish(item, { state: 'skipped', reason: 'empty' })
    // The user changed the card's options during the launch: the item gives way to them, nothing was entered.
    if (startup.submitted === false && startup.reason === 'config_changed') return void this.publish(item, { state: 'cancelled', reason: 'superseded' })
    if (!enter) {
      if (startup.prefilled) return void this.publish(item, { state: 'prefilled', reason: this.deps.noAutorun ? 'no_autorun' : 'opt_out' })
      return void this.publish(item, { state: 'waiting_user', ...notEntered(startup as Exclude<StartupResult, { submitted: true }>) })
    }
    if (startup.submitted !== true) return void this.publish(item, { state: 'waiting_user', ...notEntered(startup) })
    if (!this.deps.providers(card.preset).detector) return void this.publish(item, { state: 'launched' })
    this.publish(item, { state: 'waiting_ready' })
    const binding = await this.deps.waitBinding(workspaceId, nodeId, result.session.id, budget)
    this.check(item, budget)
    if (!binding) return void this.publish(item, { state: 'waiting_user', reason: 'target_exited' })
    // The last readiness code goes out with the progress, and stays for the deadline even if the observer never returns.
    const ready = await this.deps.observeReady(binding, budget, readinessReason => {
      if (!item.settled && !budget.aborted && readinessReason !== (item.last.readinessReason ?? null)) this.publish(item, { state: 'waiting_ready', readinessReason })
    })
    this.check(item, budget)
    const association = this.deps.association(result.session.id)
    const known = association === 'unchanged' ? {} : { association }
    if (ready.ready) return void this.publish(item, { state: 'ready', readinessReason: null, ...known })
    if (ready.reason === 'detector_unavailable') return void this.publish(item, { state: 'launched', ...known })
    // The agent asks the user to review its hooks: left to them, its process alive, the queue goes on.
    if (ready.readinessReason === 'hooks_review') return void this.publish(item, { state: 'waiting_user', reason: null, readinessReason: 'hooks_review', ...known })
    this.publish(item, { state: 'waiting_user', reason: ready.reason ?? 'generation_changed', detailCode: ready.detailCode ?? item.last.detailCode, ...(ready.readinessReason !== undefined ? { readinessReason: ready.readinessReason } : {}), ...known })
  }
}
