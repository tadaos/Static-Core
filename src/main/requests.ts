import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { migrate } from './database'
import { DeliveryRecords } from './delivery/records'
import { migrateDelivery } from './delivery/states'
import type { DeliveryState } from '../../packages/protocol/delivery'
import { ASK_BACK_REASON, SCREEN_REPLY_REASON, ScreenReplyStopReason } from '../../packages/protocol/delivery'
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export type Delivery = 'queued' | 'injected_unconfirmed' | 'submitted'
export type Outcome = 'pending' | 'replied' | 'unknown' | 'failed' | 'cancelled'
export type Request = { id: string; origin: string; target: string; body: string; body_hash: string; delivery_state: Delivery; outcome: Outcome; reason: string | null; result: string | null; late_result: string | null; turn: string | null; candidate: string | null; created_at: number; operator_resolved_at?: number|null; client_deadline_at?:number|null;
  delivery_phase?: DeliveryState; target_binding?:string|null; attempt_id?:string|null; attempted_at?:number|null; confirmation?:string|null; resolution?:string|null; replacement_of?:string|null }
// The transport name stays for compatibility; user-visible prompts are only the sender's literal body.
export function renderEnvelope(request: Request, _originTitle?: string) {
  return request.body
}
export function normalizePrompt(provider: string, prompt: string) {
  if (provider !== 'claude') return prompt
  return /^\s*<pasted_content id="([A-Za-z0-9_-]{1,64})">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="\1">\s*$/.exec(prompt)?.[2] ?? prompt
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
    // Processes do not survive app shutdown. Never resume uncertain delivery on restart.
    db.exec(`UPDATE agent_requests SET
      outcome=CASE WHEN delivery_phase='queued' THEN 'failed' ELSE 'unknown' END,
      reason=CASE WHEN delivery_phase='queued' THEN 'target_exited' ELSE 'app_restarted' END
      WHERE outcome IN ('pending','unknown');
      UPDATE agent_requests SET delivery_phase='unknown' WHERE delivery_phase IN ('attempting','attempted');
      UPDATE agent_requests SET delivery_phase='failed' WHERE delivery_phase='queued' AND outcome='failed'`)
    this.delivery.backfillLegacy()
  }
  get(id: string): Request { const row = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined; if (!row) throw new Error('Pedido inexistente'); return row }
  list(actor?: string): Request[] { return this.db.prepare(actor ? 'SELECT * FROM agent_requests WHERE origin=? OR target=? ORDER BY created_at DESC LIMIT 200' : 'SELECT * FROM agent_requests ORDER BY created_at DESC LIMIT 200').all(...(actor ? [actor, actor] : [])) as Request[] }
  pendingTarget(target: string): Request[] { return this.db.prepare("SELECT * FROM agent_requests WHERE target=? AND outcome IN ('pending','unknown') ORDER BY created_at,rowid").all(target) as Request[] }
  grant(origin: string, target: string, capability: 'ask' | 'read-note' | 'edit-note' | 'portal') {
    if (origin === target) throw new Error('Conexão para a própria sessão recusada')
    this.db.prepare('INSERT OR IGNORE INTO capabilities VALUES(?,?,?)').run(origin, target, capability)
  }
  permits(origin: string, target: string, capability: string) { return !!this.db.prepare('SELECT 1 FROM capabilities WHERE origin=? AND target=? AND capability=?').get(origin, target, capability) }
  revoke(origin: string, target: string) { this.db.prepare('DELETE FROM capabilities WHERE origin=? AND target=?').run(origin, target) }
  revokeSession(id:string) { this.db.prepare('DELETE FROM capabilities WHERE origin=? OR target=?').run(id,id) }
  send(origin: string, target: string, body: string, id: string = randomUUID(), askBack = false) {
    if (typeof body !== 'string' || Buffer.byteLength(body) > 32768 || !/^[\w-]{8,80}$/.test(id)) throw new Error('Pedido inválido ou grande demais')
    const existing = this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Request | undefined
    if (existing) {
      if (existing.origin !== origin || existing.target !== target || existing.body_hash !== digest(body)) throw new Error('Conflito de requestId')
      return existing
    }
    if (!this.permits(origin, target, 'ask')) throw new Error('Edge não concede ask')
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
      AND (outcome='pending' OR (outcome='replied' AND reason=?))
      ORDER BY CASE WHEN outcome='pending' THEN 0 ELSE 1 END,created_at DESC,rowid DESC LIMIT 1`).get(actor, recipient, SCREEN_REPLY_REASON) as Request | undefined
    if (!row) return
    if (row.reason === SCREEN_REPLY_REASON) { this.reply(actor, row.id, result); return }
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
    return true
  }
  stop(target: string, turn: string, candidate: string) {
    this.db.prepare("UPDATE agent_requests SET candidate=? WHERE target=? AND turn=? AND delivery_state='submitted'").run(candidate.slice(0, 32768), target, turn)
  }
  screenReply(id: string, result: string) {
    const marker = '\n[stcore: viewport truncated]'
    if (Buffer.byteLength(result) > 131072) {
      const bytes = Buffer.from(result)
      let end = 131072 - Buffer.byteLength(marker)
      // If the next byte continues a character, exclude its incomplete prefix.
      while ((bytes[end] & 0xc0) === 0x80) end--
      result = bytes.subarray(0, end).toString('utf8') + marker
    }
    // An explicit reply/cancel/deadline during inspection wins this compare-and-set.
    this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=? WHERE id=? AND outcome='pending' AND delivery_phase='confirmed' AND result IS NULL AND resolution IS NULL AND operator_resolved_at IS NULL").run(result, SCREEN_REPLY_REASON, id)
    return this.get(id)
  }
  unverifiedEnter(id: string) {
    this.db.prepare("UPDATE agent_requests SET reason='paste_unverified_enter' WHERE id=? AND outcome='pending' AND delivery_phase='attempted'").run(id)
  }
  stopScreenReply(id: string, reason: ScreenReplyStopReason) {
    this.db.prepare("UPDATE agent_requests SET outcome='unknown',reason=? WHERE id=? AND outcome='pending' AND delivery_phase='confirmed'").run(ScreenReplyStopReason.parse(reason), id)
  }
  expireScreenReplies(now = Date.now()) {
    this.db.prepare("UPDATE agent_requests SET outcome='unknown',reason='screen_reply_timeout' WHERE outcome='pending' AND delivery_phase='confirmed' AND COALESCE(json_extract(confirmation,'$.at'),attempted_at,created_at)<=?").run(now - 900000)
  }
  reply(actor: string, id: string, result: string) {
    const row = this.get(id)
    if (actor !== row.target) throw new Error('Somente o alvo responde')
    if (Buffer.byteLength(result) > 131072) throw new Error('Resposta grande demais')
    if (row.reason === SCREEN_REPLY_REASON) {
      if (row.late_result !== null && row.late_result !== result) throw new Error('Resposta tardia conflitante')
      this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=?').run(result, id)
      return this.get(id)
    }
    if (row.result !== null) { if (row.result !== result) throw new Error('Resposta conflitante'); return row }
    if (row.outcome === 'cancelled' || row.outcome === 'failed') {
      if (row.late_result !== null && row.late_result !== result) throw new Error('Resposta tardia conflitante')
      this.db.prepare('UPDATE agent_requests SET late_result=? WHERE id=?').run(result, id)
    } else this.db.prepare("UPDATE agent_requests SET outcome='replied',result=?,reason=? WHERE id=?").run(result, row.outcome === 'unknown' || row.client_deadline_at ? 'late_reply' : null, id)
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
  targetExited(target: string) {
    this.db.prepare("UPDATE agent_requests SET outcome=CASE WHEN delivery_phase='queued' THEN 'failed' ELSE 'unknown' END,reason='target_exited' WHERE target=? AND outcome IN ('pending','unknown')").run(target)
    this.db.prepare("UPDATE agent_requests SET delivery_phase=CASE WHEN delivery_phase='queued' AND outcome='failed' THEN 'failed' WHEN delivery_phase IN ('attempting','attempted') THEN 'unknown' ELSE delivery_phase END WHERE target=?").run(target)
  }
}
