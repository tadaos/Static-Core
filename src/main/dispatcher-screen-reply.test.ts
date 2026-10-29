import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Dispatcher } from './dispatcher'
import { SessionRegistry } from './session-registry'
import { Requests } from './requests'
import { inspection, pasted } from './delivery/test-screens'
import { codex164Inspection } from './delivery/codex.test-screens'

for (const preset of ['claude','codex'] as const) {
  it.each(['idle','permission','explicit-before','explicit-during','explicit-after','revoked','human','replaced','unknown','timeout','multiline','trailing'] as const)(`${preset}: screen reply %s`, async mode => {
    const db = new DatabaseSync(':memory:'), registry = new SessionRegistry('pipe'), requests = new Requests(db)
    const workspace = randomUUID(), origin = registry.create(workspace,'claude'), target = registry.create(workspace,preset), nodeId = randomUUID()
    let clock = 100000, content: string | undefined, entered = false, capture = false, human = 0
    let onInspect: (()=>void) | undefined
    const writes: string[] = []
    const dispatcher = new Dispatcher(registry,requests,{},undefined,()=>[{nodeId,title:'Target',type:'terminal',sessionId:target.id}],{
      deliveryLaunchBaseline:()=>({promptRevision:1,promptSeq:1}),
      preset:()=>({delivery:'tui',detector:preset,hooks:false}),
      terminal:{now:()=>clock,sleep:async ms=>{clock+=ms},
        inspect:async()=>{
          onInspect?.(); onInspect=undefined
          // unknown: the text stays in the composer through every Enter (D62: uncertain, never pasted again).
          const shown = !entered || mode==='unknown'
          const raw = preset==='claude' ? content!==undefined && shown ? pasted(content) : inspection() : codex164Inspection(shown?content:undefined)
          raw.seq = entered ? 3 : content===undefined ? 1 : 2
          raw.humanInputRevision=human
          if (entered) {
            raw.lines[0]=capture ? mode==='permission' ? 'Do you want to run this command? Enter to confirm' : preset==='claude'?'✻ Cooked for 5s · done 10:46':'Worked for 5s' : 'Working… esc to interrupt'
            raw.lines[1]='answer kept local: sk-do-not-redact'
            raw.styled=raw.lines.map((text,row)=>({row,runs:[{text,fg:-1,bg:-1,dim:false,italic:false,inverse:false}]}))
          }
          return raw
        },write:(_id,text)=>{writes.push(text);if(text==='\r')entered=true;else content=text.slice(6,-6)}
      }
    })
    // trailing (5.62): the final line break is not planned (the Enter goes apart).
    const row=requests.send(origin.id,target.id,mode==='multiline'?'hello\nsecond line':mode==='trailing'?'hello\r\n':'hello',randomUUID())
    const next=requests.send(origin.id,target.id,'next',randomUUID())
    try {
      await dispatcher.pump(target.id)
      expect(writes).toHaveLength(mode==='unknown'?4:2)
      if(mode==='unknown') {
        expect(requests.get(row.id).outcome).toBe('unknown')
        await dispatcher.pump(target.id)
        expect(requests.get(row.id).result).toBeNull()
        return
      }
      expect(requests.get(row.id).delivery_phase).toBe('confirmed')
      expect(content).toBe(mode==='trailing'?'hello':row.body)
      const originalConfirmation=requests.get(row.id).confirmation
      capture=true
      if(mode==='explicit-before') requests.reply(target.id,row.id,'explicit answer')
      if(mode==='revoked') requests.connections=()=>false
      if(mode==='human') human++
      if(mode==='replaced') registry.revoke(target.id)
      if(mode==='timeout') vi.spyOn(Date,'now').mockReturnValue(JSON.parse(originalConfirmation!).at+3600000)
      await dispatcher.pump(target.id)
      // D61: the reply is the screen once its hash held for 2 s after the turn's change.
      clock+=2000
      if(mode==='explicit-during') onInspect=()=>{requests.reply(target.id,row.id,'explicit answer')}
      await dispatcher.pump(target.id)
      const result=requests.get(row.id)
      // D68: 'human' (typing in the card during the wait) no longer stops the reply; it replies like the plain case below.
      if(mode==='revoked'||mode==='replaced'||mode==='timeout') {
        expect(result).toMatchObject({result:null,outcome:'unknown',reason:mode==='revoked'?'edge_revoked':mode==='timeout'?'screen_reply_timeout':'target_exited'})
        expect(result.confirmation).toBe(originalConfirmation)
      }
      else if(mode.startsWith('explicit-') && mode!=='explicit-after') expect(result.result).toBe('explicit answer')
      else {
        expect(result).toMatchObject({outcome:'replied',reason:'screen_reply'})
        expect(result.result).toContain('answer kept local: sk-do-not-redact')
        expect(JSON.parse(result.confirmation!)).toMatchObject({source:'screen'})
        expect(result.confirmation).toBe(originalConfirmation)
        if(mode==='explicit-after') {
          expect(await dispatcher.rpc(target,'reply',{requestId:row.id,result:'long complete answer'})).toMatchObject({result:result.result,late_result:'long complete answer'})
        }
      }
      // Observation must not submit the queued successor, or approve a permission prompt.
      if(mode==='human') {
        expect(requests.get(next.id).attempted_at).toBeNull() // The human quiet guard (3 s, D61) still applies.
        clock+=15000
        await dispatcher.pump(target.id)
        expect(requests.get(next.id).attempted_at).not.toBeNull()
      }
      else if(mode==='timeout') expect(requests.get(next.id).attempted_at).not.toBeNull()
      else if(mode!=='explicit-before') { expect(writes).toHaveLength(2); expect(requests.get(next.id).attempted_at).toBeNull() }
    } finally { vi.restoreAllMocks(); await dispatcher.close(); registry.close(); db.close() }
  })
}
