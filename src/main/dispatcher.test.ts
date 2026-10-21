import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Requests, renderEnvelope } from './requests'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
it('binds authenticated hooks, exact envelope and turn, refuses foreign/subagent payload', () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','codex'), dispatcher = new Dispatcher(registry,requests), providerId = randomUUID()
  try {
    dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId}})
    expect(b.providerId).toBe(providerId); expect(b.bootstrapped).toBe(false)
    requests.grant(a.id,b.id,'ask'); const row = requests.send(a.id,b.id,'hello')
    dispatcher.hook(b,{event:'UserPromptSubmit',payload:{session_id:providerId,prompt:renderEnvelope(row),turn_id:'turn'}})
    expect(requests.get(row.id).delivery_state).toBe('submitted')
    dispatcher.hook(b,{event:'Stop',payload:{session_id:providerId,turn_id:'other',last_assistant_message:'wrong'}})
    expect(requests.get(row.id).candidate).toBeNull()
    expect(() => dispatcher.hook(b,{event:'Stop',payload:{session_id:randomUUID()}})).toThrow('mismatch')
    expect(() => dispatcher.hook(b,{event:'SessionStart',payload:{session_id:providerId,agent_id:'child'}})).toThrow('Subagent')
  } finally { dispatcher.close(); db.close() }
})
it('serializes target delivery, pause and queued cancel; never replays uncertain attempt', async () => {
  const db = new DatabaseSync(':memory:'), requests = new Requests(db), registry = new SessionRegistry('pipe')
  const a = registry.create('w','claude'), b = registry.create('w','claude'); b.bootstrapped=true
  requests.grant(a.id,b.id,'ask'); const first = requests.send(a.id,b.id,'one'), second = requests.send(a.id,b.id,'two')
  let attempts=0
  const dispatcher = new Dispatcher(registry,requests,{claude:async input => { input.onAttempt(); attempts++; return {state:'unknown',reason:'paste_not_confirmed'} }})
  try {
    dispatcher.pause(b.id,true); await dispatcher.pump(b.id); expect(attempts).toBe(0)
    await dispatcher.rpc(a,'cancel',{requestId:second.id}); expect(requests.get(second.id).outcome).toBe('cancelled')
    b.paused=false; await Promise.all([dispatcher.pump(b.id),dispatcher.pump(b.id)])
    expect(attempts).toBe(1); expect(requests.get(first.id).outcome).toBe('unknown')
    await dispatcher.pump(b.id); expect(attempts).toBe(1)
    await expect(dispatcher.rpc(a,'cancel',{requestId:first.id})).rejects.toThrow('already attempted')
  } finally { dispatcher.close(); db.close() }
})
