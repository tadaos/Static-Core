import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { migrate, migrateDelivery } from './database'
import { DeliveryBinding, type DeliveryState } from '../../packages/protocol/delivery'
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export type Outcome = 'pending' | 'replied' | 'unknown' | 'failed' | 'cancelled'
// A request to an agent card: what a person asks in a File card (origin: its node; the engine task's result is the
// answer) or an approved message of a component card. The rows of versions that delivered to agents in terminals stay
// as history.
export type Request = { id: string; origin: string; target: string; body: string; body_hash: string; delivery_state: 'queued' | 'submitted' | 'injected_unconfirmed'; delivery_phase: DeliveryState; outcome: Outcome; reason: string | null; result: string | null; turn: string | null; created_at: number; target_binding: string | null; attempted_at: number | null; confirmation: string | null; resolution: string | null; replacement_of: string | null }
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
  constructor(private db: DatabaseSync) {
    migrate(db)
    // Rows of v4 writers, which insert only delivery_state.
    const legacy = db.prepare("SELECT id,delivery_state,outcome FROM agent_requests WHERE delivery_phase='queued' AND delivery_state!='queued'").all() as { id: string; delivery_state: string; outcome: string }[]
    const updatePhase = db.prepare('UPDATE agent_requests SET delivery_phase=? WHERE id=?')
    for (const row of legacy) updatePhase.run(migrateDelivery(row.delivery_state, row.outcome), row.id)
    // Nothing is resumed on restart: what was never handed over failed (target_exited, the reason saved rows already
    // have), the rest is uncertain.
    db.exec(`UPDATE agent_requests SET
      outcome=CASE WHEN delivery_phase='queued' THEN 'failed' ELSE 'unknown' END,
      reason=CASE WHEN delivery_phase='queued' THEN 'target_exited' ELSE 'app_restarted' END
      WHERE outcome IN ('pending','unknown');
      UPDATE agent_requests SET delivery_phase='unknown' WHERE delivery_phase IN ('attempting','attempted');
      UPDATE agent_requests SET delivery_phase='failed' WHERE delivery_phase='queued' AND outcome='failed'`)
  }
  get(id: string): Request { const row = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined; if (!row) throw new Error('Pedido inexistente'); return row }
  fromOrigin(origin: string, workspaceId: string): Request[] {
    return this.db.prepare(`SELECT * FROM agent_requests
      WHERE origin=? AND replacement_of IS NULL
        AND CASE WHEN json_valid(target_binding) THEN json_extract(target_binding,'$.workspaceId') END=?
      ORDER BY created_at DESC,rowid DESC LIMIT 200`).all(origin, workspaceId) as Request[]
  }
  watchBoundChanges(notify: (origin: string, workspaceId: string) => void): () => void {
    let active = true
    const pending = new Map<string, { origin: string; workspaceId: string }>()
    // Observe every write and notify after the synchronous transaction has finished.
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
  // The only permission between cards is their connection (5.34): `connections` says whether a session's card and
  // another card (a session id or a node id) are linked by an edge of the saved layout, in either direction. Main
  // installs the layout-backed check (connections.ts); without one, everything is connected.
  connections: (origin: string, target: string) => boolean = (origin, target) => origin !== target
  linkActivity?: import('./link-activity').ReportLinkActivity
  connected(origin: string, target: string) { return origin !== target && this.connections(origin, target) }
  // binding: whom a File card's request is for, so that the card follows it. The same id, origin, target and body is
  // the same request.
  send(origin: string, target: string, body: string, id: string = randomUUID(), binding?: DeliveryBinding): Request {
    if (typeof body !== 'string' || !/^[\w-]{8,80}$/.test(id)) throw new Error('Pedido inválido')
    if (Buffer.byteLength(body) > 32768) throw new Error('Request body exceeds 32 KB; shorten it or split it into separate requests')
    const bound = binding && JSON.stringify(DeliveryBinding.parse(binding))
    if (binding && binding.agentId !== target) throw new Error('binding_mismatch')
    const existing = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined
    if (existing) {
      if (existing.origin !== origin || existing.target !== target || existing.body_hash !== digest(body) || (bound && existing.target_binding !== bound)) throw new Error('Conflito de requestId')
      return existing
    }
    if (!this.connected(origin, target)) throw new Error('Cards não conectados')
    const queued = this.db.prepare("SELECT count(*) AS count FROM agent_requests WHERE target=? AND delivery_state='queued' AND outcome IN ('pending','unknown')").get(target) as { count: number }
    if (queued.count >= 32) throw new Error('Fila do alvo cheia')
    this.db.prepare('INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at,target_binding) VALUES(?,?,?,?,?,?,?)').run(id, origin, target, body, digest(body), Date.now(), bound ?? null)
    return this.get(id)
  }
  // An ask became the engine task `task` (kept in turn): handed over, as a confirmed delivery.
  engineStarted(id: string, task: string) {
    const now = Date.now()
    this.db.prepare("UPDATE agent_requests SET delivery_state='submitted',delivery_phase='confirmed',turn=?,attempted_at=COALESCE(attempted_at,?),confirmation=? WHERE id=? AND delivery_state='queued' AND outcome='pending'")
      .run(task, now, JSON.stringify({ source: 'engine', at: now, task }), id)
    return this.get(id)
  }
  // A send handed to the engine: nothing comes back for it, so it ends here; reason says whether it started a turn,
  // went into the running one (steered) or waits in the agent's queue.
  engineDelivered(id: string, delivery: 'started' | 'queued' | 'steered') {
    const now = Date.now()
    this.db.prepare("UPDATE agent_requests SET delivery_state=?,delivery_phase='confirmed',outcome='replied',reason=?,attempted_at=COALESCE(attempted_at,?),confirmation=? WHERE id=? AND outcome='pending' AND delivery_state='queued'")
      .run(delivery === 'queued' ? 'queued' : 'submitted', `engine_${delivery}`, now, JSON.stringify({ source: 'engine', at: now, delivery }), id)
    return this.get(id)
  }
  // The task's answer. After the request was given up as uncertain it is still its reply, late.
  engineReply(id: string, result: string) {
    result = capped(result, '\n[stcore: answer truncated]')
    const update = this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=CASE WHEN outcome='unknown' THEN 'late_reply' ELSE NULL END WHERE id=? AND outcome IN ('pending','unknown') AND result IS NULL").run(result, id)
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
  // The engine may have taken it: never sent again.
  uncertain(id: string, reason: string) {
    this.db.prepare("UPDATE agent_requests SET outcome='unknown',delivery_state='injected_unconfirmed',delivery_phase='unknown',attempted_at=COALESCE(attempted_at,?),reason=? WHERE id=? AND outcome='pending' AND delivery_phase<>'confirmed'").run(Date.now(), reason, id)
    return this.get(id)
  }
  // Its command is about to go to the engine: from here on, without an answer, the engine may have it (a boot that finds
  // this phase says unknown, not failed).
  attempted(id: string) { this.db.prepare("UPDATE agent_requests SET delivery_phase='attempted',attempted_at=? WHERE id=? AND outcome='pending' AND delivery_phase='queued'").run(Date.now(), id); return this.get(id) }
  // It never reached the engine, or the engine refused it.
  failDelivery(id: string, reason: string) { this.db.prepare("UPDATE agent_requests SET outcome='failed',delivery_phase='failed',reason=? WHERE id=? AND outcome='pending' AND delivery_phase IN ('queued','attempted')").run(reason, id); return this.get(id) }
}
