import { afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Requests } from '../requests'
import { migrate } from '../database'
import { DeliveryQueueSnapshot } from '../../../packages/protocol/delivery'
import { Dispatcher } from '../dispatcher'
import { SessionRegistry } from '../session-registry'
import { agentQueue } from '../agent-queue'
import { fakeTui } from './test-tui'
const databases:DatabaseSync[]=[]
it('rejects removed binary trust/version fields in the delivery protocol', () => {
  const schema = DeliveryQueueSnapshot.shape.delivery
  const delivery = { enabled: true, reason: null, blockedBy: [] }
  expect(schema.safeParse(delivery).success).toBe(true)
  for (const removed of [{ trust: { state: 'available', version: '9.0.0', sha256: 'a'.repeat(64) } }, { codexVersion: { state: 'untested', version: '9.0.0' } }]) {
    expect(schema.safeParse({ ...delivery, ...removed }).success).toBe(false)
  }
})
afterEach(()=>databases.splice(0).forEach(db=>db.close()))
function fixture(){
  const db=new DatabaseSync(':memory:');databases.push(db)
  const requests=new Requests(db),registry=new SessionRegistry('pipe'),workspaceId=randomUUID(),nodeId=randomUUID()
  const origin=registry.create(workspaceId,'claude'),shell=registry.create(workspaceId,'pwsh'),agent=registry.reserveInvocation(shell.id,'codex',process.cwd())
  agent.invocationState='running';registry.invocationStarted(agent.id)
  const names=[{nodeId,title:'Target',type:'terminal' as const,sessionId:shell.id}]
  const dispatcher=new Dispatcher(registry,requests,undefined,()=>names)
  const binding={workspaceId,nodeId,cardId:shell.id,agentId:agent.id,generation:agent.generation}
  const row=requests.send(origin.id,agent.id,'body');requests.delivery.bind(row.id,binding)
  const prepare=()=>{requests.delivery.transition(row.id,'prepare');requests.delivery.transition(row.id,'write');requests.delivery.transition(row.id,'ambiguous','test_unknown')}
  const input={requestId:row.id,binding,resolutionId:randomUUID(),action:'mark_delivered' as const}
  return{db,requests,registry,workspaceId,nodeId,origin,shell,agent,dispatcher,binding,row,prepare,input}
}
it('an uncertain paste confirmed later by its late Enter is pending again, with its confirmation (D56)',()=>{
  const f=fixture();f.prepare()
  expect(f.requests.delivery.transition(f.row.id,'confirm')).toMatchObject({delivery_phase:'confirmed',outcome:'pending',reason:'late_enter'})
  expect(JSON.parse(f.requests.get(f.row.id).confirmation!)).toMatchObject({source:'screen'})
  const other=f.requests.send(f.origin.id,f.agent.id,'other');f.requests.delivery.bind(other.id,f.binding)
  f.requests.delivery.transition(other.id,'prepare');f.requests.delivery.transition(other.id,'write');f.requests.delivery.transition(other.id,'ambiguous')
  f.requests.cancel(f.origin.id,other.id)
  expect(()=>f.requests.delivery.transition(other.id,'confirm')).toThrow('request_closed')
})
it('persists states, refuses failure after any write, recovers preparing/attempted without replay',()=>{
  const f=fixture();f.requests.delivery.transition(f.row.id,'prepare')
  expect(f.requests.get(f.row.id).attempt_id).toBeTruthy()
  const second=f.requests.send(f.origin.id,f.agent.id,'two');f.requests.delivery.bind(second.id,f.binding)
  f.requests.delivery.transition(second.id,'prepare');f.requests.delivery.transition(second.id,'write')
  expect(()=>f.requests.delivery.transition(second.id,'reject')).toThrow('forbidden')
  expect(f.requests.failDelivery(second.id,'no')).toMatchObject({delivery_phase:'attempted',outcome:'pending'})
  const recovered=new Requests(f.db)
  for(const id of [f.row.id,second.id])expect(recovered.get(id)).toMatchObject({delivery_phase:'unknown',reason:'app_restarted'})
  expect(recovered.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id,second.id])
})
it('keeps historical uncertainty visible without an active agent; confirms and manually resolves separately',async()=>{
  const f=fixture();f.prepare();f.registry.revoke(f.agent.id)
  const snapshot=DeliveryQueueSnapshot.parse(await f.dispatcher.rpc(f.origin,'queue:state',{workspaceId:f.workspaceId,nodeId:f.nodeId}))
  expect(snapshot).toMatchObject({agent:null,delivery:{enabled:false,blockedBy:[]},requests:[{binding:f.binding,deliveryState:'unknown'}]})
  const result=await f.dispatcher.rpc(f.origin,'delivery.resolve',f.input)
  expect(result).toMatchObject({state:'unknown',blocked:false,resolution:{action:'mark_delivered',source:'cli'}})
  expect(f.requests.get(f.row.id)).toMatchObject({delivery_phase:'unknown',confirmation:null})
  expect(await f.dispatcher.rpc(f.origin,'delivery.resolve',f.input)).toEqual(result)
})
it('refuses foreign origin/workspace/binding and resolution id reuse without mutation',async()=>{
  const f=fixture();f.prepare()
  await expect(f.dispatcher.rpc(f.agent,'delivery.resolve',f.input)).rejects.toThrow('request_forbidden')
  await expect(f.dispatcher.rpc(f.origin,'queue:state',{workspaceId:randomUUID(),nodeId:f.nodeId})).rejects.toThrow('request_forbidden')
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',{...f.input,binding:{...f.binding,generation:2}})).rejects.toThrow('binding_mismatch')
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id])
  await f.dispatcher.rpc(f.origin,'delivery.resolve',f.input)
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',{...f.input,action:'cancel',acknowledgeMayHaveBeenDelivered:true})).rejects.toThrow('resolution_conflict')
})
it('resends atomically to a captured live target with new ID; replays once even after that target ends',async()=>{
  const f=fixture();f.prepare()
  const input={...f.input,action:'resend',acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:f.binding}
  f.requests.connections=()=>false
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',input)).rejects.toThrow('permission_denied')
  expect(f.requests.get(f.row.id).resolution).toBeNull()
  expect(()=>f.requests.get(input.newRequestId)).toThrow()
  f.requests.connections=()=>true
  const result=await f.dispatcher.rpc(f.origin,'delivery.resolve',input)
  expect(f.requests.get(input.newRequestId)).toMatchObject({delivery_phase:'queued',replacement_of:f.row.id,body:'body'})
  f.registry.revoke(f.agent.id)
  expect(await f.dispatcher.rpc(f.origin,'delivery.resolve',input)).toEqual(result)
  expect(f.requests.delivery.list(f.workspaceId,f.nodeId)).toHaveLength(2)
})
it('rejects target replacement and conflicting request IDs without releasing the blocker',async()=>{
  const f=fixture();f.prepare()
  const input={...f.input,action:'resend',acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:{...f.binding,generation:9}}
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',input)).rejects.toThrow('agent_changed')
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',{...input,expectedTarget:f.binding,newRequestId:f.row.id})).rejects.toThrow('request_id_conflict')
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id])
})
it('cancel acknowledges possible delivery and retains a late reply without resurrecting the request',async()=>{
  const f=fixture();f.prepare()
  await f.dispatcher.rpc(f.origin,'delivery.resolve',{...f.input,action:'cancel',acknowledgeMayHaveBeenDelivered:true})
  f.requests.reply(f.agent.id,f.row.id,'late')
  expect(f.requests.get(f.row.id)).toMatchObject({delivery_phase:'unknown',outcome:'cancelled',late_result:'late'})
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([])
})
it('keeps other blockers and does not let a closed request initiate another attempt',async()=>{
  const f=fixture();f.prepare()
  const other=f.requests.send(f.origin.id,f.agent.id,'second');f.requests.delivery.bind(other.id,f.binding)
  f.requests.delivery.transition(other.id,'prepare');f.requests.delivery.transition(other.id,'write');f.requests.delivery.transition(other.id,'ambiguous')
  expect(await f.dispatcher.rpc(f.origin,'delivery.resolve',f.input)).toMatchObject({blocked:false})
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([other.id])
  const queued=f.requests.send(f.origin.id,f.agent.id,'cancelled');f.requests.cancel(f.origin.id,queued.id)
  expect(()=>f.requests.delivery.transition(queued.id,'prepare')).toThrow('request_closed')
})
it('rolls back both the new row and resolution when replacement persistence fails',async()=>{
  const f=fixture();f.prepare()
  f.db.exec("CREATE TRIGGER reject_replacement BEFORE UPDATE OF replacement_of ON agent_requests BEGIN SELECT RAISE(ABORT, 'storage_failure'); END")
  const input={...f.input,action:'resend',acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:f.binding}
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',input)).rejects.toThrow('storage_failure')
  expect(()=>f.requests.get(input.newRequestId)).toThrow()
  expect(f.requests.get(f.row.id).resolution).toBeNull()
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id])
  expect(f.db.prepare('SELECT count(*) AS n FROM delivery_resolutions').get()).toMatchObject({n:0})
})
it('blocks replacement execution at the same node, including after a new PTY',async()=>{
  const f=fixture();f.prepare();f.registry.revoke(f.shell.id)
  const shell=f.registry.create(f.workspaceId,'pwsh'),agent=f.registry.reserveInvocation(shell.id,'claude',process.cwd())
  agent.invocationState='running';agent.providerConfirmed=true
  const tui=fakeTui(f.registry)
  const dispatcher=new Dispatcher(f.registry,f.requests,undefined,()=>[{nodeId:f.nodeId,title:'same card',type:'terminal',sessionId:shell.id}],tui.tui)
  const sent=await dispatcher.rpc(f.origin,'send',{target:f.nodeId,body:'new',requestId:randomUUID()}) as {id:string}
  // The send itself started the pump (the fake TUI's waits are immediate).
  for(let i=0;i<1000&&f.requests.get(sent.id).delivery_phase!=='confirmed';i++)await Promise.resolve()
  expect(tui.pastes()).toEqual(['new'])
  expect(f.requests.get(sent.id)).toMatchObject({target:agent.id,delivery_phase:'confirmed'})
  expect(dispatcher.queueState({workspaceId:f.workspaceId,nodeId:f.nodeId})).toMatchObject({agent:{binding:{agentId:agent.id}},delivery:{blockedBy:[]}})
  await dispatcher.close()
})
it('migrates v4 records with results intact and does not rerun the migration',()=>{
  const db=new DatabaseSync(':memory:');databases.push(db)
  db.exec(`CREATE TABLE agent_requests(id TEXT PRIMARY KEY,origin TEXT,target TEXT,body TEXT,body_hash TEXT,delivery_state TEXT,outcome TEXT,reason TEXT,result TEXT,late_result TEXT,turn TEXT,candidate TEXT,created_at INTEGER);
    INSERT INTO agent_requests VALUES('old12345','a','b','body','hash','injected_unconfirmed','pending',NULL,'result',NULL,NULL,NULL,1);
    INSERT INTO agent_requests VALUES('old67890','a','b','body','hash','submitted','replied',NULL,'answer',NULL,'turn',NULL,2);
    PRAGMA user_version=4`)
  migrate(db);migrate(db)
  expect(db.prepare('SELECT delivery_phase,result FROM agent_requests ORDER BY created_at').all()).toEqual([{delivery_phase:'unknown',result:'result'},{delivery_phase:'confirmed',result:'answer'}])
})
it.each(['replied','cancelled'] as const)('recovery and target exit preserve %s without a confirmation hook or blocker',outcome=>{
  const f=fixture()
  f.requests.delivery.transition(f.row.id,'prepare')
  f.requests.delivery.transition(f.row.id,'write')
  if (outcome === 'replied') f.requests.reply(f.agent.id,f.row.id,'answer without hook')
  else f.requests.cancel(f.origin.id,f.row.id)
  const recovered=new Requests(f.db)
  expect(recovered.get(f.row.id)).toMatchObject({delivery_phase:'unknown',outcome})
  expect(recovered.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([])
  recovered.targetExited(f.agent.id)
  expect(recovered.get(f.row.id).outcome).toBe(outcome)
  expect(recovered.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([])
})
it.each(['replied','cancelled'] as const)('targetExited preserves %s directly from attempted',outcome=>{
  const f=fixture()
  f.requests.attempted(f.row.id)
  if (outcome === 'replied') f.requests.reply(f.agent.id,f.row.id,'answer without hook')
  else f.requests.cancel(f.origin.id,f.row.id)
  f.requests.targetExited(f.agent.id)
  expect(f.requests.get(f.row.id)).toMatchObject({delivery_phase:'unknown',outcome})
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([])
})
it('records target_exited for queued recovery and backfills only unequivocal direct legacy cards',()=>{
  const f=fixture()
  f.db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(f.workspaceId,'legacy',process.cwd(),JSON.stringify({nodes:[
    {id:f.nodeId,type:'terminal',data:{program:'codex',sessionId:f.agent.id}},
    {id:randomUUID(),type:'terminal',data:{program:'pwsh',sessionId:f.shell.id}}
  ],edges:[]}))
  f.db.prepare('UPDATE agent_requests SET target_binding=NULL WHERE id=?').run(f.row.id)
  const raw=f.requests.send(f.origin.id,f.agent.id,'uncertain legacy')
  f.requests.attempted(raw.id)
  const unmapped=f.requests.send(f.origin.id,f.agent.id,'unmapped')
  f.db.prepare('UPDATE agent_requests SET target=? WHERE id=?').run(randomUUID(),unmapped.id)
  const recovered=new Requests(f.db)
  expect(recovered.get(f.row.id)).toMatchObject({delivery_phase:'failed',reason:'target_exited'})
  expect(JSON.parse(recovered.get(raw.id).target_binding!)).toMatchObject({workspaceId:f.workspaceId,nodeId:f.nodeId,agentId:f.agent.id,generation:0})
  expect(recovered.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([raw.id])
  expect(recovered.get(unmapped.id).target_binding).toBeNull()
})
it('recovers legacy writers that only set delivery_state on an already-v5 database',()=>{
  const f=fixture()
  f.db.prepare("UPDATE agent_requests SET delivery_state='injected_unconfirmed' WHERE id=?").run(f.row.id)
  const recovered=new Requests(f.db)
  expect(recovered.get(f.row.id)).toMatchObject({delivery_phase:'unknown',outcome:'unknown',reason:'app_restarted'})
  expect(recovered.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id])
})
it('does not guess a legacy binding when the same target occurs in two cards',()=>{
  const f=fixture()
  f.db.prepare('UPDATE agent_requests SET target_binding=NULL WHERE id=?').run(f.row.id)
  f.db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(f.workspaceId,'ambiguous',process.cwd(),JSON.stringify({nodes:[
    {id:f.nodeId,type:'terminal',data:{program:'codex',sessionId:f.agent.id}},
    {id:randomUUID(),type:'terminal',data:{program:'codex',sessionId:f.agent.id}}
  ],edges:[]}))
  expect(new Requests(f.db).get(f.row.id).target_binding).toBeNull()
})
it('shows and resolves a previous execution blocker in the current v4 Fila of a replacement PTY',async()=>{
  const f=fixture()
  f.prepare()
  f.registry.revoke(f.shell.id)
  const replacement=f.registry.create(f.workspaceId,'claude')
  f.db.prepare('INSERT INTO workspaces(id,name,cwd,layout) VALUES(?,?,?,?)').run(f.workspaceId,'same node',process.cwd(),JSON.stringify({nodes:[
    {id:f.nodeId,type:'terminal',data:{program:'claude',sessionId:replacement.id}}
  ],edges:[]}))
  const queue=agentQueue({registry:f.registry,requests:f.requests,delivery:()=>({enabled:true,reason:null})})
  expect(queue.snapshot(replacement.id)).toMatchObject({agent:{invocationId:replacement.id},requests:[{id:f.row.id}],delivery:{enabled:true,reason:null}})
  expect(()=>queue.row(replacement.id,f.agent.id,f.row.id)).toThrow('agent_changed')
  const other=f.registry.create(f.workspaceId,'claude')
  expect(()=>queue.row(other.id,other.id,f.row.id)).toThrow('Pedido não pertence')
  const row=queue.row(replacement.id,replacement.id,f.row.id)
  f.requests.resolveUnknown(row.id)
  expect(queue.snapshot(replacement.id)).toMatchObject({requests:[],delivery:{enabled:true}})
  const pending=f.requests.send(f.origin.id,replacement.id,'next')
  const tui=fakeTui(f.registry)
  const dispatcher=new Dispatcher(f.registry,f.requests,undefined,
    ()=>[{nodeId:f.nodeId,title:'same node',type:'terminal',sessionId:replacement.id}],tui.tui)
  await dispatcher.pump(replacement.id)
  expect(tui.pastes()).toEqual(['next'])
  expect(f.requests.get(pending.id).delivery_phase).toBe('confirmed')
  await dispatcher.close()
})
it('limits delivery history to the newest 200 while returning every unresolved blocker',()=>{
  const f=fixture()
  const insert=f.db.prepare("INSERT INTO agent_requests(id,origin,target,body,body_hash,created_at,delivery_phase,target_binding,outcome) VALUES(?,?,?,'x','x',?,'unknown',?,'unknown')")
  for(let i=0;i<205;i++)insert.run(randomUUID(),f.origin.id,f.agent.id,i,JSON.stringify(f.binding))
  expect(f.requests.delivery.list(f.workspaceId,f.nodeId)).toHaveLength(200)
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toHaveLength(205)
})
it('returns stable errors for a missing request or a target that no longer has an agent',async()=>{
  const f=fixture()
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',{...f.input,requestId:randomUUID()})).rejects.toThrow('unknown_request')
  f.prepare()
  f.registry.revoke(f.agent.id)
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',{...f.input,action:'resend',acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:f.binding})).rejects.toThrow('target_unavailable')
  expect(f.requests.delivery.blockedBy(f.workspaceId,f.nodeId)).toEqual([f.row.id])
})
it('turns a write the PTY refused, after the attempt was recorded, into resolvable uncertainty instead of a pending injection',async()=>{
  const f=fixture()
  f.agent.providerConfirmed=true
  const tui=fakeTui(f.registry,{write:()=>{throw new Error('target_spawn_failed')}})
  const dispatcher=new Dispatcher(f.registry,f.requests,undefined,()=>[{nodeId:f.nodeId,title:'target',type:'terminal',sessionId:f.shell.id}],tui.tui)
  await dispatcher.pump(f.agent.id)
  expect(tui.writes).toEqual([])
  expect(f.requests.get(f.row.id)).toMatchObject({delivery_phase:'unknown',outcome:'unknown',reason:'target_spawn_failed'})
  expect(f.requests.resolveUnknown(f.row.id).operator_resolved_at).toBeTruthy()
  await dispatcher.close()
})
it.each(['mark_delivered','cancel','resend'] as const)('%s resolution schedules delivery immediately without the interval',async action=>{
  const f=fixture()
  f.prepare()
  f.agent.providerConfirmed=true
  const pending=action==='resend'?null:f.requests.send(f.origin.id,f.agent.id,'next')
  const tui=fakeTui(f.registry)
  const dispatcher=new Dispatcher(f.registry,f.requests,undefined,()=>[{nodeId:f.nodeId,title:'target',type:'terminal',sessionId:f.shell.id}],tui.tui)
  const input=action==='mark_delivered'?f.input:action==='cancel'?{...f.input,action,acknowledgeMayHaveBeenDelivered:true}:
    {...f.input,action,acknowledgeDuplicateRisk:true,newRequestId:randomUUID(),expectedTarget:f.binding}
  const result=await dispatcher.rpc(f.origin,'delivery.resolve',input) as {replacementRequestId:string|null}
  const next=pending?.id??result.replacementRequestId!
  // The resolution itself started the pump; nothing here calls it (the fake TUI's waits are immediate).
  for(let i=0;i<1000&&f.requests.get(next).delivery_phase!=='confirmed';i++)await Promise.resolve()
  expect(tui.pastes()).toEqual([f.requests.get(next).body])
  expect(f.requests.get(next).delivery_phase).toBe('confirmed')
  await dispatcher.close()
})
