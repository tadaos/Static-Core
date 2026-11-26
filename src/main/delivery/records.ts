import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { DeliveryBinding, ResolveDelivery, ResolveDeliveryResult, type DeliveryQueueSnapshot } from '../../../packages/protocol/delivery'
import { transitionDelivery, type DeliveryEvent } from './states'
import type { Requests, Request } from '../requests'

export const readJson = <T>(value: string | null | undefined): T | null => value ? JSON.parse(value) as T : null
export function sameBinding(a: DeliveryBinding | null, b: DeliveryBinding): boolean {
  return !!a && a.workspaceId===b.workspaceId && a.nodeId===b.nodeId && a.cardId===b.cardId && a.agentId===b.agentId && a.generation===b.generation
}
export class DeliveryRecords {
  constructor(private db: DatabaseSync, private requests: Requests) {}
  send(origin:string,binding:DeliveryBinding,body:string,id:string,askBack=false) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row=this.requests.send(origin,binding.agentId,body,id,askBack)
      this.bind(row.id,binding)
      this.db.exec('COMMIT');return this.requests.get(row.id)
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  bind(id: string, input: DeliveryBinding) {
    const binding=DeliveryBinding.parse(input), row=this.requests.get(id)
    if(row.target!==binding.agentId)throw new Error('binding_mismatch')
    const before=readJson<DeliveryBinding>(row.target_binding)
    if(before && !sameBinding(before,binding))throw new Error('binding_mismatch')
    this.db.prepare('UPDATE agent_requests SET target_binding=? WHERE id=?').run(JSON.stringify(binding),id)
  }
  list(workspaceId:string,nodeId:string): Request[] {
    return this.db.prepare("SELECT * FROM agent_requests WHERE json_extract(target_binding,'$.workspaceId')=? AND json_extract(target_binding,'$.nodeId')=? ORDER BY created_at DESC,rowid DESC LIMIT 200").all(workspaceId,nodeId) as Request[]
  }
  cardNode(workspaceId:string,cardId:string): string | undefined {
    const nodes = this.db.prepare(`SELECT json_extract(n.value,'$.id') AS id FROM workspaces w,
      json_each(w.layout,'$.nodes') n WHERE w.id=? AND json_extract(n.value,'$.type')='terminal'
      AND json_extract(n.value,'$.data.sessionId')=?`).all(workspaceId,cardId)
    if (nodes.length === 1) return String(nodes[0].id)
    if (nodes.length > 1) return undefined
    const bindings = this.db.prepare(`SELECT DISTINCT json_extract(target_binding,'$.nodeId') AS id
      FROM agent_requests WHERE json_extract(target_binding,'$.workspaceId')=?
      AND json_extract(target_binding,'$.cardId')=?`).all(workspaceId,cardId)
    return bindings.length === 1 ? String(bindings[0].id) : undefined
  }
  backfillLegacy(): void {
    const nodes = this.db.prepare(`SELECT w.id AS workspaceId, json_extract(n.value,'$.id') AS nodeId,
      json_extract(n.value,'$.data.sessionId') AS target FROM workspaces w,json_each(w.layout,'$.nodes') n
      WHERE json_extract(n.value,'$.type')='terminal' AND
      COALESCE(json_extract(n.value,'$.data.program'),json_extract(n.value,'$.data.title')) IN ('claude','codex')`).all() as {workspaceId:string;nodeId:string;target:string}[]
    const byTarget = new Map<string, typeof nodes>()
    for (const node of nodes) byTarget.set(node.target,[...(byTarget.get(node.target)??[]),node])
    const update = this.db.prepare('UPDATE agent_requests SET target_binding=? WHERE target=? AND target_binding IS NULL')
    for (const [target,matches] of byTarget) {
      if (matches.length !== 1) continue
      const node = matches[0]
      // v4 did not save the execution generation: 0 denotes an archived binding, never a live execution.
      const binding = DeliveryBinding.safeParse({workspaceId:node.workspaceId,nodeId:node.nodeId,cardId:target,agentId:target,generation:0})
      if (binding.success) update.run(JSON.stringify(binding.data),target)
    }
  }
  blockedBy(workspaceId:string,nodeId:string): string[] {
    // Legacy name: enumerate unresolved WARNINGS for history/operator actions.
    // Maestri mode callers must not use this list as a delivery lock.
    return this.db.prepare("SELECT id FROM agent_requests WHERE json_extract(target_binding,'$.workspaceId')=? AND json_extract(target_binding,'$.nodeId')=? AND delivery_phase='unknown' AND operator_resolved_at IS NULL AND outcome NOT IN ('replied','cancelled') ORDER BY created_at,rowid").all(workspaceId,nodeId).map(row=>String(row.id))
  }
  transition(id:string,event:DeliveryEvent,reason:string|null=null) {
    const row=this.requests.get(id)
    if(row.outcome==='cancelled' || row.outcome==='failed' || (row.outcome==='replied' && event!=='confirm'))throw new Error('request_closed')
    const next=transitionDelivery(row.delivery_phase??'queued',event,reason)
    if(row.resolution)throw new Error('already_resolved')
    const legacy=next.state==='confirmed'?'submitted':['queued','attempting','failed'].includes(next.state)?'queued':'injected_unconfirmed'
    // D56: an uncertain paste confirmed later (its late Enter taken) is pending again, so its reply is observed.
    const late=row.delivery_phase==='unknown' && event==='confirm' && row.outcome==='unknown'
    const outcome=next.state==='unknown'?'unknown':next.state==='failed'?'failed':late?'pending':row.outcome
    if(late)next.reason=next.reason??'late_enter'
    this.db.prepare('UPDATE agent_requests SET delivery_phase=?,delivery_state=?,reason=?,outcome=?,attempt_id=COALESCE(attempt_id,?),attempted_at=COALESCE(attempted_at,?),confirmation=CASE WHEN ? THEN ? ELSE confirmation END WHERE id=?').run(next.state,legacy,next.reason,outcome,event==='prepare'?randomUUID():null,event==='write'?Date.now():null,event==='confirm'?1:0,JSON.stringify({ source: 'screen', at: Date.now() }),id)
    if (next.state === 'confirmed' && row.delivery_phase !== 'confirmed') this.requests.linkActivity?.(row.origin, row.target)
    return this.requests.get(id)
  }
  snapshot(row:Request): DeliveryQueueSnapshot['requests'][number] {
    return {id:row.id,origin:row.origin,target:row.target,binding:readJson(row.target_binding),deliveryState:row.delivery_phase??'queued',
      outcome:row.outcome,attemptId:row.attempt_id??null,attemptedAt:row.attempted_at??null,reason:row.reason,createdAt:row.created_at,
      result:row.result,lateResult:row.late_result,candidate:row.candidate,confirmation:readJson(row.confirmation),resolution:readJson(row.resolution),replacementOf:row.replacement_of??null}
  }
  // currentTarget is checked only for a NEW resend, not for an idempotent replay.
  resolve(raw:unknown, authority:{actor:string;workspaceId:string;source:'cli'|'desktop';currentTarget?:()=>DeliveryBinding|undefined}): ResolveDeliveryResult {
    const input=ResolveDelivery.parse(raw)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row=this.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(input.requestId) as Request | undefined
      if (!row) throw new Error('unknown_request')
      if(input.binding.workspaceId!==authority.workspaceId || (authority.source==='cli' && row.origin!==authority.actor))throw new Error('request_forbidden')
      if(!sameBinding(readJson(row.target_binding),input.binding))throw new Error('binding_mismatch')
      // Schema parsing fixes key order before serialization, independent of wire property order.
      const payload=JSON.stringify(input), actor=`${authority.source}:${authority.actor}`
      const prior=this.db.prepare('SELECT * FROM delivery_resolutions WHERE id=?').get(input.resolutionId) as {payload:string;actor:string;result:string}|undefined
      if(prior){
        if(prior.payload!==payload || prior.actor!==actor)throw new Error('resolution_conflict')
        const result=ResolveDeliveryResult.parse(JSON.parse(prior.result));this.db.exec('COMMIT');return result
      }
      if(row.resolution || row.operator_resolved_at)throw new Error('already_resolved')
      if(row.delivery_phase!=='unknown' || row.outcome==='cancelled' || row.outcome==='replied')throw new Error('not_unknown')
      let replacement:string|null=null
      if(input.action==='resend') {
        if(input.newRequestId===row.id)throw new Error('request_id_conflict')
        const currentTarget = authority.currentTarget?.()
        if (!currentTarget) throw new Error('target_unavailable')
        if (!sameBinding(currentTarget,input.expectedTarget)) throw new Error('agent_changed')
        if(input.expectedTarget.workspaceId!==authority.workspaceId)throw new Error('request_forbidden')
        if(!this.requests.connected(row.origin,input.expectedTarget.agentId))throw new Error('permission_denied')
        if(this.db.prepare('SELECT 1 FROM agent_requests WHERE id=?').get(input.newRequestId))throw new Error('request_id_conflict')
        this.requests.send(row.origin,input.expectedTarget.agentId,row.body,input.newRequestId)
        this.bind(input.newRequestId,input.expectedTarget)
        this.db.prepare('UPDATE agent_requests SET replacement_of=? WHERE id=?').run(row.id,input.newRequestId)
        replacement=input.newRequestId
      }
      const resolution={id:input.resolutionId,action:input.action,at:Date.now(),source:authority.source,replacementRequestId:replacement}
      this.db.prepare('UPDATE agent_requests SET resolution=?,operator_resolved_at=?,outcome=? WHERE id=?').run(JSON.stringify(resolution),resolution.at,input.action==='cancel'?'cancelled':row.outcome,row.id)
      const result=ResolveDeliveryResult.parse({requestId:row.id,state:'unknown',resolution,replacementRequestId:replacement,blocked:false})
      this.db.prepare('INSERT INTO delivery_resolutions VALUES(?,?,?,?,?)').run(input.resolutionId,row.id,payload,actor,JSON.stringify(result))
      this.db.exec('COMMIT');return result
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
}
