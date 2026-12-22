import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { migrate } from './database'
import { DeliveryRecords } from './delivery/records'
import { migrateDelivery } from './delivery/states'
import { ASK_BACK_REASON, DeliveryBinding, SCREEN_REPLY_REASON, ScreenReplyStopReason, type DeliveryState } from '../../packages/protocol/delivery'
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export type Delivery = 'queued' | 'injected_unconfirmed' | 'submitted'
export type Outcome = 'pending' | 'replied' | 'unknown' | 'failed' | 'cancelled'
export type TargetState = 'idle' | 'working' | 'waiting' | 'exited'
export type Request = { id: string; origin: string; target: string; body: string; body_hash: string; delivery_state: Delivery; outcome: Outcome; reason: string | null; result: string | null; late_result: string | null; turn: string | null; candidate: string | null; created_at: number; operator_resolved_at?: number|null; client_deadline_at?:number|null;
  delivery_phase?: DeliveryState; target_binding?:string|null; attempt_id?:string|null; attempted_at?:number|null; confirmation?:string|null; resolution?:string|null; replacement_of?:string|null; restart_hold?:string|null }
// A request the shutdown held (D47): the agent's conversation when the app closed and the sender's card.
export type RestartHold = { provider: string; providerId: string; originNode: string | null; originKind?: 'file' }
// The transport name stays for compatibility; user-visible prompts are only the sender's literal body.
export function renderEnvelope(request: Request, _originTitle?: string) {
  return request.body
}
export function normalizePrompt(provider: string, prompt: string) {
  if (provider !== 'claude') return prompt
  return /^\s*<pasted_content id="([A-Za-z0-9_-]{1,64})">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/.exec(prompt)?.[2] ?? prompt
}
// A reply kept within 128 KiB, cut at a whole character, with a marker saying so.
export function capped(result: string, marker: string) {
  if (Buffer.byteLength(result) <= 131072) return result
  const bytes = Buffer.from(result)
  let end = 131072 - Buffer.byteLength(marker)
  // If the next byte continues a character, exclude its incomplete prefix.
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8') + marker
}
export class Requests {
  readonly delivery: DeliveryRecords
  constructor(private db: DatabaseSync) {
    migrate(db)
    this.delivery=new DeliveryRecords(db,this)
    // Compatibility with v4 writers that insert only delivery_state (including the desktop smoke).
    const legacy = db.prepare("SELECT id,delivery_state,outcome FROM agent_requests WHERE delivery_phase='queued' AND delivery_state!='queued'").all() as {id:string;delivery_state:string;outcome:string}[]
    const updatePhase = db.prepare('UPDATE agent_requests SET delivery_phase=? WHERE id=?')
    for (const row of legacy) updatePhase.run(migrateDelivery(row.delivery_state,row.outcome),row.id)
    // Processes do not survive app shutdown. Never resume uncertain delivery on restart. A request the shutdown held
    // (never pasted, D47) waits for its card's resume instead (adoptHeld/failHeld); a crash holds nothing.
    db.exec(`UPDATE agent_requests SET restart_hold=NULL WHERE restart_hold IS NOT NULL AND NOT (outcome='pending' AND delivery_phase='queued' AND attempted_at IS NULL AND target_binding IS NOT NULL);
      UPDATE agent_requests SET
      outcome=CASE WHEN delivery_phase='queued' THEN 'failed' ELSE 'unknown' END,
      reason=CASE WHEN delivery_phase='queued' THEN 'target_exited' ELSE 'app_restarted' END
      WHERE outcome IN ('pending','unknown') AND restart_hold IS NULL;
      UPDATE agent_requests SET reason='awaiting_resume' WHERE restart_hold IS NOT NULL;
      UPDATE agent_requests SET delivery_phase='unknown' WHERE delivery_phase IN ('attempting','attempted');
      UPDATE agent_requests SET delivery_phase='failed' WHERE delivery_phase='queued' AND outcome='failed'`)
    this.delivery.backfillLegacy()
  }
  get(id: string): Request { const row = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined; if (!row) throw new Error('Pedido inexistente'); return row }
  list(actor?: string): Request[] { return this.db.prepare(actor ? 'SELECT * FROM agent_requests WHERE origin=? OR target=? ORDER BY created_at DESC LIMIT 200' : 'SELECT * FROM agent_requests ORDER BY created_at DESC LIMIT 200').all(...(actor ? [actor, actor] : [])) as Request[] }
  fromOrigin(origin: string, workspaceId: string): Request[] {
    return this.db.prepare(`SELECT * FROM agent_requests
      WHERE origin=? AND replacement_of IS NULL
        AND CASE WHEN json_valid(target_binding) THEN json_extract(target_binding,'$.workspaceId') END=?
      ORDER BY created_at DESC,rowid DESC LIMIT 200`).all(origin, workspaceId) as Request[]
  }
  watchBoundChanges(notify: (origin: string, workspaceId: string) => void): () => void {
    let active = true
    const pending = new Map<string, { origin: string; workspaceId: string }>()
    // DeliveryRecords and Requests share this database. Observe all of their writes and notify after
    // the synchronous transaction has finished, including hook replies and delivery resolutions.
    this.db.function('stcore_bound_request_changed', (origin, raw) => {
      if (!active || typeof origin !== 'string' || typeof raw !== 'string') return null
      let binding
      try { binding = DeliveryBinding.safeParse(JSON.parse(raw)) } catch { return null }
      if (!binding.success) return null
      const { workspaceId } = binding.data
      if (!pending.size) queueMicrotask(() => {
        const changes = [...pending.values()]
        pending.clear()
        if (active) for (const change of changes) notify(change.origin, change.workspaceId)
      })
      pending.set(workspaceId + ':' + origin, { origin, workspaceId })
      return null
    })
    this.db.exec(`CREATE TEMP TRIGGER stcore_bound_request_insert AFTER INSERT ON agent_requests
      WHEN NEW.target_binding IS NOT NULL BEGIN SELECT stcore_bound_request_changed(NEW.origin, NEW.target_binding); END;
      CREATE TEMP TRIGGER stcore_bound_request_update AFTER UPDATE OF outcome, delivery_phase, reason, resolution, target_binding ON agent_requests
      WHEN NEW.target_binding IS NOT NULL AND (OLD.outcome IS NOT NEW.outcome OR OLD.delivery_phase IS NOT NEW.delivery_phase
        OR OLD.reason IS NOT NEW.reason OR OLD.resolution IS NOT NEW.resolution OR OLD.target_binding IS NOT NEW.target_binding)
      BEGIN SELECT stcore_bound_request_changed(NEW.origin, NEW.target_binding); END;`)
    return () => {
      active = false
      this.db.exec('DROP TRIGGER IF EXISTS temp.stcore_bound_request_insert; DROP TRIGGER IF EXISTS temp.stcore_bound_request_update;')
    }
  }
  pendingTarget(target: string): Request[] { return this.db.prepare("SELECT * FROM agent_requests WHERE target=? AND outcome IN ('pending','unknown') ORDER BY created_at,rowid").all(target) as Request[] }
  // plano-migracao R.4: requests to a stable card (its node), from any invocation or PTY it had, whose delivery is
  // unknown or attempted and unresolved: raw keys are refused while any exists.
  unresolvedForNode(workspaceId: string, nodeId: string): Request[] {
    return this.db.prepare("SELECT * FROM agent_requests WHERE target_binding IS NOT NULL AND json_extract(target_binding,'$.workspaceId')=? AND json_extract(target_binding,'$.nodeId')=? AND resolution IS NULL AND operator_resolved_at IS NULL AND (outcome='unknown' OR (outcome='pending' AND delivery_phase<>'confirmed' AND (attempted_at IS NOT NULL OR delivery_phase IN ('attempting','attempted'))))").all(workspaceId, nodeId) as Request[]
  }
  inFlight(actors: string[]): number {
    if (!actors.length) return 0
    const placeholders = actors.map(() => '?').join(',')
    const row = this.db.prepare(`SELECT count(*) AS count FROM agent_requests WHERE outcome='pending' AND delivery_phase='confirmed' AND (origin IN (${placeholders}) OR target IN (${placeholders}))`).get(...actors,...actors) as {count:number}
    return row.count
  }
  // The only permission between cards is their connection (5.34): `connections` says whether a session's card and
  // another card (a session id or a node id) are linked by an edge of the saved layout, in either direction. Main
  // installs the layout-backed check (connections.ts); without one, everything is connected.
  connections: (origin: string, target: string) => boolean = (origin, target) => origin !== target
  linkActivity?: import('./link-activity').ReportLinkActivity
  connected(origin: string, target: string) { return origin !== target && this.connections(origin, target) }
  send(origin: string, target: string, body: string, id: string = randomUUID(), askBack = false) {
    if (typeof body !== 'string' || !/^[\w-]{8,80}$/.test(id)) throw new Error('Pedido inválido')
    if (Buffer.byteLength(body) > 32768) throw new Error('Request body exceeds 32 KB; shorten it or split it into separate requests. Use stdin (-) for long text within this limit')
    const existing = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined
    if (existing) {
      if (existing.origin !== origin || existing.target !== target || existing.body_hash !== digest(body)) throw new Error('Conflito de requestId')
      return existing
    }
    if (!this.connected(origin, target)) throw new Error('Cards não conectados')
    const queued = this.db.prepare("SELECT count(*) AS count FROM agent_requests WHERE target=? AND delivery_state='queued' AND outcome IN ('pending','unknown')").get(target) as { count: number }
    if (queued.count >= 32) throw new Error('Fila do alvo cheia')
    // Savepoint composes with DeliveryRecords.send's binding transaction. An idempotent replay above never
    // answers a different pending request, and failed authorization/queueing cannot resolve the reverse request.
    this.db.exec('SAVEPOINT stcore_send')
    try {
      this.db.prepare('INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at) VALUES(?,?,?,?,?,?)').run(id, origin, target, body, digest(body), Date.now())
      if (askBack) this.askBack(origin, target, body)
      this.db.exec('RELEASE stcore_send')
    } catch (error) { this.db.exec('ROLLBACK TO stcore_send; RELEASE stcore_send'); throw error }
    return this.get(id)
  }
  private askBack(actor: string, recipient: string, result: string) {
    const row = this.db.prepare(`SELECT * FROM agent_requests WHERE target=? AND origin=? AND delivery_phase='confirmed'
      AND outcome='pending'
      ORDER BY created_at,rowid LIMIT 1`).get(actor, recipient) as Request | undefined
    if (!row) {
      // A later ordinary message must never overwrite a prior late answer or fail its own enqueue.
      const late = this.db.prepare(`SELECT id FROM agent_requests WHERE target=? AND origin=? AND delivery_phase='confirmed'
        AND outcome='replied' AND reason=? AND late_result IS NULL ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(actor, recipient, SCREEN_REPLY_REASON) as { id: string } | undefined
      if (late) this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=? AND late_result IS NULL').run(result, late.id)
      return
    }
    this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=? WHERE id=? AND outcome='pending' AND delivery_phase='confirmed' AND result IS NULL AND resolution IS NULL AND operator_resolved_at IS NULL").run(result, ASK_BACK_REASON, row.id)
  }
  authorize(actor: string, id: string) { const row = this.get(id); if (row.origin !== actor && row.target !== actor) throw new Error('Pedido não pertence à sessão'); return row }
  attempted(id: string) { this.db.prepare("UPDATE agent_requests SET delivery_state='injected_unconfirmed',delivery_phase='attempted',attempt_id=COALESCE(attempt_id,?),attempted_at=COALESCE(attempted_at,?) WHERE id=? AND delivery_state='queued' AND outcome IN ('pending','unknown')").run(randomUUID(),Date.now(),id) }
  submit(target: string, provider: string, prompt: string, turn: string) {
    const normalized = normalizePrompt(provider, prompt)
    if (!turn) return false
    const candidates = (this.db.prepare('SELECT * FROM agent_requests WHERE target=? AND body=?').all(target, normalized) as Request[])
      .filter(row => (!row.turn || row.turn === turn) && (!row.target_binding || !['queued','failed'].includes(row.delivery_phase ?? 'queued')))
    const correlated = candidates.filter(row => row.turn === turn)
    // A plain body has no request id: duplicate eligible bodies are ambiguous, never guess a request.
    const matches = correlated.length ? correlated : candidates
    if (matches.length !== 1) return false
    const row = matches[0], id = row.id
    // New bound requests require a recorded write; retain the old API only for unbound v4 callers.
    if(row.target_binding && (row.delivery_phase==='queued' || row.delivery_phase==='failed'))return false
    if (row.turn && row.turn !== turn) return false
    const resolved=row.resolution || row.operator_resolved_at
    if(!resolved)this.db.prepare("UPDATE agent_requests SET delivery_phase='confirmed',confirmation=? WHERE id=?").run(JSON.stringify({source:'hook',at:Date.now(),turnId:turn}),id)
    this.db.prepare("UPDATE agent_requests SET delivery_state='submitted',turn=? WHERE id=?").run(turn, id)
    if (!resolved && row.delivery_phase !== 'confirmed') this.linkActivity?.(row.origin, row.target)
    return true
  }
  stop(target: string, turn: string, candidate: string) {
    this.db.prepare("UPDATE agent_requests SET candidate=? WHERE target=? AND turn=? AND delivery_state='submitted'").run(candidate.slice(0, 32768), target, turn)
  }
  screenReply(id: string, result: string) {
    result = capped(result, '\n[stcore: viewport truncated]')
    // An explicit reply/cancel/deadline during inspection wins this compare-and-set.
    const update = this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=? WHERE id=? AND outcome='pending' AND delivery_phase='confirmed' AND result IS NULL AND resolution IS NULL AND operator_resolved_at IS NULL").run(result, SCREEN_REPLY_REASON, id)
    const row = this.get(id)
    if (update.changes) this.linkActivity?.(row.target, row.origin)
    return row
  }
  // Contrato 6.7, Terminais e cards de agente: a request to an agent card goes to the engine, not to a screen.
  // An ask became the engine task `task` (kept in turn, for a cancel): handed over, as a confirmed delivery.
  engineStarted(id: string, task: string) {
    const now = Date.now()
    this.db.prepare("UPDATE agent_requests SET delivery_state='submitted',delivery_phase='confirmed',turn=?,attempted_at=COALESCE(attempted_at,?),confirmation=? WHERE id=? AND delivery_state='queued' AND outcome IN ('pending','cancelled')")
      .run(task, now, JSON.stringify({ source: 'engine', at: now, task }), id)
    return this.get(id)
  }
  // A send handed to the engine: nothing comes back for it, so it ends here; reason says whether it started a turn,
  // went into the running one (steered) or waits in the agent's queue (delivery_state stays queued for the CLI's note).
  engineDelivered(id: string, delivery: 'started' | 'queued' | 'steered') {
    const now = Date.now()
    this.db.prepare("UPDATE agent_requests SET delivery_state=?,delivery_phase='confirmed',outcome='replied',reason=?,attempted_at=COALESCE(attempted_at,?),confirmation=? WHERE id=? AND outcome='pending' AND delivery_state='queued'")
      .run(delivery === 'queued' ? 'queued' : 'submitted', `engine_${delivery}`, now, JSON.stringify({ source: 'engine', at: now, delivery }), id)
    return this.get(id)
  }
  // The task's answer. After the sender's deadline (or a stop) it is still its reply, late; after an ask back or a
  // cancel, it is kept as late_result.
  engineReply(id: string, result: string) {
    result = capped(result, '\n[stcore: answer truncated]')
    const update = this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=CASE WHEN outcome='unknown' OR client_deadline_at IS NOT NULL THEN 'late_reply' ELSE NULL END WHERE id=? AND outcome IN ('pending','unknown') AND result IS NULL").run(result, id)
    if (!update.changes) this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=? AND late_result IS NULL').run(result, id)
    const row = this.get(id)
    if (update.changes) this.linkActivity?.(row.target, row.origin)
    return row
  }
  // The task ended without an answer: reason is the class (engine_task_failed, _interrupted, _cancelled, _lost),
  // result the engine's own words.
  engineFailed(id: string, reason: string, detail: string) {
    this.db.prepare("UPDATE agent_requests SET outcome='failed',reason=?,result=? WHERE id=? AND outcome IN ('pending','unknown') AND result IS NULL").run(reason, capped(detail, '\n[stcore: truncated]'), id)
    return this.get(id)
  }
  // A cancelled ask whose engine task could not be cancelled: the task may still run, and the request says so.
  engineCancelFailed(id: string) {
    this.db.prepare("UPDATE agent_requests SET reason='engine_cancel_failed' WHERE id=? AND outcome='cancelled'").run(id)
    return this.get(id)
  }
  stopScreenReply(id: string, reason: ScreenReplyStopReason) {
    this.db.prepare("UPDATE agent_requests SET outcome='unknown',reason=? WHERE id=? AND outcome='pending' AND delivery_phase='confirmed'").run(ScreenReplyStopReason.parse(reason), id)
  }
  expireScreenReplies(now = Date.now()) {
    // Keep the full maximum CLI wait available after confirmation, including delayed deliveries.
    this.db.prepare("UPDATE agent_requests SET outcome='unknown',reason='screen_reply_timeout' WHERE outcome='pending' AND delivery_phase='confirmed' AND COALESCE(json_extract(confirmation,'$.at'),attempted_at,created_at)<=?").run(now - 3600000)
  }
  reply(actor: string, id: string, result: string) {
    const row = this.get(id)
    if (actor !== row.target) throw new Error('Somente o alvo responde')
    if (Buffer.byteLength(result) > 131072) throw new Error('Resposta grande demais')
    if (row.reason === SCREEN_REPLY_REASON) {
      if (row.late_result !== null && row.late_result !== result) throw new Error('Resposta tardia conflitante')
      this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=?').run(result, id)
      if (row.late_result === null) this.linkActivity?.(actor, row.origin)
      return this.get(id)
    }
    if (row.result !== null) { if (row.result !== result) throw new Error('Resposta conflitante'); return row }
    if (row.outcome === 'cancelled' || row.outcome === 'failed') {
      if (row.late_result !== null && row.late_result !== result) throw new Error('Resposta tardia conflitante')
      this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=?').run(result, id)
    } else this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=? WHERE id=?").run(result, row.outcome === 'unknown' || row.client_deadline_at ? 'late_reply' : null, id)
    if (row.late_result === null) this.linkActivity?.(actor, row.origin)
    return this.get(id)
  }
  expire(id: string) { this.db.prepare("UPDATE agent_requests SET outcome=CASE WHEN delivery_state='queued' OR delivery_phase='confirmed' THEN 'pending' ELSE 'unknown' END,delivery_phase=CASE WHEN delivery_phase IN ('attempting','attempted') THEN 'unknown' ELSE delivery_phase END,reason='client_deadline',client_deadline_at=COALESCE(client_deadline_at,?) WHERE id=? AND outcome='pending'").run(Date.now(),id); return this.get(id) }
  uncertain(id: string, reason: string) { this.db.prepare("UPDATE agent_requests SET outcome='unknown',delivery_phase='unknown',reason=? WHERE id=? AND outcome='pending' AND delivery_phase<>'confirmed'").run(reason, id); return this.get(id) }
  failDelivery(id: string, reason: string) {this.db.prepare("UPDATE agent_requests SET outcome='failed',delivery_phase='failed',reason=? WHERE id=? AND outcome='pending' AND delivery_phase IN ('queued','attempting') AND attempted_at IS NULL").run(reason,id);return this.get(id)}
  cancel(actor: string, id: string) {
    const row = this.get(id); if (row.origin !== actor) throw new Error('Somente a origem cancela')
    this.db.prepare("UPDATE agent_requests SET outcome='cancelled',reason='origin_cancelled' WHERE id=? AND outcome IN ('pending','unknown')").run(id)
    return this.get(id)
  }
  operatorCancel(id: string) {
    if(!this.db.prepare("UPDATE agent_requests SET outcome='cancelled',reason='operator_cancelled' WHERE id=? AND delivery_state='queued' AND outcome='pending'").run(id).changes) throw new Error('Pedido já tentado: não pode ser retirado')
    return this.get(id)
  }
  resolveUnknown(id: string) {
    if(!this.db.prepare("UPDATE agent_requests SET operator_resolved_at=COALESCE(operator_resolved_at,?) WHERE id=? AND outcome='unknown'").run(Date.now(),id).changes) throw new Error('Somente pedido incerto pode ser resolvido pelo operador')
    return this.get(id)
  }
  // D47: while the app shuts down, a request still queued (never pasted) does not end with its target's exit; the
  // shutdown holds it for the same agent's resume on the next boot.
  shuttingDown = false
  targetExited(target: string) {
    const ending = this.shuttingDown ? " AND delivery_phase<>'queued'" : ''
    this.db.prepare(`UPDATE agent_requests SET outcome=CASE WHEN delivery_phase='queued' THEN 'failed' ELSE 'unknown' END,reason='target_exited' WHERE target=? AND outcome IN ('pending','unknown')${ending}`).run(target)
    this.db.prepare("UPDATE agent_requests SET delivery_phase=CASE WHEN delivery_phase='queued' AND outcome='failed' THEN 'failed' WHEN delivery_phase IN ('attempting','attempted') THEN 'unknown' ELSE delivery_phase END WHERE target=?").run(target)
  }
  // At shutdown, before the registry closes: each request never pasted keeps its target's card (target_binding) and
  // agent (its conversation); locate returns undefined for one with no known conversation, which then fails at boot.
  holdForRestart(locate: (row: Request) => { binding: DeliveryBinding; hold: RestartHold } | undefined) {
    const rows = this.db.prepare("SELECT * FROM agent_requests WHERE outcome='pending' AND delivery_phase='queued' AND attempted_at IS NULL").all() as Request[]
    const hold = this.db.prepare("UPDATE agent_requests SET target_binding=COALESCE(target_binding,?),restart_hold=? WHERE id=? AND outcome='pending' AND delivery_phase='queued' AND attempted_at IS NULL")
    for (const row of rows) {
      const found = locate(row)
      if (found) hold.run(JSON.stringify(found.binding), JSON.stringify(found.hold), row.id)
    }
  }
  // The held requests, on the boot after it.
  allHeld(): (Request & { hold: RestartHold })[] {
    const rows = this.db.prepare("SELECT * FROM agent_requests WHERE restart_hold IS NOT NULL AND outcome='pending' AND delivery_phase='queued' ORDER BY created_at,rowid").all() as (Request & { restart_hold: string })[]
    return rows.map(row => ({ ...row, hold: JSON.parse(row.restart_hold) as RestartHold }))
  }
  // The same agent resumed in the card: the request goes to its new execution, queued as it was.
  adoptHeld(id: string, origin: string, binding: DeliveryBinding) {
    this.db.prepare("UPDATE agent_requests SET target=?,origin=?,target_binding=?,restart_hold=NULL,reason=NULL WHERE id=? AND restart_hold IS NOT NULL AND outcome='pending' AND delivery_phase='queued'").run(binding.agentId, origin, JSON.stringify(binding), id)
  }
  // The card did not come back with the same agent, or the sender's card is gone (or, with no id, the deadline).
  failHeld(id?: string, reason = 'target_exited') {
    this.db.prepare(`UPDATE agent_requests SET outcome='failed',delivery_phase='failed',reason=?,restart_hold=NULL WHERE restart_hold IS NOT NULL AND outcome='pending'${id ? ' AND id=?' : ''}`).run(reason, ...(id ? [id] : []))
  }
}
