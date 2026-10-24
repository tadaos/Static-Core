import { expect, it } from 'vitest'
import { ScreenReplyObserver } from './screen-reply'
import { DeliveryHost, deliveryScreen } from './host'
import { context, inspection } from './test-screens'
import { codex164Inspection } from './codex.test-screens'
import { createClaudeAdapter } from './claude'
import { createCodexAdapter } from './codex'

it.each(['claude','codex'])('%s captures plain viewport after positive idle samples', preset => {
  const observer = new ScreenReplyObserver()
  const raw = preset === 'claude' ? inspection() : codex164Inspection()
  raw.lines[0] = preset === 'claude' ? '✻ Cooked for 5s · done 10:46' : 'Worked for 5s'
  raw.lines[1] = 'Answer: sk-local-secret is intentionally retained'
  expect(observer.observe(preset, deliveryScreen(raw, 0, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 150, null))).toBe(raw.lines.join('\n'))
})

it.each(['claude','codex'])('%s captures a permission prompt only after 2 seconds, without authorizing a write', preset => {
  const observer = new ScreenReplyObserver()
  const raw = preset === 'claude' ? inspection() : codex164Inspection()
  raw.lines[0] = 'Do you want to run this command? Enter to confirm'
  expect(observer.observe(preset, deliveryScreen(raw, 0, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 1999, null))).toBeNull()
  expect(observer.observe(preset, deliveryScreen(raw, 2000, null))).toBe(raw.lines.join('\n'))
})

it('resets stability on output and never captures a draft or a human-modified turn', () => {
  const observer = new ScreenReplyObserver()
  const raw = codex164Inspection()
  observer.observe('codex',deliveryScreen(raw,0,null))
  raw.lines[0] = 'new output'
  expect(observer.observe('codex',deliveryScreen(raw,1999,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBeNull()
  raw.humanInputRevision++
  expect(observer.observe('codex',deliveryScreen(raw,5000,null))).toBeNull()
  expect(observer.interrupted).toBe(true)
  expect(observer.observe('codex',deliveryScreen(raw,8000,null))).toBeNull()
  const draft = new ScreenReplyObserver(), typed = codex164Inspection('my draft')
  draft.observe('codex',deliveryScreen(typed,0,null))
  expect(draft.observe('codex',deliveryScreen(typed,3000,null))).toBeNull()
})

it.each(['esc to interrupt', 'Working', 'Working…', 'Thinking', '✶ Thinking…', '✻ Brewing...', '✻ running stop hooks…'])('never completes a stationary working screen: %s', status => {
  for (const preset of ['claude','codex']) {
    const observer = new ScreenReplyObserver(), raw = preset==='claude'?inspection():codex164Inspection()
    raw.lines[0]=status
    observer.observe(preset,deliveryScreen(raw,0,null))
    expect(observer.observe(preset,deliveryScreen(raw,3000,null))).toBeNull()
  }
})

it('captures a stopped permission picker with no composer, without treating its selection as input', () => {
  const observer = new ScreenReplyObserver(), raw = codex164Inspection()
  raw.lines = ['Would you like to run the following command?', '› 1. Yes, proceed', '  2. No', 'Enter to confirm']
  raw.rows=4; raw.cursor={x:0,y:1}
  expect(observer.observe('codex',deliveryScreen(raw,0,null))).toBeNull()
  expect(observer.observe('codex',deliveryScreen(raw,2000,null))).toBe(raw.lines.join('\n'))
})

it.each(['Do you want to run this command?', 'Enter to select · Esc to cancel'])('refuses any write to a permission/picker even with an empty composer: %s', async modal => {
  for (const preset of ['claude','codex']) {
    const writes: string[]=[], raw=preset==='claude'?inspection():codex164Inspection()
    raw.lines[0]=modal
    const host=new DeliveryHost({inspect:async()=>raw,write:(_id,text)=>{writes.push(text)}})
    const ctx=context()
    const result=await host.attempt(preset==='claude'?createClaudeAdapter():createCodexAdapter(),{
      binding:ctx.binding,requestId:ctx.requestId,envelope:ctx.envelope,signal:ctx.signal,hooks:false,
      launch:{promptRevision:1,promptSeq:1},eligible:()=>null,
      prepare(){throw new Error('must not prepare')},written(){throw new Error('must not write')},confirmed(){},unknown(){}
    })
    expect(result.state).toBe('not_ready')
    expect(writes).toEqual([])
  }
})
