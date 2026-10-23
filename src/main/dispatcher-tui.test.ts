import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { Requests, type Request } from './requests'
import { createClaudeAdapter } from './delivery/claude'
import { createCodexAdapter } from './delivery/codex'
import { inspection, pasted } from './delivery/test-screens'
import { codexInspection } from './delivery/codex.test-screens'

for (const provider of ['claude','codex'] as const) {
  it(`${provider}: a new card delivers without a human turn; only the exact root hook confirms`, async () => {
    const db = new DatabaseSync(':memory:')
    const registry = new SessionRegistry('pipe')
    const requests = new Requests(db)
    const workspace = randomUUID()
    const origin = registry.create(workspace, 'claude')
    const shell = registry.create(workspace, 'pwsh')
    const target = registry.reserveInvocation(shell.id, provider, process.cwd())
    target.version = 'unlisted-version'
    registry.invocationStarted(target.id)
    target.invocationState = 'running'
    const providerId = randomUUID()
    const nodeId = randomUUID()
    let clock = 100000
    let content: string | undefined
    let entered = false
    const writes: string[] = []
    const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [
      {nodeId,title:'target',type:'terminal',sessionId:shell.id}
    ], {
      deliveryLaunchBaseline: () => ({promptRevision:1,promptSeq:1}),
      preset: () => ({delivery:'tui',detector:provider,hooks:true}),
      adapters: {claude:createClaudeAdapter({submitValidated:true}),codex:createCodexAdapter({submitValidated:true})},
      terminal: {
        now: () => clock,
        async sleep(ms) {
          clock += ms
          if (entered) {
            const payload = {session_id:providerId,prompt:content,[provider==='claude'?'prompt_id':'turn_id']:'request-turn'}
            expect(() => dispatcher.hook(target,{event:'UserPromptSubmit',payload:{...payload,agent_id:'child'}})).toThrow('Subagent')
            dispatcher.hook(target,{event:'UserPromptSubmit',payload:{...payload,prompt:content+' changed'}})
            expect(requests.pendingTarget(target.id)[0].delivery_phase).toBe('attempted')
            dispatcher.hook(target,{event:'UserPromptSubmit',payload})
          }
        },
        async inspect() {
          return provider === 'claude' ? content === undefined ? inspection() : pasted(content) : codexInspection(content)
        },
        write(_id, text) {
          writes.push(text)
          expect(requests.pendingTarget(target.id)[0].delivery_phase).toBe('attempted')
          if (text === '\r') entered = true
          else content = text.slice(6,-6)
        }
      }
    })
    requests.grant(origin.id,target.id,'ask')
    const row = await dispatcher.rpc(origin,'send',{target:nodeId,body:'first request',requestId:randomUUID()}) as Request
    try {
      dispatcher.hook(target,{event:'SessionStart',payload:{session_id:providerId}})
      // hook schedules pump synchronously; close drains the same in-flight task after it finishes.
      for (let i=0;i<100 && requests.get(row.id).delivery_phase!=='confirmed';i++) await Promise.resolve()
      expect(requests.get(row.id).delivery_phase).toBe('confirmed')
      expect(writes).toHaveLength(2)
      expect(writes[1]).toBe('\r')
      expect(target.providerConfirmed).toBe(true)
      expect(dispatcher.deliveryStatus(target.id)).toMatchObject({enabled:true,reason:null})
    } finally {
      await dispatcher.close()
      db.close()
    }
  })
}

it.each(['modal','truncated','paste-only'] as const)('keeps %s safe without blind Enter or replay', async mode => {
  const db = new DatabaseSync(':memory:')
  const registry = new SessionRegistry('pipe')
  const requests = new Requests(db)
  const workspace = randomUUID()
  const origin = registry.create(workspace,'claude')
  const target = registry.create(workspace,'codex')
  const nodeId = randomUUID()
  let clock = 100000
  let content: string | undefined
  const writes:string[] = []
  const dispatcher = new Dispatcher(registry,requests,{},undefined,()=>[{nodeId,title:'target',type:'terminal',sessionId:target.id}],{
    deliveryLaunchBaseline:()=>({promptRevision:1,promptSeq:1}),
    preset:()=>({delivery:'tui',detector:'codex',hooks:true}),
    adapters:{codex:createCodexAdapter({submitValidated:mode!=='paste-only'})},
    terminal:{
      now:()=>clock,
      sleep:async ms=>{clock+=ms},
      pasteTimeoutMs:300,
      inspect:async()=>{
        const raw = codexInspection(content)
        if(mode==='modal') raw.lines[0]='Enter to select'
        return raw
      },
      write:(_id,text)=>{
        writes.push(text)
        content=mode==='truncated'?'truncated':text.slice(6,-6)
      }
    }
  })
  registry.bind(target.id,randomUUID())
  requests.grant(origin.id,target.id,'ask')
  const row = requests.send(origin.id,target.id,'request')
  try {
    await dispatcher.pump(target.id)
    expect(writes).not.toContain('\r')
    expect(requests.get(row.id).delivery_phase).toBe(mode==='modal'?'queued':'unknown')
    const before=writes.length
    await dispatcher.pump(target.id)
    expect(writes).toHaveLength(before)
  } finally {
    await dispatcher.close()
    db.close()
  }
})
