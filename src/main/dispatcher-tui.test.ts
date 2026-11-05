import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { Requests, type Request } from './requests'
import { createClaudeAdapter } from './delivery/claude'
import { createCodexAdapter } from './delivery/codex'
import { inspection, pasted } from './delivery/test-screens'
import { codexInspection, codexMenuInspection } from './delivery/codex.test-screens'
import type { CaptureEntry } from './delivery/attempt-capture'

it('captures not-ready reason transitions once per terminal, including a changed reason (D72)', async () => {
  const db = new DatabaseSync(':memory:')
  const registry = new SessionRegistry('pipe')
  const requests = new Requests(db)
  const workspace = randomUUID()
  const origin = registry.create(workspace, 'claude')
  const target = registry.create(workspace, 'codex')
  const nodeId = randomUUID()
  let clock = 100000
  let reason = 'no_composer'
  const captured: CaptureEntry[] = []
  const raw = codexInspection()
  const dispatcher = new Dispatcher(registry, requests, {}, undefined,
    () => [{ nodeId, title: 'target', type: 'terminal', sessionId: target.id }], {
      deliveryLaunchBaseline: () => ({ promptRevision: 1, promptSeq: 1 }),
      preset: () => ({ delivery: 'tui', detector: 'codex', hooks: true }),
      adapters: { codex: { ...createCodexAdapter(), ready: () => ({ ready: false, reason }) } },
      terminal: {
        now: () => clock, sleep: async ms => { clock += ms },
        inspect: async () => raw,
        write: () => { throw new Error('must not write while blocked') },
        capture: entry => captured.push(entry)
      }
    })
  registry.bind(target.id, randomUUID())
  const row = requests.send(origin.id, target.id, 'private request body')
  try {
    await dispatcher.pump(target.id)
    expect(captured).toHaveLength(1)
    expect(captured[0]).toMatchObject({ requestId: row.id, terminalId: target.id, reason, envelope: '',
      screen: { lines: raw.lines, cursor: raw.cursor, cols: raw.cols, rows: raw.rows } })
    await dispatcher.pump(target.id)
    expect(captured).toHaveLength(1)
    reason = 'cursor_not_at_start'
    await dispatcher.pump(target.id)
    expect(captured.map(entry => entry.reason)).toEqual(['no_composer', 'cursor_not_at_start'])
    expect(requests.get(row.id).delivery_phase).toBe('queued')
  } finally {
    await dispatcher.close()
    db.close()
  }
})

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
      adapters: {claude:createClaudeAdapter(),codex:createCodexAdapter()},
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

it('a Codex update menu holds the queue without any key, and the card and the sender say it waits for the user (D52)', async () => {
  const db = new DatabaseSync(':memory:')
  const registry = new SessionRegistry('pipe')
  const requests = new Requests(db)
  const workspace = randomUUID()
  const origin = registry.create(workspace, 'claude')
  const shell = registry.create(workspace, 'pwsh')
  const target = registry.reserveInvocation(shell.id, 'codex', process.cwd())
  registry.invocationStarted(target.id)
  target.invocationState = 'running'
  const nodeId = randomUUID()
  let clock = 100000, menu = true
  const writes: string[] = []
  const dispatcher = new Dispatcher(registry, requests, {}, undefined, () => [{nodeId,title:'GPT-Sol',type:'terminal',sessionId:shell.id}], {
    deliveryLaunchBaseline: () => ({promptRevision:1,promptSeq:1}),
    preset: () => ({delivery:'tui',detector:'codex',hooks:true}),
    adapters: {codex:createCodexAdapter()},
    terminal: {
      now: () => clock,
      async sleep(ms) { clock += ms },
      async inspect() { return menu ? codexMenuInspection() : codexInspection() },
      write(_id, text) { writes.push(text) }
    }
  })
  try {
    const row = await dispatcher.rpc(origin,'send',{target:nodeId,body:'primeiro pedido',requestId:randomUUID()}) as Request
    dispatcher.hook(target,{event:'SessionStart',payload:{session_id:randomUUID()}})
    for (let i=0;i<100 && target.deliveryReason !== 'update_choice';i++) await Promise.resolve()
    expect(target.deliveryReason).toBe('update_choice')
    expect(writes).toEqual([])
    expect(requests.get(row.id)).toMatchObject({delivery_phase:'queued',outcome:'pending'})
    expect(dispatcher.deliveryStatus(target.id)).toMatchObject({enabled:true,awaitingChoice:true})
    expect(await dispatcher.rpc(origin,'status',{requestId:row.id})).toMatchObject({id:row.id,waiting:'user_choice'})
    const second = await dispatcher.rpc(origin,'send',{target:nodeId,body:'segundo pedido',requestId:randomUUID()})
    expect(second).toMatchObject({waiting:'user_choice'})
    // A long history after it, the target's own sends included, does not hide the queued request (review of D52).
    const other = registry.create(workspace, 'claude')
    for (let i = 0; i < 205; i++) {
      const sent = requests.send(target.id, other.id, `histórico ${i}`, randomUUID())
      requests.reply(other.id, sent.id, 'ok')
    }
    expect(requests.list(target.id).some(each => each.id === row.id)).toBe(false)
    expect(dispatcher.deliveryStatus(target.id)).toMatchObject({awaitingChoice:true})
    expect(await dispatcher.rpc(origin,'status',{requestId:row.id})).toMatchObject({waiting:'user_choice'})
    // The user answered the menu in the terminal: the queue moves on and nothing says it waits any more.
    menu = false
    target.deliveryReason = null
    expect(dispatcher.deliveryStatus(target.id).awaitingChoice).toBeUndefined()
    expect(await dispatcher.rpc(origin,'status',{requestId:row.id})).not.toHaveProperty('waiting')
  } finally {
    await dispatcher.close()
    db.close()
  }
})
it.each(['modal','truncated'] as const)('keeps %s safe without blind Enter or replay', async mode => {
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
    adapters:{codex:createCodexAdapter()},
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
