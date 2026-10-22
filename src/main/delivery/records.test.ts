import { afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Requests } from '../requests'
import { migrate } from '../database'
import { DeliveryQueueSnapshot } from '../../../packages/protocol/delivery'
import { Dispatcher } from '../dispatcher'
import { SessionRegistry } from '../session-registry'
const databases:DatabaseSync[]=[]
afterEach(()=>databases.splice(0).forEach(db=>db.close()))
function fixture(){
  const db=new DatabaseSync(':memory:');databases.push(db)
  const requests=new Requests(db),registry=new SessionRegistry('pipe'),workspaceId=randomUUID(),nodeId=randomUUID()
  const origin=registry.create(workspaceId,'claude'),shell=registry.create(workspaceId,'pwsh'),agent=registry.reserveInvocation(shell.id,'codex',process.cwd())
  agent.invocationState='running';registry.invocationStarted(agent.id)
  const names=[{nodeId,title:'Target',type:'terminal' as const,sessionId:shell.id}]
  const dispatcher=new Dispatcher(registry,requests,{},undefined,()=>names)
  const binding={workspaceId,nodeId,cardId:shell.id,agentId:agent.id,generation:agent.generation}
  requests.grant(origin.id,agent.id,'ask')
  const row=requests.send(origin.id,agent.id,'body');requests.delivery.bind(row.id,binding)
  const prepare=()=>{requests.delivery.transition(row.id,'prepare');requests.delivery.transition(row.id,'write');requests.delivery.transition(row.id,'ambiguous','test_unknown')}
  const input={requestId:row.id,binding,resolutionId:randomUUID(),action:'mark_delivered' as const}
  return{db,requests,registry,workspaceId,nodeId,origin,shell,agent,dispatcher,binding,row,prepare,input}
}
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
  expect(snapshot).toMatchObject({agent:null,delivery:{enabled:false,blockedBy:[f.row.id]},requests:[{binding:f.binding,deliveryState:'unknown'}]})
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
  f.requests.revoke(f.origin.id,f.agent.id)
  await expect(f.dispatcher.rpc(f.origin,'delivery.resolve',input)).rejects.toThrow('permission_denied')
  expect(f.requests.get(f.row.id).resolution).toBeNull()
  expect(()=>f.requests.get(input.newRequestId)).toThrow()
  f.requests.grant(f.origin.id,f.agent.id,'ask')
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
  expect(await f.dispatcher.rpc(f.origin,'delivery.resolve',f.input)).toMatchObject({blocked:true})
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
  agent.invocationState='running';agent.providerConfirmed=true;agent.bootstrapped=true
  let writes=0
  const dispatcher=new Dispatcher(f.registry,f.requests,{claude:async input=>{input.onAttempt();writes++;return{state:'attempted'}}},undefined,()=>[{nodeId:f.nodeId,title:'same card',type:'terminal',sessionId:shell.id}])
  f.requests.grant(f.origin.id,agent.id,'ask')
  await dispatcher.rpc(f.origin,'send',{target:f.nodeId,body:'new',requestId:randomUUID()})
  await dispatcher.pump(agent.id)
  expect(writes).toBe(0)
  expect(dispatcher.queueState({workspaceId:f.workspaceId,nodeId:f.nodeId})).toMatchObject({agent:{binding:{agentId:agent.id}},delivery:{blockedBy:[f.row.id]}})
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
