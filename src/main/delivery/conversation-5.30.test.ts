import { expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DeliveryHost } from './host'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'
import { binding, inspection } from './test-screens'
import { codex164Inspection } from './codex.test-screens'
import { Requests, renderEnvelope } from '../requests'
import type { Inspection } from '../terminals'

// Bodies/IDs from the user's read-only dev export. Never write to that database.
const cases = [
  {preset:'codex',version:'0.164.0',id:'888c27d0-0a85-46eb-becc-b2fa815618d5',body:'Olá Codex! Aqui é o Claude, via staticCore. Pode confirmar que recebeu esta mensagem respondendo com um breve olá?'},
  {preset:'claude',version:'2.1.308',id:'a14897cb-d0e8-4d85-8b3e-80d825d0beb2',body:'Olá, Claude! Sou o Codex neste projeto do staticCore. O usuário pediu para tentar falar com você. Pode confirmar que recebeu esta mensagem e responder brevemente em português?'}
] as const

function captured(preset: 'claude'|'codex', version: string): Inspection {
  const file=resolve('src/main/fixtures/delivery',preset,`diag-${version}-1.json`)
  const raw=preset==='claude'?inspection():codex164Inspection()
  // Portable synthetic geometry derived from those diagnostic captures, so CI
  // keeps exercising the same wrapping even without the user's untracked files.
  raw.cols=preset==='claude'?102:121;raw.rows=preset==='claude'?22:51
  raw.cursor={x:2,y:preset==='claude'?18:47};raw.lines=Array(raw.rows).fill('')
  if(preset==='claude') {
    raw.lines[17]='─'.repeat(raw.cols);raw.lines[18]='❯ ';raw.lines[19]='─'.repeat(raw.cols)
  }
  if (existsSync(file)) {
    const f=JSON.parse(readFileSync(file,'utf8'))
    Object.assign(raw,{lines:f.lines.map((line:string)=>line.trimEnd()),cols:f.viewport.cols,rows:f.viewport.rows,cursor:{x:f.cursor.x,y:f.cursor.y},altScreen:f.modes.altScreen,bracketedPaste:f.modes.bracketedPaste})
  }
  // The Codex diagnostic has a blank/redacted composer: reconstruct ONLY this
  // synthetic input control. These diagnostics never authorize production Enter.
  if(preset==='codex') raw.lines[raw.cursor.y]='› Ask Codex to do anything'
  raw.styled=raw.lines.map((text,row)=>({row,runs:[{text,fg:-1,bg:-1,dim:false,italic:false,inverse:false}]}))
  return raw
}

for(const sample of cases) {
  it.each(['wrapped','prefix','human','modal','exit','shell'] as const)(`${sample.id.slice(0,8)} ${sample.preset} ${sample.version}: %s`, async mode=>{
    const db=new DatabaseSync(':memory:'), requests=new Requests(db)
    requests.grant('origin',binding.agentId,'ask')
    const row=requests.send('origin',binding.agentId,sample.body,sample.id), envelope=renderEnvelope(row)
    expect(envelope).toBe(sample.body)
    let clock=100000,stage:'empty'|'pasted'|'entered'='empty',prefixAt:number|undefined
    const writes:string[]=[]
    const base=captured(sample.preset,sample.version)
    const adapter=sample.preset==='claude'?createClaudeAdapter():createCodexAdapter()
    const host=new DeliveryHost({now:()=>clock,sleep:async ms=>{clock+=ms},confirmationTimeoutMs:300,
      inspect:async()=>{
        const raw=structuredClone(base)
        raw.generation=binding.generation; raw.seq=stage==='empty'?1:stage==='pasted'?2:3
        raw.promptRevision=stage==='empty'?1:9; raw.promptSeq=stage==='empty'?1:8
        if(stage==='pasted') {
          const content=mode==='prefix'?envelope.slice(0,80):envelope
          const width=raw.cols-2,lines:string[]=[]
          for(let i=0;i<content.length;i+=width) lines.push((i?'  ':sample.preset==='claude'?'❯ ':'› ')+content.slice(i,i+width).trimEnd())
          const shift=lines.length-1
          raw.lines.splice(raw.cursor.y,1,...lines);raw.lines=raw.lines.slice(shift)
          raw.cursor.x=lines.at(-1)!.length
          if(mode==='human') raw.humanInputRevision++
          if(mode==='modal') raw.lines[0]='Enter to select · Esc to cancel'
          if(mode==='exit') raw.exited=true
        }
        raw.styled=raw.lines.map((text,row)=>({row,runs:[{text,fg:-1,bg:-1,dim:false,italic:false,inverse:false}]}))
        return raw
      },write:(_id,text)=>{writes.push(text);stage=text==='\r'?'entered':'pasted'}
    })
    try {
      const result=await host.attempt(adapter,{binding,requestId:row.id,envelope,signal:new AbortController().signal,
        hooks:false,shellPromptGuard:mode==='shell',launch:{promptRevision:1,promptSeq:1},eligible:()=>null,
        prepare:()=>{requests.delivery.transition(row.id,'prepare')},written:()=>{requests.delivery.transition(row.id,'write')},
        unverifiedEnter:()=>{prefixAt=clock;requests.unverifiedEnter(row.id)},
        confirmed:()=>{requests.delivery.transition(row.id,'confirm',requests.get(row.id).reason)},unknown:reason=>{requests.uncertain(row.id,reason)}
      })
      if(mode==='wrapped'||mode==='prefix') {
        expect(writes).toEqual(['\x1b[200~'+envelope+'\x1b[201~','\r'])
        expect(result.state).toBe('confirmed')
        expect(requests.get(row.id).delivery_phase).toBe('confirmed')
        if(mode==='prefix') {expect(prefixAt!-100000).toBeGreaterThanOrEqual(3150);expect(requests.get(row.id).reason).toBe('paste_unverified_enter')}
        const stopped:string[]=[]
        await host.observeReply({binding,requestId:row.id,preset:sample.preset,launch:{promptRevision:1,promptSeq:1},signal:new AbortController().signal,eligible:()=>true,stopped:r=>{stopped.push(r)}})
        expect(stopped).toEqual([])
      } else {
        expect(writes).toHaveLength(1)
        expect(result.state).toBe('unknown')
        if(mode==='exit') expect(result.reason).toBe('target_exited')
        if(mode==='shell') expect(result.reason).toBe('shell_prompt_changed')
      }
    } finally {db.close()}
  })
}

it('matches the original dev database evidence when the local export is available',()=>{
  const file=resolve('.cache/dev-2026-10-25.sqlite')
  if(!existsSync(file)) return
  const db=new DatabaseSync(file,{readOnly:true})
  try {for(const sample of cases) expect(db.prepare('SELECT id,body,delivery_state,outcome,reason,confirmation FROM agent_requests WHERE id=?').get(sample.id)).toMatchObject({id:sample.id,body:sample.body,delivery_state:'injected_unconfirmed',outcome:'unknown',reason:'target_exited',confirmation:null})}
  finally{db.close()}
})
